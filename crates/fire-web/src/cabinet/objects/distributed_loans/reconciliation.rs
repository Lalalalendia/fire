mod events;
mod reads;

pub(in crate::cabinet) use events::events;
pub(in crate::cabinet) use reads::coverage;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use fire_core::DistributedCashTerms;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
struct Confirm {
    revision: i64,
    event_key: String,
    operation_id: Uuid,
    account_id: Uuid,
}

#[derive(Deserialize)]
struct Revoke {
    revision: i64,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/cash-matches",
            get(reads::list).post(confirm),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/cash-candidates",
            get(reads::candidates),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/cash-matches/{match_id}/revoke",
            post(revoke),
        )
}

async fn terms(
    conn: &mut PgConnection,
    profile: Uuid,
    id: Uuid,
    revision: i64,
) -> Result<(Uuid, DistributedCashTerms), ApiError> {
    let (borrower, DbJson(terms)): (Uuid, DbJson<DistributedCashTerms>) = sqlx::query_as(
        "SELECT d.borrower_id,r.terms FROM distributed_loans d
         JOIN distributed_loan_revisions r ON r.profile_id=d.profile_id
           AND r.loan_id=d.id AND r.revision=$3
         WHERE d.profile_id=$1 AND d.id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_optional(conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok((borrower, terms))
}

async fn lock(conn: &mut PgConnection, profile: Uuid, id: Uuid) -> Result<i64, ApiError> {
    sqlx::query_scalar(
        "SELECT revision FROM distributed_loans WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn confirm(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Confirm>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    if lock(&mut tx, profile, id).await? != request.revision {
        return Err(ApiError::Conflict);
    }
    let (borrower, terms) = terms(&mut tx, profile, id, request.revision).await?;
    let event = events(&terms)
        .into_iter()
        .find(|event| event.key == request.event_key)
        .ok_or(ApiError::NotFound)?;
    // Serialize all associations with this operation, across different loans.
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(request.operation_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let currency = serde_json::to_value(event.amount.currency).map_err(|_| ApiError::Internal)?;
    let currency = currency.as_str().ok_or(ApiError::Internal)?;
    let exact: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM distributed_cash_eligible_legs
         WHERE profile_id=$1 AND operation_id=$2 AND account_id=$3 AND borrower_id=$4
           AND happened_on=$5 AND amount=$6 AND currency=$7)",
    )
    .bind(profile)
    .bind(request.operation_id)
    .bind(request.account_id)
    .bind(borrower)
    .bind(event.date)
    .bind(event.amount.amount)
    .bind(currency)
    .fetch_one(&mut *tx)
    .await?;
    if !exact {
        return Err(ApiError::Bad(
            "Дата, сумма, валюта или принадлежность денежной операции не совпадают.".into(),
        ));
    }
    let existing: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "SELECT id,operation_id,account_id FROM distributed_cash_matches
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3 AND event_key=$4
           AND revoked_at IS NULL",
    )
    .bind(profile)
    .bind(id)
    .bind(request.revision)
    .bind(&event.key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((match_id, operation_id, account_id)) = existing {
        if operation_id != request.operation_id || account_id != request.account_id {
            return Err(ApiError::Conflict);
        }
        tx.commit().await?;
        return Ok(Json(json!({"id":match_id,"revision":request.revision})));
    }
    let reserved: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM distributed_cash_matches
         WHERE profile_id=$1 AND operation_id=$2 AND account_id=$3
           AND revoked_at IS NULL AND (loan_id<>$4 OR revision=$5))",
    )
    .bind(profile)
    .bind(request.operation_id)
    .bind(request.account_id)
    .bind(id)
    .bind(request.revision)
    .fetch_one(&mut *tx)
    .await?;
    if reserved {
        return Err(ApiError::Conflict);
    }
    let match_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO distributed_cash_matches
         (profile_id,loan_id,revision,id,event_key,operation_id,account_id,
          expected_on,expected_amount,currency)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    )
    .bind(profile)
    .bind(id)
    .bind(request.revision)
    .bind(match_id)
    .bind(&event.key)
    .bind(request.operation_id)
    .bind(request.account_id)
    .bind(event.date)
    .bind(event.amount.amount)
    .bind(currency)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":match_id,"revision":request.revision})))
}

async fn revoke(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, match_id)): Path<(Uuid, Uuid)>,
    Json(request): Json<Revoke>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    lock(&mut tx, profile, id).await?;
    // Revocation records that evidence was withdrawn. It does not erase
    // history, alter the loan revision, or reverse a journal operation.
    let result = sqlx::query(
        "UPDATE distributed_cash_matches SET revoked_at=coalesce(revoked_at,now())
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3 AND id=$4",
    )
    .bind(profile)
    .bind(id)
    .bind(request.revision)
    .bind(match_id)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError::NotFound);
    }
    tx.commit().await?;
    Ok(Json(json!({"id":match_id,"revoked":true})))
}
