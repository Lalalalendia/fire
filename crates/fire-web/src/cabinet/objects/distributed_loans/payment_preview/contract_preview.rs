mod apply;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::post;
use fire_core::{
    DistributedCashTerms, DistributedRatePreviewRequest, DistributedRefinanceRequest,
    preview_distributed_rate, preview_distributed_refinance,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
struct Request {
    revision: i64,
    #[serde(flatten)]
    change: Change,
}

#[derive(Deserialize)]
#[serde(tag = "kind", content = "request", rename_all = "snake_case")]
enum Change {
    Rate(DistributedRatePreviewRequest),
    Refinance(DistributedRefinanceRequest),
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new().merge(apply::routes()).route(
        "/api/v1/cabinet/distributed-loans/{id}/contract-preview",
        post(preview),
    )
}

async fn preview(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let (revision, DbJson(terms)): (i64, DbJson<DistributedCashTerms>) = sqlx::query_as(
        "SELECT l.revision,r.terms FROM distributed_loans l
         JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let (kind, result) = match request.change {
        Change::Rate(change) => (
            "rate",
            json!(
                preview_distributed_rate(&terms, &change)
                    .map_err(|error| ApiError::Bad(error.to_string()))?
            ),
        ),
        Change::Refinance(change) => (
            "refinance",
            json!(
                preview_distributed_refinance(&terms, &change)
                    .map_err(|error| ApiError::Bad(error.to_string()))?
            ),
        ),
    };
    Ok(Json(
        json!({"id":id,"revision":revision,"kind":kind,"proposal":result}),
    ))
}
