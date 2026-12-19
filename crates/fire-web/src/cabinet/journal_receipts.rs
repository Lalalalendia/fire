use serde_json::Value;
use sqlx::{PgConnection, types::Json};
use uuid::Uuid;

use super::ApiError;

pub(super) async fn replay(
    tx: &mut PgConnection,
    owner: Uuid,
    route: &str,
    id: Option<Uuid>,
    payload: &Value,
) -> Result<Option<Value>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    // Same lock order as account-owned writes. NO KEY UPDATE is compatible
    // with foreign-key references from the transaction's inserts.
    sqlx::query("SELECT id FROM profiles WHERE id=$1 FOR NO KEY UPDATE")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    let saved: Option<(Json<Value>, Json<Value>)> = sqlx::query_as(
        "SELECT payload,response FROM journal_request_receipts
         WHERE profile_id=$1 AND route=$2 AND request_id=$3",
    )
    .bind(owner)
    .bind(route)
    .bind(id)
    .fetch_optional(tx)
    .await?;
    match saved {
        None => Ok(None),
        Some((old, response)) if &old.0 == payload => Ok(Some(response.0)),
        Some(_) => Err(ApiError::Conflict),
    }
}

pub(super) async fn save(
    tx: &mut PgConnection,
    owner: Uuid,
    route: &str,
    id: Option<Uuid>,
    payload: &Value,
    response: &Value,
) -> Result<(), ApiError> {
    if let Some(id) = id {
        sqlx::query(
            "INSERT INTO journal_request_receipts(profile_id,route,request_id,payload,response)
             VALUES($1,$2,$3,$4,$5)",
        )
        .bind(owner)
        .bind(route)
        .bind(id)
        .bind(Json(payload))
        .bind(Json(response))
        .execute(tx)
        .await?;
    }
    Ok(())
}
