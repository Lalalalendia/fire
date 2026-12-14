use std::collections::BTreeMap;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, events, terms};

#[derive(Deserialize)]
pub(super) struct Page {
    revision: i64,
    offset: Option<usize>,
}

#[derive(Deserialize)]
pub(super) struct CandidateQuery {
    revision: i64,
    event_key: String,
}

/// Current validity of the explicitly confirmed borrower cash legs, keyed
/// by the immutable revision's event ID. The caller additionally checks
/// whether the account belongs to the situation's cash boundary.
pub(in crate::cabinet) async fn coverage(
    conn: &mut PgConnection,
    profile: Uuid,
    id: Uuid,
    revision: i64,
    through: NaiveDate,
) -> Result<BTreeMap<String, Uuid>, ApiError> {
    let rows: Vec<(String, Uuid)> = sqlx::query_as(
        "SELECT event_key,account_id FROM distributed_cash_match_status
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3 AND expected_on<=$4 AND valid",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(through)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().collect())
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (_, terms) = terms(&mut tx, profile, id, query.revision).await?;
    let events = events(&terms);
    let offset = query.offset.unwrap_or_default();
    if offset > events.len() {
        return Err(ApiError::Bad("Неверная страница сверки.".into()));
    }
    let page: Vec<_> = events.iter().skip(offset).take(100).collect();
    let keys: Vec<_> = page.iter().map(|event| event.key.clone()).collect();
    let evidence: Vec<(String, Value)> = sqlx::query_as(
        "SELECT event_key,(to_jsonb(m)-'profile_id'-'loan_id') || jsonb_build_object('expected_amount',m.expected_amount::text)
         FROM distributed_cash_match_status m
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3
           AND event_key=ANY($4) AND revoked_at IS NULL",
    )
    .bind(profile)
    .bind(id)
    .bind(query.revision)
    .bind(&keys)
    .fetch_all(&mut *tx)
    .await?;
    let evidence: BTreeMap<_, _> = evidence.into_iter().collect();
    let matched = coverage(
        &mut tx,
        profile,
        id,
        query.revision,
        terms.owner.loan.as_of,
    )
    .await?
    .len();
    let rows: Vec<_> = page
        .into_iter()
        .map(|event| {
            let item = evidence.get(&event.key);
            let status = match item {
                Some(value) if value["valid"].as_bool() == Some(true) => "matched",
                Some(_) => "invalid",
                None => "unmatched",
            };
            json!({"event":event,"status":status,"match":item})
        })
        .collect();
    tx.commit().await?;
    Ok(Json(json!({
        "revision":query.revision,"total":events.len(),"matched":matched,"rows":rows,
        "next_offset":(offset+rows.len()<events.len()).then_some(offset+rows.len())
    })))
}

pub(super) async fn candidates(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CandidateQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (borrower, terms) = terms(&mut tx, profile, id, query.revision).await?;
    let event = events(&terms)
        .into_iter()
        .find(|event| event.key == query.event_key)
        .ok_or(ApiError::NotFound)?;
    let currency = serde_json::to_value(event.amount.currency).map_err(|_| ApiError::Internal)?;
    let currency = currency.as_str().ok_or(ApiError::Internal)?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT (to_jsonb(e)-'profile_id'-'borrower_id') || jsonb_build_object('amount',e.amount::text)
         FROM distributed_cash_eligible_legs e
         WHERE e.profile_id=$1 AND e.borrower_id=$2 AND e.happened_on=$3
           AND e.amount=$4 AND e.currency=$5
           AND NOT EXISTS(SELECT 1 FROM distributed_cash_matches m
             WHERE m.profile_id=e.profile_id AND m.operation_id=e.operation_id
               AND m.account_id=e.account_id AND m.revoked_at IS NULL
               AND (m.loan_id<>$6 OR (m.revision=$7 AND m.event_key<>$8)))
         ORDER BY e.operation_id,e.account_id LIMIT 101",
    )
    .bind(profile)
    .bind(borrower)
    .bind(event.date)
    .bind(event.amount.amount)
    .bind(currency)
    .bind(id)
    .bind(query.revision)
    .bind(&event.key)
    .fetch_all(&mut *tx)
    .await?;
    let truncated = rows.len() > 100;
    rows.truncate(100);
    tx.commit().await?;
    Ok(Json(json!({"event":event,"rows":rows,"truncated":truncated})))
}
