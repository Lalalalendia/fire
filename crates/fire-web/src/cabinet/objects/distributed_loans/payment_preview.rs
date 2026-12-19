mod bank_options;
mod contract_preview;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::post;
use chrono::Utc;
use fire_core::{
    DistributedCashTerms, DistributedLoanTerms, DistributedPaymentRequest,
    preview_distributed_payment,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
struct PreviewRequest {
    revision: i64,
    payment: DistributedPaymentRequest,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(bank_options::routes())
        .merge(contract_preview::routes())
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/payment-preview",
            post(preview),
        )
}

pub(super) fn check_bank_terms(
    bank_settings: Option<&Value>,
    terms: &DistributedLoanTerms,
) -> Result<(), ApiError> {
    bank_options::check(bank_settings, terms)
}

async fn preview(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<PreviewRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let row: Option<(i64, DbJson<DistributedCashTerms>)> = sqlx::query_as(
        "SELECT l.revision,r.terms FROM distributed_loans l
         JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?;
    let (revision, DbJson(terms)) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    super::confirmed_on(request.payment.date, Utc::now().date_naive())?;
    let proposal = preview_distributed_payment(&terms, &request.payment)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Json(
        json!({"id":id,"revision":revision,"proposal":proposal}),
    ))
}
