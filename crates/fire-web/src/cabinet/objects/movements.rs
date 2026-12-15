mod corrections;

use std::collections::BTreeMap;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::{Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label, ledger};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new().route(
        "/api/v1/cabinet/objects/{object}/movements/{id}/corrections",
        get(corrections::history).post(corrections::correct),
    )
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum MovementKind {
    Actual,
    Planned,
}

#[derive(Deserialize)]
pub(super) struct NewMovement {
    id: Uuid,
    account_id: Uuid,
    date: NaiveDate,
    label: String,
    amount: Decimal,
    kind: MovementKind,
    #[serde(default = "one")]
    occurrences: u32,
    #[serde(default)]
    separate_fee: bool,
}

fn one() -> u32 {
    1
}

#[derive(Deserialize)]
pub(super) struct Range {
    from: NaiveDate,
    through: NaiveDate,
}

#[derive(Serialize, sqlx::FromRow)]
struct Movement {
    id: Uuid,
    date: NaiveDate,
    label: String,
    amount: Decimal,
    currency: String,
    kind: String,
    person_id: Uuid,
    account_id: Uuid,
    remaining: Option<Decimal>,
    generated: bool,
    revision: Option<i32>,
    editable: bool,
}

fn manual_kind(kind: &str) -> bool {
    matches!(kind, "income" | "expense" | "property" | "other")
}

async fn object(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    id: Uuid,
) -> Result<(String, String, bool), ApiError> {
    sqlx::query_as(
        "SELECT CASE WHEN settings->>'type'='daily_savings' THEN 'daily_savings' ELSE kind END,label,archived FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(range): Query<Range>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if !(0..=3660).contains(&(range.through - range.from).num_days()) {
        return Err(ApiError::Bad("Выберите период не более десяти лет.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_objects WHERE profile_id=$1 AND id=$2)",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !exists {
        return Err(ApiError::NotFound);
    }
    let rows = sqlx::query_as::<_, Movement>(
        "SELECT * FROM (
            SELECT o.id,o.happened_on AS date,o.label,e.amount,e.currency,
                'actual'::text AS kind,m.person_id,m.cash_account_id AS account_id,
                NULL::numeric AS remaining,false AS generated,m.revision,
                NOT (EXISTS(SELECT 1 FROM plan_matches x WHERE x.profile_id=m.profile_id AND x.operation_id=m.operation_id)
                    OR EXISTS(SELECT 1 FROM portfolio_ledger_links l WHERE l.profile_id=m.profile_id AND l.operation_id=m.operation_id)
                    OR EXISTS(SELECT 1 FROM savings_interest_links s WHERE s.profile_id=m.profile_id AND s.operation_id=m.operation_id)) AS editable
            FROM financial_object_actuals m
            JOIN ledger_operations o ON o.profile_id=m.profile_id AND o.id=m.operation_id
            JOIN ledger_entries e ON e.profile_id=m.profile_id AND e.operation_id=m.operation_id
                AND e.account_id=m.cash_account_id
            WHERE m.profile_id=$1 AND m.object_id=$2 AND o.happened_on BETWEEN $3 AND $4
            UNION ALL
            SELECT p.id,p.due_on,p.label,p.amount,a.currency,'planned'::text,m.person_id,p.account_id,
                abs(p.amount) - coalesce((SELECT sum(x.amount) FROM plan_matches x
                    WHERE x.profile_id=p.profile_id AND x.plan_id=p.id),0),m.generated,
                NULL::integer,false
            FROM financial_object_plans m
            JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
            JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
            WHERE m.profile_id=$1 AND m.object_id=$2 AND p.due_on BETWEEN $3 AND $4
         ) movements ORDER BY date DESC,id LIMIT 4097",
    )
    .bind(owner)
    .bind(id)
    .bind(range.from)
    .bind(range.through)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    if rows.len() > 4096 {
        return Err(ApiError::Bad("Сократите период просмотра.".into()));
    }
    let mut totals: BTreeMap<_, (Decimal, Decimal)> = BTreeMap::new();
    for row in &rows {
        if row.kind != "actual" {
            continue;
        }
        let total = totals.entry(&row.currency).or_default();
        if row.amount.is_sign_negative() {
            total.1 -= row.amount;
        } else {
            total.0 += row.amount;
        }
    }
    let totals: Vec<_> = totals
        .into_iter()
        .map(|(currency, (income, expense))| {
            json!({"currency":currency,"income":income,"expense":expense,"net":income-expense})
        })
        .collect();
    Ok(Json(json!({"rows":rows,"totals":totals})))
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<NewMovement>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    let amount = movement_amount(request.amount)?;
    if !(1..=120).contains(&request.occurrences)
        || matches!(request.kind, MovementKind::Actual) && request.occurrences != 1
    {
        return Err(ApiError::Bad("Проверьте число повторений.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    let (kind, object_name, archived) = object(&mut tx, owner, id).await?;
    let planned_only = matches!(
        kind.as_str(),
        "loan"
            | "mortgage"
            | "deposit"
            | "savings"
            | "credit_card"
            | "installment"
            | "portfolio"
            | "margin"
    );
    if archived
        || (!manual_kind(&kind) && !planned_only)
        || (planned_only && matches!(request.kind, MovementKind::Actual))
    {
        return Err(ApiError::Bad(
            "Для этого объекта разрешено только планирование платежей; факт запишите в журнале."
                .into(),
        ));
    }
    if planned_only || request.separate_fee {
        let bound: Option<Uuid> = sqlx::query_scalar(
            "SELECT account_id FROM financial_schedule_bindings WHERE profile_id=$1 AND object_id=$2",
        )
        .bind(owner)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        // A linked non-generated plan can be an explicit owner-paid fee,
        // never another copy of a generated loan installment.
        if request.separate_fee {
            if !matches!(kind.as_str(), "loan" | "mortgage")
                || !matches!(request.kind, MovementKind::Planned)
                || request.occurrences != 1
                || !amount.is_sign_negative()
                || bound != Some(request.account_id)
            {
                return Err(ApiError::Bad(
                    "Комиссия должна быть отдельным расходом по кредиту на счёте автоматического графика.".into(),
                ));
            }
        } else if bound.is_some() {
            return Err(ApiError::Bad(
                "Объект уже связан с автоматическим графиком.".into(),
            ));
        }
    }
    let account = movement_account(&mut tx, owner, request.account_id).await?;
    let ids = match request.kind {
        MovementKind::Actual => {
            if corrections::removed_id(&mut tx, owner, request.id).await? {
                return Err(ApiError::Conflict);
            }
            actual(&mut tx, owner, id, &object_name, &request, &account, amount).await?;
            vec![request.id]
        }
        MovementKind::Planned => {
            planned(&mut tx, owner, id, &request, account.1, name, amount).await?
        }
    };
    tx.commit().await?;
    Ok(Json(json!({"ids":ids})))
}

fn movement_amount(amount: Decimal) -> Result<Decimal, ApiError> {
    let amount = amount.normalize();
    if amount.is_zero() || amount.scale() > 2 || amount.abs() > Decimal::from(1_000_000_000_000_u64)
    {
        return Err(ApiError::Bad("Проверьте сумму операции.".into()));
    }
    Ok(amount)
}

async fn movement_account(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    account: Uuid,
) -> Result<(String, Uuid), ApiError> {
    sqlx::query_as(
        "SELECT a.currency,coalesce(a.person_id,a.profile_id)
         FROM ledger_accounts a JOIN financial_people p ON p.profile_id=a.profile_id
           AND p.id=coalesce(a.person_id,a.profile_id)
         WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND NOT p.archived FOR SHARE OF a,p",
    )
    .bind(owner)
    .bind(account)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn actual(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    object_id: Uuid,
    object_name: &str,
    request: &NewMovement,
    account: &(String, Uuid),
    amount: Decimal,
) -> Result<(), ApiError> {
    let existing: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "SELECT object_id,cash_account_id,person_id FROM financial_object_actuals
         WHERE profile_id=$1 AND operation_id=$2",
    )
    .bind(owner)
    .bind(request.id)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(existing) = existing {
        if existing != (object_id, request.account_id, account.1) {
            return Err(ApiError::Conflict);
        }
    } else {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM ledger_operations WHERE profile_id=$1 AND id=$2)",
        )
        .bind(owner)
        .bind(request.id)
        .fetch_one(&mut **tx)
        .await?;
        if exists {
            return Err(ApiError::Conflict);
        }
    }
    let kind = if amount.is_sign_negative() {
        "expense"
    } else {
        "income"
    };
    let key = format!("object:{object_id}:{kind}");
    let counter: Uuid = sqlx::query_scalar(
        "INSERT INTO ledger_accounts (profile_id,id,label,currency,kind,system_key)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT(profile_id,currency,system_key) WHERE system_key IS NOT NULL
         DO UPDATE SET system_key=EXCLUDED.system_key RETURNING id",
    )
    .bind(owner)
    .bind(Uuid::new_v4())
    .bind(object_name)
    .bind(&account.0)
    .bind(kind)
    .bind(key)
    .fetch_one(&mut **tx)
    .await?;
    ledger::write_operation(
        tx,
        owner,
        ledger::NewOperation {
            id: request.id,
            happened_on: request.date,
            label: request.label.clone(),
            entries: vec![
                ledger::Entry {
                    account_id: request.account_id,
                    amount,
                },
                ledger::Entry {
                    account_id: counter,
                    amount: -amount,
                },
            ],
        },
    )
    .await?;
    let linked: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO financial_object_actuals
         (profile_id,object_id,operation_id,cash_account_id,person_id) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT(profile_id,operation_id) DO UPDATE SET operation_id=EXCLUDED.operation_id
         WHERE financial_object_actuals.object_id=EXCLUDED.object_id
           AND financial_object_actuals.cash_account_id=EXCLUDED.cash_account_id
           AND financial_object_actuals.person_id=EXCLUDED.person_id
         RETURNING operation_id",
    )
    .bind(owner)
    .bind(object_id)
    .bind(request.id)
    .bind(request.account_id)
    .bind(account.1)
    .fetch_optional(&mut **tx)
    .await?;
    linked.ok_or(ApiError::Conflict)?;
    Ok(())
}

async fn planned(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    object_id: Uuid,
    request: &NewMovement,
    person: Uuid,
    name: &str,
    amount: Decimal,
) -> Result<Vec<Uuid>, ApiError> {
    let mut ids = Vec::new();
    for month in 0..request.occurrences {
        let date = request
            .date
            .checked_add_months(Months::new(month))
            .ok_or_else(|| ApiError::Bad("Проверьте даты повторений.".into()))?;
        let id = if month == 0 {
            request.id
        } else {
            Uuid::new_v5(&request.id, &month.to_be_bytes())
        };
        let inserted = sqlx::query(
            "INSERT INTO planned_movements (profile_id,id,account_id,due_on,label,amount)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        )
        .bind(owner)
        .bind(id)
        .bind(request.account_id)
        .bind(date)
        .bind(name)
        .bind(amount)
        .execute(&mut **tx)
        .await?;
        if inserted.rows_affected() == 0 {
            let same: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM planned_movements p JOIN financial_object_plans m
                 ON m.profile_id=p.profile_id AND m.plan_id=p.id WHERE p.profile_id=$1 AND p.id=$2
                   AND p.account_id=$3 AND p.due_on=$4 AND p.label=$5 AND p.amount=$6
                   AND m.object_id=$7 AND m.person_id=$8)",
            )
            .bind(owner)
            .bind(id)
            .bind(request.account_id)
            .bind(date)
            .bind(name)
            .bind(amount)
            .bind(object_id)
            .bind(person)
            .fetch_one(&mut **tx)
            .await?;
            if !same {
                return Err(ApiError::Conflict);
            }
        } else {
            sqlx::query(
                "INSERT INTO financial_object_plans (profile_id,object_id,plan_id,person_id)
                 VALUES ($1,$2,$3,$4)",
            )
            .bind(owner)
            .bind(object_id)
            .bind(id)
            .bind(person)
            .execute(&mut **tx)
            .await?;
        }
        ids.push(id);
    }
    Ok(ids)
}

pub(super) async fn remove(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object_id, kind, id)): Path<(Uuid, String, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (lock, matched, delete) = match kind.as_str() {
        "actual" => (
            "SELECT o.id FROM ledger_operations o JOIN financial_object_actuals m
             ON m.profile_id=o.profile_id AND m.operation_id=o.id
             WHERE o.profile_id=$1 AND o.id=$2 AND m.object_id=$3 FOR UPDATE OF o",
            "SELECT EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=$1 AND operation_id=$2)
                 OR EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=$1 AND operation_id=$2)
                 OR EXISTS(SELECT 1 FROM savings_interest_links WHERE profile_id=$1 AND operation_id=$2)",
            "DELETE FROM ledger_operations WHERE profile_id=$1 AND id=$2",
        ),
        "planned" => (
            "SELECT p.id FROM planned_movements p JOIN financial_object_plans m
             ON m.profile_id=p.profile_id AND m.plan_id=p.id
             WHERE p.profile_id=$1 AND p.id=$2 AND m.object_id=$3 AND NOT m.generated FOR UPDATE OF p",
            "SELECT EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=$1 AND plan_id=$2)",
            "DELETE FROM planned_movements WHERE profile_id=$1 AND id=$2",
        ),
        _ => return Err(ApiError::NotFound),
    };
    sqlx::query_scalar::<_, Uuid>(lock)
        .bind(owner)
        .bind(id)
        .bind(object_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    let used: bool = sqlx::query_scalar(matched)
        .bind(owner)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if used {
        return Err(ApiError::Bad(
            "Движение связано с планом, сделкой портфеля или процентами. Сначала снимите соответствующую связь.".into(),
        ));
    }
    sqlx::query(delete)
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}
