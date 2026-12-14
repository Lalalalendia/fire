use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::NaiveDate;
use fire_core::{
    DistributedBankExpected, DistributedBankObservation, DistributedCashResult,
    reconcile_distributed_bank,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label};

const CHECK_VERSION: &str = "dist-bank-v1";

pub(super) fn routes() -> Router<Cabinet> {
    Router::new().route(
        "/api/v1/cabinet/distributed-loans/{id}/revisions/{revision}/bank-checks",
        get(list).post(create),
    )
}

#[derive(Deserialize)]
struct NewCheck {
    id: Uuid,
    source_ref: String,
    observed: DistributedBankObservation,
}

#[derive(Deserialize)]
struct Page {
    after: Option<Uuid>,
}

async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, revision)): Path<(Uuid, i64)>,
    Json(request): Json<NewCheck>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let source = label(&request.source_ref)?;
    // Read the stored result, never recalculate a past revision with a new engine.
    let row: Option<(NaiveDate, DbJson<DistributedCashResult>)> = sqlx::query_as(
        "SELECT (terms#>>'{owner,loan,as_of}')::date,result
         FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_optional(&cabinet.pool)
    .await?;
    let (as_of, DbJson(snapshot)) = row.ok_or(ApiError::NotFound)?;
    let bank = snapshot.owner.loan;
    let expected = DistributedBankExpected {
        as_of,
        principal: bank.bank_principal,
        accrued_interest: bank.bank_interest,
    };
    let comparison = reconcile_distributed_bank(expected, request.observed)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let row = sqlx::query_scalar::<_, Value>(
        "INSERT INTO distributed_loan_bank_checks
         (profile_id,loan_id,revision,id,source_ref,check_version,comparison)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING to_jsonb(distributed_loan_bank_checks)-'profile_id'",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(request.id)
    .bind(source)
    .bind(CHECK_VERSION)
    .bind(DbJson(comparison))
    .fetch_one(&cabinet.pool)
    .await?;
    Ok(Json(row))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, revision)): Path<(Uuid, i64)>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    sqlx::query_scalar::<_, i64>(
        "SELECT revision FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(c)-'profile_id' FROM distributed_loan_bank_checks c
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3
           AND ($4::uuid IS NULL OR id>$4)
         ORDER BY id LIMIT 101",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"checks":rows,"next_cursor":next})))
}
