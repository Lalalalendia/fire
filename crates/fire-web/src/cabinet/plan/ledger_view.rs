mod creation;
mod matches;

use axum::Router;
use axum::extract::{Json, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{Days, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/plans",
            get(super::list).post(creation::create),
        )
        .route("/api/v1/cabinet/plans/view", get(list))
        .route(
            "/api/v1/cabinet/plans/{id}/savings-interest",
            post(creation::link_interest),
        )
        .merge(matches::routes())
}

#[derive(Deserialize)]
pub(super) struct LedgerView {
    object: Option<Uuid>,
    plan: Option<Uuid>,
    #[serde(default)]
    all: bool,
    after_on: Option<NaiveDate>,
    after_id: Option<Uuid>,
}

/// This view is paginated independently of the original /plans API.
pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(query): Query<LedgerView>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if query.after_on.is_some() != query.after_id.is_some() {
        return Err(ApiError::Bad(
            "Неполная ссылка на страницу платежей.".into(),
        ));
    }
    let through = (!query.all && query.plan.is_none())
        .then(|| Utc::now().date_naive().checked_add_days(Days::new(30)))
        .flatten();
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let object_label: Option<String> = match query.object {
        None => None,
        Some(id) => {
            sqlx::query_scalar("SELECT label FROM financial_objects WHERE profile_id=$1 AND id=$2")
                .bind(owner)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?
        }
    };
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'id',p.id,'due_on',p.due_on,'label',p.label,'account_id',p.account_id,
            'account',a.label,'currency',a.currency,'amount',p.amount::text,
            'remaining',(abs(p.amount)-matched.paid)::text)
         FROM planned_movements p JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
         CROSS JOIN LATERAL (
           SELECT coalesce(sum(m.amount),0) AS paid FROM plan_matches m
           WHERE m.profile_id=p.profile_id AND m.plan_id=p.id
         ) matched
         WHERE p.profile_id=$1
           AND ($2::uuid IS NULL OR EXISTS(
             SELECT 1 FROM financial_object_plans l
             WHERE l.profile_id=p.profile_id AND l.plan_id=p.id AND l.object_id=$2))
           AND ($3::date IS NULL OR (p.due_on<=$3 AND abs(p.amount)>matched.paid))
           AND ($4::date IS NULL OR (p.due_on,p.id)>($4,$5::uuid))
           AND ($6::uuid IS NULL OR p.id=$6)
         ORDER BY p.due_on,p.id LIMIT 51",
    )
    .bind(owner)
    .bind(query.object)
    .bind(through)
    .bind(query.after_on)
    .bind(query.after_id)
    .bind(query.plan)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let next = if rows.len() > 50 {
        rows.pop();
        rows.last()
            .map(|r| json!({"due_on":r["due_on"],"id":r["id"]}))
    } else {
        None
    };
    Ok(Json(
        json!({"plans":rows,"next":next,"object_label":object_label}),
    ))
}
