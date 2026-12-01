mod bills;
mod calculations;
mod margins;
mod movements;
mod ownership;
mod people;
mod schedules;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::response::Html;
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

const KINDS: &[&str] = &[
    "cash",
    "loan",
    "mortgage",
    "deposit",
    "savings",
    "credit_card",
    "installment",
    "portfolio",
    "property",
    "income",
    "expense",
    "other",
];

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/cabinet", get(page))
        .route("/cabinet/objects/{id}", get(page))
        .route(
            "/objects.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/objects.js"),
                )
            }),
        )
        .route(
            "/object-settings.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-settings.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/people",
            get(people::list).post(people::create),
        )
        .route(
            "/api/v1/cabinet/people/{id}",
            axum::routing::post(people::change),
        )
        .route(
            "/object-movements.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-movements.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/movements",
            get(movements::list).post(movements::create),
        )
        .route(
            "/api/v1/cabinet/objects/{object_id}/movements/{kind}/{id}/remove",
            axum::routing::post(movements::remove),
        )
        .route(
            "/object-calendar.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-calendar.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/schedule",
            axum::routing::post(schedules::bind_schedule),
        )
        .route(
            "/object-bills.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-bills.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/bills",
            get(bills::list).post(bills::save),
        )
        .route(
            "/api/v1/cabinet/objects/{object}/bills/{id}/remove",
            axum::routing::post(bills::remove),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/margins",
            get(margins::list).post(margins::create),
        )
        .route("/api/v1/cabinet/objects", get(list).post(create))
        .route("/api/v1/cabinet/objects/{id}", get(load).post(update))
        .route(
            "/api/v1/cabinet/objects/{id}/ownership",
            axum::routing::post(ownership::change),
        )
}

async fn page() -> Html<&'static str> {
    Html(include_str!("../../../static/objects.html"))
}

#[derive(Deserialize)]
struct Page {
    after: Option<Uuid>,
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',id,'kind',kind,'label',label,'archived',archived,
                 'configured',settings IS NOT NULL OR EXISTS(SELECT 1 FROM financial_portfolio_objects l WHERE l.profile_id=financial_objects.profile_id AND l.object_id=financial_objects.id),'revision',revision)
         FROM financial_objects WHERE profile_id=$1 AND ($2::uuid IS NULL OR id>$2)
           AND NOT EXISTS(SELECT 1 FROM financial_margin_links m WHERE m.profile_id=financial_objects.profile_id AND m.margin_id=financial_objects.id)
         ORDER BY id LIMIT 101",
    )
    .bind(owner)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next_cursor = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"objects":rows,"next_cursor":next_cursor})))
}

#[derive(Deserialize)]
struct NewObject {
    id: Uuid,
    kind: String,
    label: String,
}

async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewObject>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    if !KINDS.contains(&request.kind.as_str()) {
        return Err(ApiError::Bad("Выберите тип финансового объекта.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("INSERT INTO financial_objects (profile_id,id,kind,label) VALUES ($1,$2,$3,$4)")
        .bind(owner)
        .bind(request.id)
        .bind(&request.kind)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    ownership::initial(&mut tx, owner, request.id).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":request.id,"revision":1})))
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let row = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(o)-'profile_id' FROM financial_objects o WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let mut row = row.ok_or(ApiError::NotFound)?;
    let margin_link = margins::describe(&mut tx, owner, id).await?;
    let ownership_id = margin_link
        .as_ref()
        .and_then(|link| serde_json::from_value(link["portfolio_object_id"].clone()).ok())
        .unwrap_or(id);
    let history = ownership::history(&mut tx, owner, ownership_id).await?;
    row["margin_link"] = json!(margin_link);
    row["schedule_binding"] = schedules::describe(&mut tx, owner, id).await?;
    tx.commit().await?;
    let result = match row.get("settings").filter(|value| !value.is_null()) {
        Some(settings) => {
            calculations::calculate(row["kind"].as_str().ok_or(ApiError::Internal)?, settings)?
        }
        None => Value::Null,
    };
    row["ownership"] = json!(history);
    row["result"] = result;
    Ok(Json(row))
}

#[derive(Deserialize)]
struct UpdateObject {
    revision: i64,
    label: String,
    archived: bool,
    settings: Option<Value>,
}

async fn update(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<UpdateObject>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    let mut tx = cabinet.pool.begin().await?;
    let linked_currency = margins::lock_parent(&mut tx, owner, id, request.archived).await?;
    let row: Option<(String, i64, Option<Value>)> = sqlx::query_as(
        "SELECT kind,revision,settings FROM financial_objects WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (kind, revision, previous) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    if previous.is_some() && request.settings.is_none() {
        return Err(ApiError::Bad(
            "Настроенный объект можно архивировать, но нельзя очистить его параметры.".into(),
        ));
    }
    if let Some(settings) = &request.settings {
        calculations::calculate(&kind, settings)?;
        if let Some(currency) = &linked_currency {
            if settings["terms"]["currency"].as_str() != Some(currency.as_str())
                || settings["terms"]["collateral"]
                    .as_array()
                    .is_some_and(|rows| !rows.is_empty())
            {
                return Err(ApiError::Bad(
                    "Валюта привязана к счёту; произвольное обеспечение не допускается.".into(),
                ));
            }
        }
    }
    if request.archived && (kind == "portfolio" || linked_currency.is_some()) {
        margins::guard_archive(
            &mut tx,
            owner,
            id,
            previous.is_some() || request.settings.is_some(),
            linked_currency.is_some(),
        )
        .await?;
    }
    schedules::synchronize(
        &mut tx,
        owner,
        id,
        &kind,
        name,
        request.settings.as_ref(),
        request.archived,
    )
    .await?;
    let next = sqlx::query_scalar::<_, i64>(
        "UPDATE financial_objects SET label=$3,archived=$4,settings=$5,
         revision=revision+1,updated_at=now() WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(id)
    .bind(name)
    .bind(request.archived)
    .bind(request.settings)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":next})))
}
