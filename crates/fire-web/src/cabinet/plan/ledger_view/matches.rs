use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{Days, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::cabinet::{ApiError, Cabinet, auth};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/plans/agenda", get(agenda))
        .route("/api/v1/cabinet/plans/{id}/candidates", get(candidates))
        .route("/api/v1/cabinet/plans/{id}/links", get(links))
        .route("/api/v1/cabinet/plans/{id}/unlink", post(unlink))
}

async fn agenda(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let through = Utc::now()
        .date_naive()
        .checked_add_days(Days::new(7))
        .ok_or(ApiError::Internal)?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM planned_movements p WHERE p.profile_id=$1 AND p.due_on<=$2
         AND p.amount<0 AND -p.amount > (SELECT coalesce(sum(m.amount),0) FROM plan_matches m
            WHERE m.profile_id=p.profile_id AND m.plan_id=p.id)",
    )
    .bind(owner)
    .bind(through)
    .fetch_one(&cabinet.pool)
    .await?;
    Ok(Json(json!({"count":count})))
}

#[derive(Deserialize)]
struct CandidatesPage {
    before: Option<Uuid>,
}

async fn candidates(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CandidatesPage>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',o.id,'label',o.label,'happened_on',o.happened_on,
            'amount',e.amount::text,'available', least(abs(e.amount)-alloc.fact,abs(p.amount)-alloc.plan)::text)
         FROM planned_movements p JOIN ledger_entries e ON e.profile_id=p.profile_id AND e.account_id=p.account_id
         JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         CROSS JOIN LATERAL (
           SELECT (SELECT coalesce(sum(m.amount),0) FROM plan_matches m
                  WHERE m.profile_id=p.profile_id AND m.plan_id=p.id) AS plan,
                  (SELECT coalesce(sum(m.amount),0) FROM plan_matches m JOIN planned_movements pm
                  ON pm.profile_id=m.profile_id AND pm.id=m.plan_id
                  WHERE m.profile_id=e.profile_id AND m.operation_id=e.operation_id AND pm.account_id=e.account_id) AS fact
         ) alloc
         WHERE p.profile_id=$1 AND p.id=$2 AND sign(e.amount)=sign(p.amount)
           AND abs(e.amount)>alloc.fact AND abs(p.amount)>alloc.plan
           AND NOT EXISTS(SELECT 1 FROM plan_matches m WHERE m.profile_id=p.profile_id
                AND m.plan_id=p.id AND m.operation_id=o.id)
           AND NOT import_operation_reversed(o.profile_id,o.id)
           AND NOT EXISTS(SELECT 1 FROM exchange_operations x WHERE x.profile_id=o.profile_id AND x.operation_id=o.id)
           AND NOT EXISTS(SELECT 1 FROM portfolio_trade_postings t WHERE t.profile_id=o.profile_id
                AND t.reversal_operation_id IS NOT NULL AND (t.operation_id=o.id OR t.reversal_operation_id=o.id))
           AND ($3::uuid IS NULL OR (o.happened_on,o.created_at,o.id) <
                (SELECT c.happened_on,c.created_at,c.id FROM ledger_operations c WHERE c.profile_id=$1 AND c.id=$3))
         ORDER BY o.happened_on DESC,o.created_at DESC,o.id DESC LIMIT 51"
    ).bind(owner).bind(id).bind(query.before).fetch_all(&cabinet.pool).await?;
    let next = if rows.len() > 50 {
        rows.pop();
        rows.last().map(|value| &value["id"])
    } else {
        None
    };
    Ok(Json(json!({"candidates":rows,"next":next})))
}

async fn links(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('operation_id',m.operation_id,'revision',m.link_revision,'amount',m.amount::text,
                                  'label',o.label,'happened_on',o.happened_on)
         FROM plan_matches m JOIN ledger_operations o ON o.profile_id=m.profile_id AND o.id=m.operation_id
         WHERE m.profile_id=$1 AND m.plan_id=$2 ORDER BY o.happened_on,o.id"
    ).bind(owner).bind(id).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
struct Unlink {
    operation_id: Uuid,
    revision: Option<Uuid>,
    confirm: bool,
}

async fn unlink(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Unlink>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if !input.confirm {
        return Err(ApiError::Bad("Подтвердите снятие связи с планом.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM planned_movements WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(input.operation_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let current: Option<Option<Uuid>> = sqlx::query_scalar(
        "SELECT link_revision FROM plan_matches WHERE profile_id=$1 AND plan_id=$2 AND operation_id=$3"
    ).bind(owner).bind(id).bind(input.operation_id).fetch_optional(&mut *tx).await?;
    if let Some(revision) = current {
        if revision != input.revision {
            return Err(ApiError::Conflict);
        }
        sqlx::query(
            "DELETE FROM plan_matches WHERE profile_id=$1 AND plan_id=$2 AND operation_id=$3",
        )
        .bind(owner)
        .bind(id)
        .bind(input.operation_id)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"unlinked":true})))
}
