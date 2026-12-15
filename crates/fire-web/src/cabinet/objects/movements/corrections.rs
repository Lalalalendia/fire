use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{DateTime, NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth, label};
use super::{
    MovementKind, NewMovement, actual, manual_kind, movement_account, movement_amount, object,
};

#[derive(Deserialize)]
pub(super) struct Correction {
    revision: i32,
    account_id: Uuid,
    date: NaiveDate,
    label: String,
    amount: Decimal,
}

#[derive(sqlx::FromRow)]
struct Operation {
    revision: i32,
    created_at: DateTime<Utc>,
    happened_on: NaiveDate,
    label: String,
    amount: Decimal,
    currency: String,
    account_id: Uuid,
}

pub(super) async fn removed_id(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    id: Uuid,
) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_movement_corrections WHERE profile_id=$1 AND operation_id=$2)
             AND NOT EXISTS(SELECT 1 FROM ledger_operations WHERE profile_id=$1 AND id=$2)",
    ).bind(owner).bind(id).fetch_one(&mut **tx).await?)
}

pub(super) async fn correct(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object_id, id)): Path<(Uuid, Uuid)>,
    Json(input): Json<Correction>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let amount = movement_amount(input.amount)?;
    let name = label(&input.label)?;
    let mut tx = cabinet.pool.begin().await?;
    let (kind, object_name, archived) = object(&mut tx, owner, object_id).await?;
    if archived || !manual_kind(&kind) {
        return Err(ApiError::Bad(
            "Изменения доступны для активного журнала объекта.".into(),
        ));
    }
    let previous = sqlx::query_as::<_, Operation>(
        "SELECT m.revision,o.created_at,o.happened_on,o.label,e.amount,e.currency,e.account_id
         FROM financial_object_actuals m
         JOIN ledger_operations o ON o.profile_id=m.profile_id AND o.id=m.operation_id
         JOIN ledger_entries e ON e.profile_id=m.profile_id AND e.operation_id=m.operation_id AND e.account_id=m.cash_account_id
         WHERE m.profile_id=$1 AND m.object_id=$2 AND m.operation_id=$3 FOR UPDATE OF o",
    )
    .bind(owner)
    .bind(object_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let protected: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=$1 AND operation_id=$2)
             OR EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=$1 AND operation_id=$2)
             OR EXISTS(SELECT 1 FROM savings_interest_links WHERE profile_id=$1 AND operation_id=$2)",
    ).bind(owner).bind(id).fetch_one(&mut *tx).await?;
    if protected {
        return Err(ApiError::Bad(
            "Операция связана с планом, сделкой портфеля или процентами.".into(),
        ));
    }
    if input.revision != previous.revision {
        return Err(ApiError::Conflict);
    }
    if input.account_id == previous.account_id
        && input.date == previous.happened_on
        && name == previous.label
        && amount == previous.amount
    {
        return Ok(Json(json!({"id":id,"revision":previous.revision})));
    }
    let account = movement_account(&mut tx, owner, input.account_id).await?;
    let revision = previous.revision.checked_add(1).ok_or(ApiError::Conflict)?;
    sqlx::query("DELETE FROM ledger_operations WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    actual(
        &mut tx,
        owner,
        object_id,
        &object_name,
        &NewMovement {
            id,
            account_id: input.account_id,
            date: input.date,
            label: name.to_owned(),
            amount,
            kind: MovementKind::Actual,
            occurrences: 1,
            separate_fee: false,
        },
        &account,
        amount,
    )
    .await?;
    sqlx::query("UPDATE ledger_operations SET created_at=$3 WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(id)
        .bind(previous.created_at)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE financial_object_actuals SET revision=$3 WHERE profile_id=$1 AND operation_id=$2",
    )
    .bind(owner)
    .bind(id)
    .bind(revision)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO financial_movement_corrections (profile_id,object_id,operation_id,revision,previous)
         VALUES ($1,$2,$3,$4,$5)",
    ).bind(owner).bind(object_id).bind(id).bind(previous.revision).bind(json!({
        "date":previous.happened_on,"label":previous.label,"amount":previous.amount,
        "currency":previous.currency,"account_id":previous.account_id,
    })).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":revision})))
}

pub(super) async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT (SELECT coalesce(jsonb_agg(to_jsonb(row) ORDER BY row.revision DESC),'[]'::jsonb) FROM (
            SELECT revision,corrected_at,previous FROM financial_movement_corrections
            WHERE profile_id=$1 AND object_id=$2 AND operation_id=$3
            ORDER BY revision DESC LIMIT 100
         ) row) FROM financial_objects WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner).bind(object).bind(id).fetch_optional(&cabinet.pool).await?.ok_or(ApiError::NotFound)?;
    Ok(Json(rows))
}
