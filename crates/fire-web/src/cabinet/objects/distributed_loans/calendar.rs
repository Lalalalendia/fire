mod contributions;
mod summary;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::NaiveDate;
use fire_core::{DistributedBankCheck, DistributedCashResult};
use serde::Deserialize;
use serde_json::Value;
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
struct CalendarQuery {
    on: Option<NaiveDate>,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(contributions::routes())
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/calendar",
            get(owner),
        )
        .route(
            "/api/v1/cabinet/shared-distributed-loans/{id}/calendar",
            get(participant),
        )
}

type OwnerSnapshot = (
    i64,
    NaiveDate,
    DbJson<DistributedCashResult>,
    Option<DbJson<DistributedBankCheck>>,
    Option<String>,
);

async fn owner(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CalendarQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    // Only the latest observation of the current immutable calculation revision.
    let row: OwnerSnapshot = sqlx::query_as(
        "SELECT l.revision,(r.terms#>>'{owner,loan,as_of}')::date,r.result,b.comparison,b.source_ref
         FROM distributed_loans l JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         LEFT JOIN LATERAL (
           SELECT comparison,source_ref FROM distributed_loan_bank_checks
           WHERE profile_id=l.profile_id AND loan_id=l.id AND revision=l.revision
           ORDER BY created_at DESC,id DESC LIMIT 1
         ) b ON true
         WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let (revision, as_of, DbJson(result), check, source) = row;
    let on = summary::reference_date(as_of, query.on)?;
    let mut calendar = summary::private_calendar(&result, as_of, on, None);
    calendar["revision"] = serde_json::json!(revision);
    calendar["bank"] = summary::bank_calendar(
        &result,
        on,
        check.as_ref().map(|row| &row.0),
        source.as_deref(),
    );
    Ok(Json(calendar))
}

async fn participant(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CalendarQuery>,
) -> Result<Json<Value>, ApiError> {
    let recipient = auth::profile(&cabinet, &headers).await?;
    // The access ID is scoped to an accepted, non-revoked recipient grant.
    // Only the selected person's projected deadlines are returned; no bank evidence is read.
    let (person, as_of, DbJson(result)): (Uuid, NaiveDate, DbJson<DistributedCashResult>) =
        sqlx::query_as(
            "SELECT a.person_id,(r.terms#>>'{owner,loan,as_of}')::date,r.result
             FROM distributed_loan_access a
             JOIN distributed_loans l ON l.profile_id=a.profile_id AND l.id=a.loan_id
             JOIN distributed_loan_revisions r
               ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
             WHERE a.id=$1 AND a.recipient_profile_id=$2
               AND a.accepted_at IS NOT NULL AND a.revoked_at IS NULL",
        )
        .bind(id)
        .bind(recipient)
        .fetch_optional(&cabinet.pool)
        .await?
        .ok_or(ApiError::NotFound)?;
    let on = summary::reference_date(as_of, query.on)?;
    Ok(Json(summary::private_calendar(
        &result,
        as_of,
        on,
        Some(&person.to_string()),
    )))
}
