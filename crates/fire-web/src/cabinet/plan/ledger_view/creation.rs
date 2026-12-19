use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{Months, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::amount;
use crate::cabinet::{ApiError, Cabinet, assets, auth, journal_receipts, label};

#[derive(Deserialize)]
pub(super) struct NewPlan {
    request_id: Option<Uuid>,
    account_id: Uuid,
    due_on: NaiveDate,
    label: String,
    amount: Decimal,
    #[serde(default = "one")]
    occurrences: u32,
    savings_interest_for: Option<Uuid>,
}

fn one() -> u32 {
    1
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewPlan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let label = label(&request.label)?;
    let amount = amount(request.amount)?;
    if !(1..=120).contains(&request.occurrences) {
        return Err(ApiError::Bad(
            "Число ежемесячных событий должно быть от 1 до 120.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let payload = json!([
        request.account_id,
        request.due_on,
        label,
        amount,
        request.occurrences,
        request.savings_interest_for
    ]);
    if let Some(response) =
        journal_receipts::replay(&mut tx, owner, "plan", request.request_id, &payload).await?
    {
        return Ok(Json(response));
    }
    let account = sqlx::query_scalar::<_, String>(
        "SELECT kind FROM ledger_accounts WHERE profile_id = $1 AND id = $2",
    )
    .bind(owner)
    .bind(request.account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if account != "cash" {
        return Err(ApiError::Bad("Укажите денежный счёт.".into()));
    }
    if let Some(source) = request.savings_interest_for {
        validate_interest_date(amount, request.due_on, request.occurrences)?;
        assets::validate_interest_plan(&mut tx, owner, source, request.account_id).await?;
    }
    let mut ids = Vec::new();
    for month in 0..request.occurrences {
        let due_on = request
            .due_on
            .checked_add_months(Months::new(month))
            .ok_or_else(|| ApiError::Bad("Проверьте даты повторений.".into()))?;
        let id = Uuid::new_v4();
        sqlx::query("INSERT INTO planned_movements (profile_id, id, account_id, due_on, label, amount, savings_interest_for) VALUES ($1,$2,$3,$4,$5,$6,$7)")
            .bind(owner).bind(id).bind(request.account_id).bind(due_on).bind(label).bind(amount).bind(request.savings_interest_for)
            .execute(&mut *tx).await?;
        ids.push(id);
    }
    let response = json!({"ids": ids});
    journal_receipts::save(
        &mut tx,
        owner,
        "plan",
        request.request_id,
        &payload,
        &response,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(response))
}

fn validate_interest_date(
    amount: Decimal,
    due_on: NaiveDate,
    occurrences: u32,
) -> Result<(), ApiError> {
    use chrono::Datelike;
    if amount <= Decimal::ZERO
        || occurrences != 1
        || due_on <= Utc::now().date_naive()
        || due_on
            .succ_opt()
            .is_none_or(|next| next.month() == due_on.month())
    {
        return Err(ApiError::Bad(
            "Укажите положительную выплату на будущую дату начисления процентов.".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct LinkInterest {
    savings_interest_for: Uuid,
}

pub(super) async fn link_interest(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<LinkInterest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (destination, due_on, amount, current): (Uuid, NaiveDate, Decimal, Option<Uuid>) =
        sqlx::query_as(
            "SELECT p.account_id,p.due_on,p.amount,p.savings_interest_for
             FROM planned_movements p WHERE p.profile_id=$1 AND p.id=$2
               AND NOT EXISTS(SELECT 1 FROM financial_object_plans x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id)
               AND NOT EXISTS(SELECT 1 FROM financial_property_bills x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id)
             FOR UPDATE OF p",
        ).bind(owner).bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    if current.is_some_and(|source| source != request.savings_interest_for) {
        return Err(ApiError::Conflict);
    }
    validate_interest_date(amount, due_on, 1)?;
    assets::validate_interest_plan(&mut tx, owner, request.savings_interest_for, destination)
        .await?;
    sqlx::query(
        "UPDATE planned_movements SET savings_interest_for=$3 WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .bind(request.savings_interest_for)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}
