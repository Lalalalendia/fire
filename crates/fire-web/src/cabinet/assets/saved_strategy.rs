mod storage;

use axum::Router;
use axum::extract::{Json, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::{Days, NaiveDate, Utc};
use fire_core::{
    CashEvent, Currency, DepositTerms, Flow, Money, SavedStrategyInput, compare_saved_alternatives,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, objects::calculations::scenario_loan};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/object-strategies",
            get(choices).post(compare),
        )
        .route(
            "/api/v1/cabinet/object-strategies/saved",
            get(storage::list),
        )
        .route(
            "/api/v1/cabinet/object-strategies/saved/{id}",
            get(storage::load),
        )
        .route(
            "/object-strategies.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-strategies.js"),
                )
            }),
        )
}

#[derive(Deserialize)]
struct Input {
    #[serde(flatten)]
    selection: Selection,
    save_id: Option<Uuid>,
    save_label: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Selection {
    loan: Uuid,
    deposit: Uuid,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extra_loans: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    extra_deposits: Vec<Uuid>,
    account: Uuid,
    allocation: Decimal,
    reserve: Decimal,
    horizon: NaiveDate,
}

async fn choices(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',o.id,'label',o.label,'kind',o.kind,
            'currency',o.settings#>>'{terms,principal,currency}','account',b.account_id)
         FROM financial_objects o
         LEFT JOIN financial_schedule_bindings b ON b.profile_id=o.profile_id AND b.object_id=o.id
         WHERE o.profile_id=$1 AND NOT o.archived
           AND ((o.kind IN ('loan','mortgage') AND o.settings->>'type'='dated_loan')
              OR (o.kind IN ('deposit','savings') AND o.settings->>'type'='deposit'))
         ORDER BY o.label,o.id",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

fn selection_ids(first: Uuid, extra: &[Uuid]) -> Result<Vec<Uuid>, ApiError> {
    if extra.len() > 3 {
        return Err(ApiError::Bad(
            "Выберите не более четырёх объектов каждого типа.".into(),
        ));
    }
    let mut ids = vec![first];
    for id in extra {
        if ids.contains(id) {
            return Err(ApiError::Bad("Один объект нельзя выбрать дважды.".into()));
        }
        ids.push(*id);
    }
    Ok(ids)
}

async fn compare(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut request = input.selection;
    request.allocation = request.allocation.normalize();
    request.reserve = request.reserve.normalize();
    let loan_ids = selection_ids(request.loan, &request.extra_loans)?;
    let deposit_ids = selection_ids(request.deposit, &request.extra_deposits)?;
    let grouped = loan_ids.len() > 1 || deposit_ids.len() > 1;
    let save = storage::requested(input.save_id, input.save_label.as_deref())?;
    let selection = json!(request);
    if let Some(save) = &save
        && let Some(saved) = storage::existing(&cabinet, owner, save, &selection).await?
    {
        return Ok(Json(saved));
    }
    let today = Utc::now().date_naive();
    if !(1..=3660).contains(&(request.horizon - today).num_days()) {
        return Err(ApiError::Bad(
            "Выберите горизонт от завтра до десяти лет.".into(),
        ));
    }
    let first = today
        .checked_add_days(Days::new(1))
        .ok_or(ApiError::Internal)?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let loans: Vec<(Uuid, String, Value, Option<Uuid>, i64)> = sqlx::query_as(
        "SELECT o.id,o.label,o.settings,b.account_id,o.revision FROM financial_objects o
         LEFT JOIN financial_schedule_bindings b ON b.profile_id=o.profile_id AND b.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=ANY($2) AND NOT o.archived
           AND o.kind IN ('loan','mortgage') AND o.settings->>'type'='dated_loan'
         ORDER BY array_position($2::uuid[],o.id)",
    )
    .bind(owner)
    .bind(&loan_ids)
    .fetch_all(&mut *tx)
    .await?;
    if loans.len() != loan_ids.len() {
        return Err(ApiError::NotFound);
    }
    if loans
        .iter()
        .any(|row| row.3.is_some_and(|account| account != request.account))
    {
        return Err(ApiError::Bad(
            "Все выбранные кредиты должны использовать выбранный денежный счёт.".into(),
        ));
    }
    let mut loan_terms = loans
        .iter()
        .map(|row| scenario_loan(&row.2, today))
        .collect::<Result<Vec<_>, _>>()?;
    let deposits: Vec<(Uuid, String, Value, i64)> = sqlx::query_as(
        "SELECT id,label,settings->'terms',revision FROM financial_objects
         WHERE profile_id=$1 AND id=ANY($2) AND NOT archived
           AND kind IN ('deposit','savings') AND settings->>'type'='deposit'
         ORDER BY array_position($2::uuid[],id)",
    )
    .bind(owner)
    .bind(&deposit_ids)
    .fetch_all(&mut *tx)
    .await?;
    if deposits.len() != deposit_ids.len() {
        return Err(ApiError::NotFound);
    }
    let mut deposit_terms = deposits
        .iter()
        .map(|row| {
            serde_json::from_value::<DepositTerms>(row.2.clone()).map_err(|_| ApiError::Internal)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let (code, balance): (String, Decimal) = sqlx::query_as(
        "SELECT a.currency,coalesce(sum(e.amount) FILTER (WHERE op.happened_on<=$3),0)
         FROM ledger_accounts a
         JOIN financial_people p ON p.profile_id=a.profile_id AND p.id=coalesce(a.person_id,a.profile_id)
         LEFT JOIN ledger_entries e ON e.profile_id=a.profile_id AND e.account_id=a.id
         LEFT JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
         WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND NOT p.archived
         GROUP BY a.currency",
    ).bind(owner).bind(request.account).bind(today).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    let currency: Currency = serde_json::from_value(json!(code)).map_err(|_| ApiError::Internal)?;
    let ambiguous: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM financial_object_plans m
            JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
            WHERE m.profile_id=$1 AND m.object_id=ANY($2) AND p.due_on>$3
              AND (NOT m.generated OR EXISTS(SELECT 1 FROM plan_matches x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id))
         )",
    ).bind(owner).bind(&loan_ids).bind(today).fetch_one(&mut *tx).await?;
    if ambiguous {
        return Err(ApiError::Bad("В будущем графике кредита есть ручные или уже сопоставленные платежи. Сверьте график перед сравнением.".into()));
    }
    let plans: Vec<(NaiveDate, String, Decimal, Decimal)> = sqlx::query_as(
        "SELECT p.due_on,p.label,p.amount,
            abs(p.amount)-coalesce(sum(x.amount) FILTER (WHERE op.happened_on<=$4),0)
         FROM planned_movements p
         LEFT JOIN plan_matches x ON x.profile_id=p.profile_id AND x.plan_id=p.id
         LEFT JOIN ledger_operations op ON op.profile_id=x.profile_id AND op.id=x.operation_id
         LEFT JOIN financial_object_plans m ON m.profile_id=p.profile_id AND m.plan_id=p.id
         WHERE p.profile_id=$1 AND p.account_id=$2 AND p.due_on<=$3
           AND (m.object_id IS NULL OR NOT (m.object_id=ANY($5)) OR p.due_on<=$4)
         GROUP BY p.profile_id,p.id
         HAVING abs(p.amount)>coalesce(sum(x.amount) FILTER (WHERE op.happened_on<=$4),0)
         ORDER BY p.due_on,p.id LIMIT 4097",
    )
    .bind(owner)
    .bind(request.account)
    .bind(request.horizon)
    .bind(today)
    .bind(&loan_ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let money = |amount| Money::new(amount, currency);
    let other_plans = plans
        .into_iter()
        .map(|(date, label, amount, remaining)| CashEvent {
            date: date.max(first),
            amount: money(remaining),
            label,
            direction: if amount.is_sign_negative() {
                Flow::Out
            } else {
                Flow::In
            },
        })
        .collect();
    let source = SavedStrategyInput {
        as_of: today,
        horizon: request.horizon,
        opening: money(balance),
        reserve: money(request.reserve),
        allocation: money(request.allocation),
        loan: loan_terms.remove(0),
        deposit_template: deposit_terms.remove(0),
        other_plans,
    };
    let calculated = compare_saved_alternatives(&source, &loan_terms, &deposit_terms)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut result = json!(calculated);
    if grouped {
        let variants = result["variants"]
            .as_array_mut()
            .ok_or(ApiError::Internal)?;
        for (row, variant) in variants.iter_mut().zip(&calculated.variants) {
            if let Some(index) = variant.target_index {
                let (id, name) = if row["strategy"] == "deposit" {
                    (deposits[index].0, &deposits[index].1)
                } else {
                    (loans[index].0, &loans[index].1)
                };
                row["target"] = json!({"id": id, "label": name});
            }
        }
        result["scope"] = json!({
            "loan_count": loans.len(), "deposit_template_count": deposits.len()
        });
    }
    if let Some(save) = save {
        let mut snapshot = json!(source);
        snapshot["object_revisions"] = json!({"loan": loans[0].4, "deposit": deposits[0].3});
        if grouped {
            snapshot["extra_loans"] = json!(loan_terms);
            snapshot["extra_deposits"] = json!(deposit_terms);
            snapshot["object_revisions"]["extra_loans"] = json!(
                loans
                    .iter()
                    .skip(1)
                    .map(|row| json!({"id":row.0,"revision":row.4}))
                    .collect::<Vec<_>>()
            );
            snapshot["object_revisions"]["extra_deposits"] = json!(
                deposits
                    .iter()
                    .skip(1)
                    .map(|row| json!({"id":row.0,"revision":row.3}))
                    .collect::<Vec<_>>()
            );
        }
        return Ok(Json(
            storage::create(&cabinet, owner, &save, selection, snapshot, result).await?,
        ));
    }
    Ok(Json(result))
}
