mod storage;

use axum::Router;
use axum::extract::{Json, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::{Days, NaiveDate, Utc};
use fire_core::{
    CashEvent, Currency, DepositTerms, Flow, Money, SavedStrategyInput, compare_saved,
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
    let (loan_settings, linked_account, loan_revision): (Value, Option<Uuid>, i64) =
        sqlx::query_as(
            "SELECT o.settings,b.account_id,o.revision FROM financial_objects o
         LEFT JOIN financial_schedule_bindings b ON b.profile_id=o.profile_id AND b.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=$2 AND NOT o.archived
           AND o.kind IN ('loan','mortgage') AND o.settings->>'type'='dated_loan'",
        )
        .bind(owner)
        .bind(request.loan)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    if linked_account.is_some_and(|account| account != request.account) {
        return Err(ApiError::Bad(
            "Выберите счёт, связанный с графиком кредита.".into(),
        ));
    }
    let loan = scenario_loan(&loan_settings, today)?;
    let (deposit, deposit_revision): (Value, i64) = sqlx::query_as(
        "SELECT settings->'terms',revision FROM financial_objects WHERE profile_id=$1 AND id=$2 AND NOT archived
          AND kind IN ('deposit','savings') AND settings->>'type'='deposit'",
    ).bind(owner).bind(request.deposit).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    let deposit_template: DepositTerms =
        serde_json::from_value(deposit).map_err(|_| ApiError::Internal)?;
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
            WHERE m.profile_id=$1 AND m.object_id=$2 AND p.due_on>$3
              AND (NOT m.generated OR EXISTS(SELECT 1 FROM plan_matches x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id))
         )",
    ).bind(owner).bind(request.loan).bind(today).fetch_one(&mut *tx).await?;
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
           AND (m.object_id IS DISTINCT FROM $5 OR p.due_on<=$4)
         GROUP BY p.profile_id,p.id
         HAVING abs(p.amount)>coalesce(sum(x.amount) FILTER (WHERE op.happened_on<=$4),0)
         ORDER BY p.due_on,p.id LIMIT 4097",
    )
    .bind(owner)
    .bind(request.account)
    .bind(request.horizon)
    .bind(today)
    .bind(request.loan)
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
        loan,
        deposit_template,
        other_plans,
    };
    let result = json!(compare_saved(&source).map_err(|error| ApiError::Bad(error.to_string()))?);
    if let Some(save) = save {
        let mut snapshot = json!(source);
        snapshot["object_revisions"] = json!({"loan": loan_revision, "deposit": deposit_revision});
        return Ok(Json(
            storage::create(&cabinet, owner, &save, selection, snapshot, result).await?,
        ));
    }
    Ok(Json(result))
}
