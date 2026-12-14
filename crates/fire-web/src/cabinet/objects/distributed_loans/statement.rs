mod input;
mod listing;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use fire_core::{
    DistributedCashTerms, DistributedStatementPayment, statement_payment_candidates,
    validate_statement_id, validate_statement_payments,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth, label};
use input::StatementInput;

#[derive(Deserialize)]
struct ImportRequest {
    revision: i64,
    source_ref: String,
    input: StatementInput,
}

#[derive(Deserialize)]
struct ConfirmRequest {
    revision: i64,
    external_id: String,
    payment_index: i32,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/statement-payments",
            get(listing::list).post(import),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/statement-matches",
            post(confirm),
        )
}

async fn lock_current(
    conn: &mut PgConnection,
    profile: Uuid,
    id: Uuid,
    revision: i64,
) -> Result<DistributedCashTerms, ApiError> {
    let current: Option<i64> = sqlx::query_scalar(
        "SELECT revision FROM distributed_loans
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    if current.ok_or(ApiError::NotFound)? != revision {
        return Err(ApiError::Conflict);
    }
    let DbJson(terms): DbJson<DistributedCashTerms> = sqlx::query_scalar(
        "SELECT terms FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_one(conn)
    .await?;
    Ok(terms)
}

async fn import(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ImportRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let source = label(&request.source_ref)?;
    let rows = request.input.into_rows()?;
    let mut tx = cabinet.pool.begin().await?;
    let terms = lock_current(&mut tx, profile, id, request.revision).await?;
    validate_statement_payments(&terms.owner.loan, &rows)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut inserted = 0;
    for row in &rows {
        let old: Option<DbJson<DistributedStatementPayment>> = sqlx::query_scalar(
            "SELECT payload FROM distributed_statement_payments
             WHERE profile_id=$1 AND loan_id=$2 AND external_id=$3",
        )
        .bind(profile)
        .bind(id)
        .bind(&row.external_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(DbJson(old)) = old {
            if old != *row {
                return Err(ApiError::Conflict);
            }
            continue;
        }
        sqlx::query(
            "INSERT INTO distributed_statement_payments
             (profile_id,loan_id,external_id,source_ref,payload)
             VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(profile)
        .bind(id)
        .bind(&row.external_id)
        .bind(source)
        .bind(DbJson(row))
        .execute(&mut *tx)
        .await?;
        inserted += 1;
    }
    tx.commit().await?;
    Ok(Json(json!({
        "revision":request.revision,
        "inserted":inserted,
        "duplicates":rows.len()-inserted
    })))
}

async fn confirm(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ConfirmRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    validate_statement_id(&request.external_id)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut tx = cabinet.pool.begin().await?;
    let terms = lock_current(&mut tx, profile, id, request.revision).await?;
    let row: Option<DbJson<DistributedStatementPayment>> = sqlx::query_scalar(
        "SELECT payload FROM distributed_statement_payments
         WHERE profile_id=$1 AND loan_id=$2 AND external_id=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(&request.external_id)
    .fetch_optional(&mut *tx)
    .await?;
    let DbJson(row) = row.ok_or(ApiError::NotFound)?;
    let index = usize::try_from(request.payment_index)
        .map_err(|_| ApiError::Bad("Неверный номер банковского платежа.".into()))?;
    if !statement_payment_candidates(&terms.owner.loan, &row).contains(&index) {
        return Err(ApiError::Bad(
            "Дата или компоненты платежа не совпадают.".into(),
        ));
    }
    let existing: Option<i32> = sqlx::query_scalar(
        "SELECT payment_index FROM distributed_statement_matches
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3 AND external_id=$4",
    )
    .bind(profile)
    .bind(id)
    .bind(request.revision)
    .bind(&request.external_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(old) = existing {
        if old != request.payment_index {
            return Err(ApiError::Conflict);
        }
    } else {
        sqlx::query(
            "INSERT INTO distributed_statement_matches
             (profile_id,loan_id,revision,external_id,payment_index)
             VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(profile)
        .bind(id)
        .bind(request.revision)
        .bind(&request.external_id)
        .bind(request.payment_index)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({
        "revision":request.revision,"external_id":request.external_id,
        "payment_index":request.payment_index
    })))
}
