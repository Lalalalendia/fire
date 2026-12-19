//! Explicit, append-only cancellation of a manually entered journal operation.
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, Entry, NewOperation, auth, write_operation_outcome};

#[derive(Deserialize)]
pub(in crate::cabinet) struct ReverseManual {
    confirm: bool,
}

pub(in crate::cabinet) async fn reverse(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<ReverseManual>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if !input.confirm {
        return Err(ApiError::Bad("Подтвердите отмену операции.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    let (happened_on, label): (NaiveDate, String) = sqlx::query_as(
        "SELECT happened_on,label FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT reversal_operation_id FROM manual_journal_reversals WHERE profile_id=$1 AND operation_id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(reversal) = existing {
        tx.commit().await?;
        return Ok(Json(json!({"id":id,"reversal_operation_id":reversal})));
    }
    let eligible: bool = sqlx::query_scalar(
        "SELECT journal_operation_can_reverse($1,$2) OR exchange_operation_can_reverse($1,$2)",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if !eligible {
        return Err(ApiError::Bad(
            "Эту операцию нельзя отменить из журнала. Проверьте её связи или источник.".into(),
        ));
    }
    let entries: Vec<(Uuid, Decimal)> = sqlx::query_as(
        "SELECT account_id,-amount FROM ledger_entries WHERE profile_id=$1 AND operation_id=$2 ORDER BY account_id",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let reversal = Uuid::new_v4();
    let name = format!("Отмена: {label}").chars().take(120).collect();
    let created = write_operation_outcome(
        &mut tx,
        owner,
        NewOperation {
            id: reversal,
            happened_on,
            label: name,
            entries: entries
                .into_iter()
                .map(|(account_id, amount)| Entry { account_id, amount })
                .collect(),
        },
    )
    .await?;
    if !created {
        return Err(ApiError::Conflict);
    }
    sqlx::query(
        "INSERT INTO manual_journal_reversals(profile_id,operation_id,reversal_operation_id) VALUES($1,$2,$3)",
    )
    .bind(owner)
    .bind(id)
    .bind(reversal)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"reversal_operation_id":reversal})))
}
