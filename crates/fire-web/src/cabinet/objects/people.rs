use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label};

#[derive(Deserialize)]
pub(super) struct NewPerson {
    label: String,
}

#[derive(Deserialize)]
pub(super) struct ChangePerson {
    label: String,
    archived: bool,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(p)-'profile_id' || jsonb_build_object('is_self',id=profile_id)
         FROM financial_people p WHERE profile_id=$1
         ORDER BY (id=profile_id) DESC, archived, label, id",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewPerson>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO financial_people (profile_id,id,label) VALUES ($1,$2,$3)")
        .bind(owner)
        .bind(id)
        .bind(name)
        .execute(&cabinet.pool)
        .await?;
    Ok(Json(
        json!({"id":id,"label":name,"archived":false,"is_self":false}),
    ))
}

pub(super) async fn change(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ChangePerson>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if id == owner {
        return Err(ApiError::Bad(
            "Нельзя изменить основной профиль «Я».".into(),
        ));
    }
    let name = label(&request.label)?;
    let changed = sqlx::query(
        "UPDATE financial_people SET label=$3,archived=$4 WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .bind(name)
    .bind(request.archived)
    .execute(&cabinet.pool)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(
        json!({"id":id,"label":name,"archived":request.archived,"is_self":false}),
    ))
}

pub(super) async fn require_active(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
) -> Result<(), ApiError> {
    let found = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM financial_people WHERE profile_id=$1 AND id=$2 AND NOT archived FOR SHARE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    found.map(|_| ()).ok_or(ApiError::NotFound)
}
