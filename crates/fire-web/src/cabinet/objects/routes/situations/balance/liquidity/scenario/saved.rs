use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::cabinet::{auth, label};

use super::{ApiError, Cabinet, Request, calculate_preview, invalid};

const MAX_VERSIONS: i64 = 32;
const MAX_SCENARIOS: i64 = 32;
const MAX_SITUATION_ROWS: i64 = 128;
const MAX_BYTES: usize = 2 * 1024 * 1024;
const VERSION: &str = "sit-10-v1";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    id: Uuid,
    scenario_revision: i64,
    label: String,
    request: Request,
}

#[derive(Deserialize)]
struct Selected {
    revision: Option<i64>,
}

pub(in super::super::super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/situations/{id}/scenarios",
            get(list).post(save),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/scenarios/{scenario_id}",
            get(load),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/scenarios/{scenario_id}/revisions",
            get(history),
        )
}

async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let title = label(&input.label)?;
    if input.id.is_nil() || !(0..MAX_VERSIONS).contains(&input.scenario_revision) {
        return Err(invalid("Некорректный идентификатор или версия сценария."));
    }
    let baseline = input
        .request
        .baseline_token
        .clone()
        .ok_or(ApiError::Conflict)?;
    let assumptions = serde_json::to_value(&input.request).map_err(|_| ApiError::Internal)?;
    let situation_revision = input.request.revision;
    let as_of = input.request.as_of;
    let through = input.request.through;
    // Never accept a client-supplied result. Recompute the exact variant
    // using one consistent read snapshot and the supplied baseline token.
    let Json(result) = calculate_preview(cabinet.clone(), headers, id, input.request).await?;
    let current = result["current_revision"]
        .as_i64()
        .ok_or(ApiError::Internal)?;
    let bytes = serde_json::to_vec(&result).map_err(|_| ApiError::Internal)?;
    if bytes.len() > MAX_BYTES {
        return Err(invalid("Слишком большой результат для сохранения."));
    }
    let mut tx = cabinet.pool.begin().await?;
    let latest: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_situations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if latest != current {
        return Err(ApiError::Conflict);
    }
    let stored: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(revision),0) FROM financial_situation_scenarios
         WHERE profile_id=$1 AND situation_id=$2 AND id=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(input.id)
    .fetch_one(&mut *tx)
    .await?;
    if stored != input.scenario_revision {
        return Err(ApiError::Conflict);
    }
    let (variants, versions): (i64, i64) = sqlx::query_as(
        "SELECT count(DISTINCT id),count(*) FROM financial_situation_scenarios
         WHERE profile_id=$1 AND situation_id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if (stored == 0 && variants >= MAX_SCENARIOS) || versions >= MAX_SITUATION_ROWS {
        return Err(invalid("Достигнут лимит сохранённых сценариев ситуации."));
    }
    let revision = stored + 1;
    let created_at: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "INSERT INTO financial_situation_scenarios
         (profile_id,situation_id,id,revision,situation_revision,label,as_of,through,
          calculation_version,baseline_token,assumptions,result)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING created_at",
    )
    .bind(profile)
    .bind(id)
    .bind(input.id)
    .bind(revision)
    .bind(situation_revision)
    .bind(title)
    .bind(as_of)
    .bind(through)
    .bind(VERSION)
    .bind(&baseline)
    .bind(&assumptions)
    .bind(&result)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "id":input.id,"revision":revision,"situation_revision":situation_revision,
        "label":title,"calculation_version":VERSION,"created_at":created_at,
        "assumptions":assumptions,"result":result,"saved":true
    })))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    // The single query distinguishes an empty owned situation from an
    // unknown or foreign one and returns a consistent current version.
    let result: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('current_situation_revision',s.revision,'scenarios',coalesce((
            SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM (
                SELECT DISTINCT ON (id) id,revision,situation_revision,label,as_of,through,
                    calculation_version,created_at
                FROM financial_situation_scenarios
                WHERE profile_id=s.profile_id AND situation_id=s.id
                ORDER BY id,revision DESC
            ) v
        ),'[]'::jsonb)) FROM financial_situations s WHERE s.profile_id=$1 AND s.id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(result))
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, scenario_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<Selected>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let result: Value = sqlx::query_scalar(
        "SELECT (to_jsonb(v)-'profile_id'-'situation_id') ||
            jsonb_build_object('saved',true,'current_situation_revision',s.revision,
            'latest_scenario_revision',(SELECT max(revision) FROM financial_situation_scenarios
                WHERE profile_id=v.profile_id AND situation_id=v.situation_id AND id=v.id))
         FROM financial_situation_scenarios v JOIN financial_situations s
            ON s.profile_id=v.profile_id AND s.id=v.situation_id
         WHERE v.profile_id=$1 AND v.situation_id=$2 AND v.id=$3
           AND ($4::bigint IS NULL OR v.revision=$4)
         ORDER BY v.revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(id)
    .bind(scenario_id)
    .bind(query.revision)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(result))
}

async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, scenario_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('revision',revision,'situation_revision',situation_revision,
            'label',label,'as_of',as_of,'through',through,'created_at',created_at,
            'calculation_version',calculation_version)
         FROM financial_situation_scenarios WHERE profile_id=$1 AND situation_id=$2 AND id=$3
         ORDER BY revision DESC",
    )
    .bind(profile)
    .bind(id)
    .bind(scenario_id)
    .fetch_all(&cabinet.pool)
    .await?;
    if rows.is_empty() {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"id":scenario_id,"revisions":rows})))
}
