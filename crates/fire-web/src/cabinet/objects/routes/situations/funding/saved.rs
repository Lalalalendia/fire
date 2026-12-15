use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::cabinet::{auth, label};

use super::{ApiError, Cabinet, invalid, preview};

const MAX_VERSIONS: i64 = 32;
const MAX_ROWS: i64 = 128;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES: i64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    id: Uuid,
    revision: i64,
    label: String,
    preview_token: String,
    request: preview::Request,
}

#[derive(Deserialize)]
struct Selected {
    revision: Option<i64>,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}/calculations",
            get(list).post(save),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}/calculations/{calculation_id}",
            get(load),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}/calculations/{calculation_id}/revisions",
            get(history),
        )
}

async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, group)): Path<(Uuid, Uuid)>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let title = label(&input.label)?;
    if input.id.is_nil()
        || !(0..MAX_VERSIONS).contains(&input.revision)
        || input.preview_token.len() != 64
        || !input
            .preview_token
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(invalid(
            "Некорректная версия или контрольный идентификатор расчёта.",
        ));
    }
    let result =
        preview::calculate_preview(&cabinet, profile, situation, group, &input.request).await?;
    if result["preview_token"].as_str() != Some(input.preview_token.as_str()) {
        return Err(ApiError::Conflict);
    }
    let assumptions = serde_json::to_value(&input.request).map_err(|_| ApiError::Internal)?;
    let calculation_version = result["baseline"]["calculation_version"]
        .as_str()
        .ok_or(ApiError::Internal)?;
    let size = serde_json::to_vec(&result)
        .map_err(|_| ApiError::Internal)?
        .len()
        + serde_json::to_vec(&assumptions)
            .map_err(|_| ApiError::Internal)?
            .len();
    if size > MAX_BYTES {
        return Err(invalid("Слишком большой отчёт для сохранения."));
    }
    let mut tx = cabinet.pool.begin().await?;
    let _: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_situations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(situation)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let stored: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(revision),0) FROM financial_funding_calculations
         WHERE profile_id=$1 AND situation_id=$2 AND group_id=$3 AND id=$4",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .bind(input.id)
    .fetch_one(&mut *tx)
    .await?;
    if stored != input.revision {
        return Err(ApiError::Conflict);
    }
    let (rows, bytes): (i64, i64) = sqlx::query_as(
        "SELECT count(*),coalesce(sum(octet_length(result::text)::bigint
            +octet_length(assumptions::text)::bigint),0)::bigint
         FROM financial_funding_calculations WHERE profile_id=$1 AND situation_id=$2",
    )
    .bind(profile)
    .bind(situation)
    .fetch_one(&mut *tx)
    .await?;
    if rows >= MAX_ROWS
        || bytes + i64::try_from(size).map_err(|_| ApiError::Internal)? > MAX_TOTAL_BYTES
    {
        return Err(invalid("Достигнут лимит сохранённых расчётов ситуации."));
    }
    let revision = stored + 1;
    let row: Value = sqlx::query_scalar(
        "INSERT INTO financial_funding_calculations
         (profile_id,situation_id,group_id,id,revision,group_revision,label,as_of,
          calculation_version,preview_token,assumptions,result)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING to_jsonb(financial_funding_calculations)-'profile_id'-'situation_id'",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .bind(input.id)
    .bind(revision)
    .bind(input.request.revision)
    .bind(title)
    .bind(input.request.as_of)
    .bind(calculation_version)
    .bind(&input.preview_token)
    .bind(&assumptions)
    .bind(&result)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, group)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let row: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('group_id',$3::uuid,'calculations',coalesce((
            SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM (
                SELECT DISTINCT ON (id) id,revision,group_revision,label,as_of,created_at,calculation_version
                FROM financial_funding_calculations
                WHERE profile_id=$1 AND situation_id=$2 AND group_id=$3 ORDER BY id,revision DESC
            ) c),'[]'::jsonb))
         WHERE EXISTS(SELECT 1 FROM financial_funding_group_versions
            WHERE profile_id=$1 AND situation_id=$2 AND id=$3)",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, group, id)): Path<(Uuid, Uuid, Uuid)>,
    Query(query): Query<Selected>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let row: Value = sqlx::query_scalar(
        "SELECT to_jsonb(c)-'profile_id'-'situation_id'
         FROM financial_funding_calculations c
         WHERE profile_id=$1 AND situation_id=$2 AND group_id=$3 AND id=$4
           AND ($5::bigint IS NULL OR revision=$5) ORDER BY revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .bind(id)
    .bind(query.revision)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}

async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, group, id)): Path<(Uuid, Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('revision',revision,'group_revision',group_revision,
            'label',label,'as_of',as_of,'created_at',created_at,'calculation_version',calculation_version)
         FROM financial_funding_calculations
         WHERE profile_id=$1 AND situation_id=$2 AND group_id=$3 AND id=$4 ORDER BY revision DESC",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .bind(id)
    .fetch_all(&cabinet.pool)
    .await?;
    if rows.is_empty() {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"id":id,"revisions":rows})))
}
