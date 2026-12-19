use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::Money;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, objects::calculations};
use super::asset_kind;

#[derive(Deserialize)]
pub(super) struct Snapshot {
    valued_on: NaiveDate,
    value: Money,
    expected_previous: Option<Money>,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_objects WHERE profile_id=$1 AND id=$2)",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&cabinet.pool)
    .await?;
    if !exists {
        return Err(ApiError::NotFound);
    }
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('valued_on',valued_on,'value',
            jsonb_build_object('amount',amount::text,'currency',currency))
         FROM financial_object_valuations WHERE profile_id=$1 AND object_id=$2
         ORDER BY valued_on DESC LIMIT 200",
    )
    .bind(owner)
    .bind(object)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(input): Json<Snapshot>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let amount = input.value.amount.normalize();
    if amount.is_sign_negative()
        || amount > Decimal::from(1_000_000_000_000_u64)
        || amount.scale() > 2
        || input.valued_on > Utc::now().date_naive()
    {
        return Err(ApiError::Bad(
            "Проверьте сумму, валюту и дату оценки.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let (kind, archived, settings): (String, bool, Option<Value>) = sqlx::query_as(
        "SELECT kind,archived,settings FROM financial_objects WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if archived
        || asset_kind(&kind).is_none()
        || settings
            .as_ref()
            .is_some_and(|value| value["type"] == "daily_savings")
    {
        return Err(ApiError::Bad(
            "Для этого объекта нельзя указать оценку капитала.".into(),
        ));
    }
    if matches!(kind.as_str(), "loan" | "mortgage")
        && settings.as_ref().is_some_and(|terms| {
            terms["loan_origin"] == "original"
                && terms["balance_on"]
                    .as_str()
                    .and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok())
                    .is_some_and(|issued_on| input.valued_on < issued_on)
        })
    {
        return Err(ApiError::Bad(
            "Дата выписки не может быть раньше даты выдачи кредита.".into(),
        ));
    }
    let currency = json!(input.value.currency);
    if matches!(kind.as_str(), "loan" | "mortgage")
        && settings
            .as_ref()
            .and_then(|value| value["terms"]["principal"]["currency"].as_str())
            .is_some_and(|code| currency.as_str() != Some(code))
    {
        return Err(ApiError::Bad("Укажите остаток в валюте договора.".into()));
    }
    let linked_currency: Option<String> = sqlx::query_scalar(
        "SELECT currency FROM financial_margin_links WHERE profile_id=$1 AND margin_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    if linked_currency
        .as_deref()
        .is_some_and(|code| currency.as_str() != Some(code))
    {
        return Err(ApiError::Bad("Валюта долга привязана к счёту.".into()));
    }
    if matches!(kind.as_str(), "credit_card" | "installment") {
        let previous: Option<(Decimal, String)> = sqlx::query_as(
            "SELECT amount,currency FROM financial_object_valuations
             WHERE profile_id=$1 AND object_id=$2 AND valued_on=$3",
        )
        .bind(owner)
        .bind(object)
        .bind(input.valued_on)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((saved_amount, saved_currency)) = previous
            && (saved_amount != amount || Some(saved_currency.as_str()) != currency.as_str())
            && !input.expected_previous.is_some_and(|expected| {
                expected.amount == saved_amount
                    && json!(expected.currency).as_str() == Some(saved_currency.as_str())
            })
        {
            return Err(ApiError::Bad(
                "На эту дату уже внесён другой остаток. Обновите историю и подтвердите замену."
                    .into(),
            ));
        }
    }
    sqlx::query(
        "INSERT INTO financial_object_valuations(profile_id,object_id,valued_on,amount,currency)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT(profile_id,object_id,valued_on)
         DO UPDATE SET amount=EXCLUDED.amount,currency=EXCLUDED.currency",
    )
    .bind(owner)
    .bind(object)
    .bind(input.valued_on)
    .bind(amount)
    .bind(currency.as_str())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"valued_on":input.valued_on,"value":input.value}),
    ))
}

pub(super) async fn reconcile(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object, date)): Path<(Uuid, NaiveDate)>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row: Option<(String, Option<Value>, Decimal, String)> = sqlx::query_as(
        "SELECT o.kind,o.settings,v.amount,v.currency FROM financial_objects o
         JOIN financial_object_valuations v ON v.profile_id=o.profile_id AND v.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=$2 AND v.valued_on=$3",
    )
    .bind(owner)
    .bind(object)
    .bind(date)
    .fetch_optional(&cabinet.pool)
    .await?;
    let (kind, settings, amount, code) = row.ok_or(ApiError::NotFound)?;
    let settings = settings.ok_or_else(|| ApiError::Bad("Сначала настройте договор.".into()))?;
    let currency = serde_json::from_value(json!(code)).map_err(|_| ApiError::Internal)?;
    Ok(Json(calculations::reconcile_loan(
        &kind,
        &settings,
        date,
        Money::new(amount, currency),
    )?))
}
