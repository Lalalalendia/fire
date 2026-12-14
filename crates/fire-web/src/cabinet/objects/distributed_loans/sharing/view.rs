mod projection;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use fire_core::{DistributedCashResult, DistributedCashTerms};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct Page {
    after: Option<Uuid>,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let recipient = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'label',share_label)
         FROM distributed_loan_access WHERE recipient_profile_id=$1
           AND accepted_at IS NOT NULL AND revoked_at IS NULL
           AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101",
    )
    .bind(recipient)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let more = rows.len() > 100;
    if more {
        rows.pop();
    }
    let next = more
        .then(|| rows.last().and_then(|row| row.get("id")))
        .flatten();
    Ok(Json(json!({"rows":rows,"next_cursor":next})))
}

pub(super) async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(access_id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let recipient = auth::profile(&cabinet, &headers).await?;
    let (person, title, DbJson(terms), DbJson(result)): (
        Uuid,
        String,
        DbJson<DistributedCashTerms>,
        DbJson<DistributedCashResult>,
    ) = sqlx::query_as(
        "SELECT a.person_id,a.share_label,r.terms,r.result
         FROM distributed_loan_access a
         JOIN distributed_loans l ON l.profile_id=a.profile_id AND l.id=a.loan_id
         JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         WHERE a.id=$1 AND a.recipient_profile_id=$2
           AND a.accepted_at IS NOT NULL AND a.revoked_at IS NULL",
    )
    .bind(access_id)
    .bind(recipient)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let data = projection::personal_view(&terms, &result, &person.to_string())?;
    Ok(Json(json!({"id":access_id,"label":title,"data":data})))
}
