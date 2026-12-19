use std::collections::BTreeMap;

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use fire_core::{DepositValue, LoanPayment, LoanPayoffPayment, Money};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::calculations;

#[derive(Clone, Copy, sqlx::FromRow)]
struct Binding {
    account_id: Uuid,
    starts_on: NaiveDate,
}

#[derive(Deserialize)]
pub(super) struct BindSchedule {
    revision: i64,
    account_id: Uuid,
    starts_on: NaiveDate,
}

#[derive(Deserialize)]
pub(super) struct UnbindSchedule {
    revision: i64,
}

#[derive(sqlx::FromRow)]
struct Existing {
    id: Uuid,
    account_id: Uuid,
    due_on: NaiveDate,
    amount: Decimal,
    label: String,
}

fn payments(kind: &str, settings: &Value) -> Result<BTreeMap<NaiveDate, Money>, ApiError> {
    if settings["type"] == "daily_savings" {
        return Err(ApiError::Bad(
            "Накопительный счёт уже учитывается по денежному журналу.".into(),
        ));
    }
    let result = calculations::calculate(kind, settings)?;
    let flows: Vec<(NaiveDate, Money)> = match kind {
        "loan" | "mortgage" => {
            let rows: Vec<LoanPayment> = serde_json::from_value(result["payments"].clone())
                .map_err(|_| ApiError::Internal)?;
            let mut flows: Vec<_> = rows
                .into_iter()
                .map(|row| {
                    (
                        row.date,
                        Money::new(-row.payment.amount, row.payment.currency),
                    )
                })
                .collect();
            if let Some(extra) = result.get("prepayments") {
                let rows: Vec<LoanPayoffPayment> =
                    serde_json::from_value(extra.clone()).map_err(|_| ApiError::Internal)?;
                // Unused extra-payment budget never leaves the cash account.
                flows.extend(rows.into_iter().map(|row| {
                    (
                        row.date,
                        Money::new(row.excess.amount - row.amount.amount, row.amount.currency),
                    )
                }));
            }
            flows
        }
        "deposit" | "savings" => {
            let value: DepositValue =
                serde_json::from_value(result["value"].clone()).map_err(|_| ApiError::Internal)?;
            value.payouts
        }
        _ => {
            return Err(ApiError::Bad(
                "У объекта нет автоматического графика.".into(),
            ));
        }
    };
    let mut days = BTreeMap::<NaiveDate, Money>::new();
    for (date, amount) in flows {
        if amount.amount.is_zero() {
            continue;
        }
        let entry = days
            .entry(date)
            .or_insert(Money::new(Decimal::ZERO, amount.currency));
        entry.amount += amount.amount;
    }
    Ok(days)
}

async fn get_binding(
    conn: &mut PgConnection,
    owner: Uuid,
    object: Uuid,
) -> Result<Option<Binding>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT account_id,starts_on FROM financial_schedule_bindings
         WHERE profile_id=$1 AND object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(conn)
    .await?)
}

pub(super) async fn describe(
    conn: &mut PgConnection,
    owner: Uuid,
    object: Uuid,
) -> Result<Value, ApiError> {
    Ok(match get_binding(conn, owner, object).await? {
        Some(binding) => json!({"account_id":binding.account_id,"starts_on":binding.starts_on}),
        None => Value::Null,
    })
}

pub(super) async fn bind_schedule(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<BindSchedule>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let row: Option<(String, String, i64, bool, Option<Value>)> = sqlx::query_as(
        "SELECT kind,label,revision,archived,settings FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    let (kind, name, revision, archived, settings) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision || archived {
        return Err(ApiError::Conflict);
    }
    let settings = settings.ok_or_else(|| ApiError::Bad("Сначала настройте объект.".into()))?;
    if matches!(kind.as_str(), "deposit" | "savings") {
        let last = payments(&kind, &settings)?
            .last_key_value()
            .map(|(day, _)| *day);
        if last.is_none_or(|day| day < request.starts_on) {
            let detail = last.map_or(String::new(), |day| format!(" Последняя выплата: {day}."));
            return Err(ApiError::Bad(format!(
                "Начиная с выбранной даты, выплат по договору нет.{detail}"
            )));
        }
    }
    let manual: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_object_plans WHERE profile_id=$1 AND object_id=$2 AND NOT generated)",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&mut *tx)
    .await?;
    if manual {
        return Err(ApiError::Bad(
            "Сначала завершите ручной график, не дублируйте платежи.".into(),
        ));
    }
    sqlx::query(
        "INSERT INTO financial_schedule_bindings(profile_id,object_id,account_id,starts_on)
         VALUES ($1,$2,$3,$4) ON CONFLICT(profile_id,object_id)
         DO UPDATE SET account_id=EXCLUDED.account_id,starts_on=EXCLUDED.starts_on",
    )
    .bind(owner)
    .bind(object)
    .bind(request.account_id)
    .bind(request.starts_on)
    .execute(&mut *tx)
    .await?;
    synchronize(&mut tx, owner, object, &kind, &name, Some(&settings), false).await?;
    let next = sqlx::query_scalar::<_, i64>(
        "UPDATE financial_objects SET revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":object,"revision":next})))
}

pub(super) async fn unbind_schedule(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<UnbindSchedule>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (revision, archived): (i64, bool) = sqlx::query_as(
        "SELECT revision,archived FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision || archived {
        return Err(ApiError::Conflict);
    }
    if get_binding(&mut tx, owner, object).await?.is_none() {
        return Ok(Json(json!({"id":object,"revision":revision})));
    }
    let (plans, matches) = locked_plans(&mut tx, owner, object).await?;
    if plans.iter().any(|row| {
        matches
            .get(&row.id)
            .is_some_and(|matched| *matched < row.amount.abs())
    }) {
        return Err(ApiError::Bad(
            "Есть частично сопоставленный платёж. Завершите его сверку или снимите сопоставление перед отключением графика."
                .into(),
        ));
    }
    // Matched plans retain their original amount, matches and journal history.
    let unmatched: Vec<_> = plans
        .iter()
        .filter(|row| !matches.contains_key(&row.id))
        .map(|row| row.id)
        .collect();
    sqlx::query("DELETE FROM planned_movements WHERE profile_id=$1 AND id=ANY($2)")
        .bind(owner)
        .bind(unmatched)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM financial_schedule_bindings WHERE profile_id=$1 AND object_id=$2")
        .bind(owner)
        .bind(object)
        .execute(&mut *tx)
        .await?;
    let next = sqlx::query_scalar::<_, i64>(
        "UPDATE financial_objects SET revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":object,"revision":next})))
}

async fn locked_plans(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    object: Uuid,
) -> Result<(Vec<Existing>, BTreeMap<Uuid, Decimal>), ApiError> {
    let existing = sqlx::query_as::<_, Existing>(
        "SELECT p.id,p.account_id,p.due_on,p.amount,p.label
         FROM financial_object_plans m JOIN planned_movements p
           ON p.profile_id=m.profile_id AND p.id=m.plan_id
         WHERE m.profile_id=$1 AND m.object_id=$2 AND m.generated
         ORDER BY p.id FOR UPDATE OF p",
    )
    .bind(owner)
    .bind(object)
    .fetch_all(&mut **tx)
    .await?;
    let matches: BTreeMap<Uuid, Decimal> = sqlx::query_as::<_, (Uuid, Decimal)>(
        "SELECT x.plan_id,sum(x.amount) FROM plan_matches x
         JOIN financial_object_plans m ON m.profile_id=x.profile_id AND m.plan_id=x.plan_id
         WHERE m.profile_id=$1 AND m.object_id=$2 AND m.generated GROUP BY x.plan_id",
    )
    .bind(owner)
    .bind(object)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    Ok((existing, matches))
}

/// The caller holds the object's row lock. Plan rows are locked before
/// examining matches, so a concurrent reconciliation cannot be discarded.
pub(super) async fn synchronize(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    object: Uuid,
    kind: &str,
    name: &str,
    settings: Option<&Value>,
    archived: bool,
) -> Result<(), ApiError> {
    let Some(binding) = get_binding(&mut *tx, owner, object).await? else {
        return Ok(());
    };
    let account: (String, Uuid) = sqlx::query_as(
        "SELECT a.currency,coalesce(a.person_id,a.profile_id)
         FROM ledger_accounts a JOIN financial_people p ON p.profile_id=a.profile_id
           AND p.id=coalesce(a.person_id,a.profile_id)
         WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND NOT p.archived FOR SHARE OF a,p",
    )
    .bind(owner)
    .bind(binding.account_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let settings = settings.ok_or_else(|| ApiError::Bad("У графика нет параметров.".into()))?;
    let currency = serde_json::from_value(json!(account.0)).map_err(|_| ApiError::Internal)?;
    let mut desired = payments(kind, settings)?;
    if desired.values().any(|money| money.currency != currency) {
        return Err(ApiError::Bad(
            "Валюта графика должна совпадать с валютой счёта.".into(),
        ));
    }
    desired.retain(|date, _| *date >= binding.starts_on);
    let (existing, matches) = locked_plans(tx, owner, object).await?;
    for row in existing {
        let matched = matches.get(&row.id).copied().unwrap_or_default();
        let same = desired.get(&row.due_on).is_some_and(|money| {
            row.amount == money.amount && row.account_id == binding.account_id
        });
        if archived && matched < row.amount.abs() {
            return Err(ApiError::Bad(
                "Нельзя архивировать объект с неисполненным графиком. Сначала сопоставьте платежи."
                    .into(),
            ));
        }
        if !matched.is_zero() {
            if same {
                desired.remove(&row.due_on);
            } else if desired.contains_key(&row.due_on) || matched < row.amount.abs() {
                return Err(ApiError::Bad(
                    "Изменение затрагивает уже сопоставленный платёж. Сохраните его условия или начните новый график после полного исполнения."
                        .into(),
                ));
            }
            continue;
        }
        if same {
            desired.remove(&row.due_on);
            if row.label != name {
                sqlx::query("UPDATE planned_movements SET label=$3 WHERE profile_id=$1 AND id=$2")
                    .bind(owner)
                    .bind(row.id)
                    .bind(name)
                    .execute(&mut **tx)
                    .await?;
            }
        } else {
            sqlx::query("DELETE FROM planned_movements WHERE profile_id=$1 AND id=$2")
                .bind(owner)
                .bind(row.id)
                .execute(&mut **tx)
                .await?;
        }
    }
    if archived {
        if !desired.is_empty() {
            return Err(ApiError::Bad(
                "Сначала исполните оставшиеся платежи графика.".into(),
            ));
        }
        return Ok(());
    }
    for (date, money) in desired {
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO planned_movements(profile_id,id,account_id,due_on,label,amount)
             VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(owner)
        .bind(id)
        .bind(binding.account_id)
        .bind(date)
        .bind(name)
        .bind(money.amount)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "INSERT INTO financial_object_plans(profile_id,object_id,plan_id,person_id,generated)
             VALUES ($1,$2,$3,$4,true)",
        )
        .bind(owner)
        .bind(object)
        .bind(id)
        .bind(account.1)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}
