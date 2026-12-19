use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth, label};

pub(super) struct Save<'a> {
    id: Uuid,
    label: &'a str,
}

pub(super) fn requested(
    id: Option<Uuid>,
    name: Option<&str>,
) -> Result<Option<Save<'_>>, ApiError> {
    match (id, name) {
        (None, None) => Ok(None),
        (Some(id), Some(name)) => Ok(Some(Save {
            id,
            label: label(name)?,
        })),
        _ => Err(ApiError::Bad(
            "Укажите название сохраняемого расчёта.".into(),
        )),
    }
}

pub(super) async fn existing(
    cabinet: &Cabinet,
    owner: Uuid,
    save: &Save<'_>,
    selection: &Value,
) -> Result<Option<Value>, ApiError> {
    let value: Option<(String, Value, Value)> = sqlx::query_as(
        "SELECT label,selection,result FROM saved_object_strategies WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(save.id)
    .fetch_optional(&cabinet.pool)
    .await?;
    match value {
        None => Ok(None),
        Some((name, slots, mut result)) if name == save.label && slots == *selection => {
            result["saved_id"] = json!(save.id);
            Ok(Some(result))
        }
        Some(_) => Err(ApiError::Conflict),
    }
}

pub(super) async fn create(
    cabinet: &Cabinet,
    owner: Uuid,
    save: &Save<'_>,
    selection: Value,
    snapshot: Value,
    mut result: Value,
) -> Result<Value, ApiError> {
    let inserted = sqlx::query(
        "INSERT INTO saved_object_strategies(profile_id,id,label,selection,snapshot,result)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(profile_id,id) DO NOTHING",
    )
    .bind(owner)
    .bind(save.id)
    .bind(save.label)
    .bind(&selection)
    .bind(snapshot)
    .bind(&result)
    .execute(&cabinet.pool)
    .await?;
    if inserted.rows_affected() == 0 {
        return existing(cabinet, owner, save, &selection)
            .await?
            .ok_or(ApiError::Conflict);
    }
    result["saved_id"] = json!(save.id);
    Ok(result)
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',id,'label',label,'as_of',result->'as_of','horizon',result->'horizon',
            'allocation',selection->>'allocation','currency',result#>>'{opening,currency}','created_at',created_at)
         FROM saved_object_strategies WHERE profile_id=$1 ORDER BY created_at DESC,id LIMIT 100",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row: Option<(String, Value, Value, Value)> = sqlx::query_as(
        "SELECT label,selection,result,coalesce(snapshot->'object_revisions','null'::jsonb)
         FROM saved_object_strategies WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?;
    let (label, selection, result, revisions) = row.ok_or(ApiError::NotFound)?;
    let source_state = source_state(&cabinet, owner, &selection, &revisions).await?;
    Ok(Json(json!({
        "id": id, "label": label, "selection": selection, "result": result,
        "object_source_state": source_state,
    })))
}

// Only report the state of saved loan/deposit revisions. Journal balances,
// forecasts and rates may have changed even if all these objects still match.
async fn source_state(
    cabinet: &Cabinet,
    owner: Uuid,
    selection: &Value,
    snapshot: &Value,
) -> Result<&'static str, ApiError> {
    let parse_id = |value: &Value| value.as_str().and_then(|id| Uuid::parse_str(id).ok());
    let mut ids = Vec::new();
    let mut expected = Vec::new();
    for key in ["loan", "deposit"] {
        let Some(id) = parse_id(&selection[key]) else {
            return Ok("unknown");
        };
        ids.push(id);
        expected.push(snapshot[key].as_i64());
    }
    for key in ["extra_loans", "extra_deposits"] {
        for selected in selection[key].as_array().into_iter().flatten() {
            let Some(id) = parse_id(selected) else {
                return Ok("unknown");
            };
            ids.push(id);
            let revision = snapshot[key]
                .as_array()
                .into_iter()
                .flatten()
                .find(|row| parse_id(&row["id"]) == Some(id))
                .and_then(|row| row["revision"].as_i64());
            expected.push(revision);
        }
    }
    let current: Vec<(Uuid, i64, bool)> = sqlx::query_as(
        "SELECT id,revision,archived FROM financial_objects
         WHERE profile_id=$1 AND id=ANY($2)",
    )
    .bind(owner)
    .bind(&ids)
    .fetch_all(&cabinet.pool)
    .await?;
    let mut state = "same";
    for (id, revision) in ids.into_iter().zip(expected) {
        let Some((_, current, false)) = current.iter().find(|row| row.0 == id) else {
            return Ok("unavailable");
        };
        if let Some(revision) = revision {
            if *current != revision {
                state = "changed";
            }
        } else if state != "changed" {
            state = "unknown";
        }
    }
    Ok(state)
}
