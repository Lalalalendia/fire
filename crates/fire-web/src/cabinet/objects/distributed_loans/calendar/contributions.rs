use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use fire_core::{
    DistributedCashTerms, DistributedContributionPlan, DistributedContributionReport,
    calculate_contribution_plan,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::{ApiError, Cabinet, CalendarQuery, auth, summary};

#[derive(Deserialize)]
struct SavePlan {
    financial_revision: i64,
    plan_revision: i64,
    plan: DistributedContributionPlan,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/contribution-plan",
            get(owner).post(save),
        )
        .route(
            "/api/v1/cabinet/shared-distributed-loans/{id}/contribution-plan",
            get(participant),
        )
}

fn report(
    terms: &DistributedCashTerms,
    plan: &DistributedContributionPlan,
    query: CalendarQuery,
) -> Result<DistributedContributionReport, ApiError> {
    let on = summary::reference_date(terms.owner.loan.as_of, query.on)?;
    calculate_contribution_plan(terms, plan, on).map_err(|error| ApiError::Bad(error.to_string()))
}

type Snapshot = (
    i64,
    DbJson<DistributedCashTerms>,
    Option<i64>,
    Option<DbJson<DistributedContributionPlan>>,
);

async fn owner(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CalendarQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let (revision, DbJson(terms), version, plan): Snapshot = sqlx::query_as(
        "SELECT l.revision,r.terms,p.plan_revision,p.plan
         FROM distributed_loans l JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         LEFT JOIN LATERAL (
           SELECT plan_revision,plan FROM distributed_contribution_plans
           WHERE profile_id=l.profile_id AND loan_id=l.id
           ORDER BY plan_revision DESC LIMIT 1
         ) p ON true WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let on = summary::reference_date(terms.owner.loan.as_of, query.on)?;
    let calculation = plan
        .as_ref()
        .map(|plan| report(&terms, &plan.0, CalendarQuery { on: Some(on) }))
        .transpose()?;
    Ok(Json(json!({
        "financial_revision":revision,"plan_revision":version.unwrap_or(0),
        "plan":plan.map(|value|value.0),"report":calculation
    })))
}

async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<SavePlan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let revision: i64 = sqlx::query_scalar(
        "SELECT revision FROM distributed_loans WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.financial_revision {
        return Err(ApiError::Conflict);
    }
    let previous: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(plan_revision),0) FROM distributed_contribution_plans
         WHERE profile_id=$1 AND loan_id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if previous != request.plan_revision {
        return Err(ApiError::Conflict);
    }
    let DbJson(terms): DbJson<DistributedCashTerms> = sqlx::query_scalar(
        "SELECT terms FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_one(&mut *tx)
    .await?;
    let calculation = report(&terms, &request.plan, CalendarQuery { on: None })?;
    let version = previous.checked_add(1).ok_or(ApiError::Internal)?;
    sqlx::query(
        "INSERT INTO distributed_contribution_plans
         (profile_id,loan_id,plan_revision,financial_revision,plan)
         VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(profile)
    .bind(id)
    .bind(version)
    .bind(revision)
    .bind(DbJson(&request.plan))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "financial_revision":revision,"plan_revision":version,
        "plan":request.plan,"report":calculation
    })))
}

async fn participant(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<CalendarQuery>,
) -> Result<Json<Value>, ApiError> {
    let recipient = auth::profile(&cabinet, &headers).await?;
    let (person, DbJson(terms), plan): (
        Uuid,
        DbJson<DistributedCashTerms>,
        Option<DbJson<DistributedContributionPlan>>,
    ) = sqlx::query_as(
        "SELECT a.person_id,r.terms,p.plan FROM distributed_loan_access a
         JOIN distributed_loans l ON l.profile_id=a.profile_id AND l.id=a.loan_id
         JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         LEFT JOIN LATERAL (
           SELECT plan FROM distributed_contribution_plans
           WHERE profile_id=l.profile_id AND loan_id=l.id
           ORDER BY plan_revision DESC LIMIT 1
         ) p ON true
         WHERE a.id=$1 AND a.recipient_profile_id=$2
           AND a.accepted_at IS NOT NULL AND a.revoked_at IS NULL",
    )
    .bind(id)
    .bind(recipient)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let as_of = terms.owner.loan.as_of;
    let on = summary::reference_date(as_of, query.on)?;
    let mut view = json!({
        "as_of":as_of,"reference_date":on,"snapshot_stale":on>as_of,"configured":false
    });
    let person = person.to_string();
    if let Some(DbJson(plan)) = plan {
        let own_plan = DistributedContributionPlan {
            starts_on: plan.starts_on,
            entries: plan
                .entries
                .into_iter()
                .filter(|entry| entry.participant_id == person)
                .collect(),
        };
        if !own_plan.entries.is_empty() {
            let calculation = report(&terms, &own_plan, CalendarQuery { on: Some(on) })?;
            let row = calculation.participants.first().ok_or(ApiError::Internal)?;
            view["configured"] = json!(true);
            view["starts_on"] = json!(calculation.starts_on);
            view["contributions"] = json!({
                "net_received":row.net_received,"due_through_snapshot":row.due_through_snapshot,
                "remaining_due_at_snapshot":row.remaining_due_at_snapshot,
                "overdue_at_snapshot":row.overdue_at_snapshot,"excess_after_plan":row.excess_after_plan,
                "refund_deficit":row.refund_deficit,"rows":row.rows
            });
        }
    }
    Ok(Json(view))
}
