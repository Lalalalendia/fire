use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct Page {
    after: Option<Uuid>,
}

#[derive(Deserialize)]
pub(super) struct RevisionPage {
    after: Option<i64>,
}

#[derive(Deserialize)]
pub(super) struct DateQuery {
    on: Option<NaiveDate>,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',s.id,'revision',r.revision,'label',r.label,
            'description',r.description,'starts_on',r.starts_on,'archived',r.archived,
            'member_count',(SELECT count(*) FROM financial_situation_members m
                WHERE m.profile_id=s.profile_id AND m.situation_id=s.id AND m.revision=r.revision))
         FROM financial_situations s JOIN financial_situation_revisions r
           ON r.profile_id=s.profile_id AND r.situation_id=s.id AND r.revision=s.revision
         WHERE s.profile_id=$1 AND ($2::uuid IS NULL OR s.id>$2)
         ORDER BY s.id LIMIT 101",
    )
    .bind(profile)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"situations":rows,"next_cursor":next})))
}

pub(super) async fn current(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<DateQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    snapshot(&cabinet, profile, id, None, query.on).await
}

pub(super) async fn historical(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, revision)): Path<(Uuid, i64)>,
    Query(query): Query<DateQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    snapshot(&cabinet, profile, id, Some(revision), query.on).await
}

async fn snapshot(
    cabinet: &Cabinet,
    profile: Uuid,
    id: Uuid,
    revision: Option<i64>,
    on: Option<NaiveDate>,
) -> Result<Json<Value>, ApiError> {
    let on = on.unwrap_or_else(|| Utc::now().date_naive());
    let value: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',s.id,'revision',r.revision,'current_revision',s.revision,
            'label',r.label,'description',r.description,'starts_on',r.starts_on,
            'archived',r.archived,'on',$4::date,'members',coalesce((
                SELECT jsonb_agg(jsonb_build_object(
                    'kind',m.kind,'id',m.member_id,'valid_from',m.valid_from,
                    'valid_until',m.valid_until,'label',coalesce(o.label,p.label,d.label),
                    'object_kind',o.kind,'mortgage_purpose',o.mortgage_purpose,
                    'property_object_id',o.property_object_id,'source_archived',coalesce(o.archived,p.archived,false),
                    'source_revision',coalesce(o.revision,d.revision),
                    'bank_object_id',d.bank_object_id,'portfolio_object_id',ml.portfolio_object_id,
                    'active_on_date',m.valid_from<=$4 AND (m.valid_until IS NULL OR $4<m.valid_until))
                    ORDER BY m.kind,m.member_id)
                FROM financial_situation_members m
                LEFT JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
                LEFT JOIN financial_people p ON p.profile_id=m.profile_id AND p.id=m.person_id
                LEFT JOIN distributed_loans d ON d.profile_id=m.profile_id AND d.id=m.distributed_loan_id
                LEFT JOIN financial_margin_links ml ON ml.profile_id=m.profile_id AND ml.margin_id=m.object_id
                WHERE m.profile_id=r.profile_id AND m.situation_id=r.situation_id AND m.revision=r.revision
            ),'[]'::jsonb),'links',coalesce((
                SELECT jsonb_agg((to_jsonb(l)-'profile_id'-'situation_id'-'revision') ||
                    jsonb_build_object('active_on_date',l.valid_from<=$4 AND
                        (l.valid_until IS NULL OR $4<l.valid_until)) ORDER BY l.id)
                FROM financial_situation_links l
                WHERE l.profile_id=r.profile_id AND l.situation_id=r.situation_id AND l.revision=r.revision
            ),'[]'::jsonb))
         FROM financial_situations s JOIN financial_situation_revisions r
           ON r.profile_id=s.profile_id AND r.situation_id=s.id
          AND r.revision=coalesce($3::bigint,s.revision)
         WHERE s.profile_id=$1 AND s.id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(on)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(value))
}

pub(super) async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(page): Query<RevisionPage>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r)-'profile_id' FROM financial_situation_revisions r
         WHERE profile_id=$1 AND situation_id=$2 AND ($3::bigint IS NULL OR revision>$3)
         ORDER BY revision LIMIT 101",
    )
    .bind(profile)
    .bind(id)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    if rows.is_empty() {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_situations WHERE profile_id=$1 AND id=$2)",
        )
        .bind(profile)
        .bind(id)
        .fetch_one(&cabinet.pool)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("revision")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"revisions":rows,"next_cursor":next})))
}
