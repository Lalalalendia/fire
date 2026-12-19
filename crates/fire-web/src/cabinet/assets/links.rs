use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::Utc;
use fire_core::{PortfolioInput, calculate_portfolio};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct ConnectPortfolio {
    portfolio_id: Option<Uuid>,
}

pub(super) async fn portfolio(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('portfolio',CASE WHEN p.id IS NULL THEN NULL ELSE to_jsonb(p)-'profile_id' END)
         FROM financial_objects o
         LEFT JOIN financial_portfolio_objects l ON l.profile_id=o.profile_id AND l.object_id=o.id
         LEFT JOIN private_portfolios p ON p.profile_id=l.profile_id AND p.id=l.portfolio_id
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='portfolio'",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&cabinet.pool)
    .await?;
    let mut row = row.ok_or(ApiError::NotFound)?;
    if row["portfolio"].is_object() {
        super::super::portfolio::add_instrument_names(&cabinet, owner, &mut row["portfolio"])
            .await?;
    }
    Ok(Json(row))
}

pub(super) async fn connect_portfolio(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<ConnectPortfolio>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let name: String = sqlx::query_scalar(
        "SELECT label FROM financial_objects WHERE profile_id=$1 AND id=$2 AND kind='portfolio'
         AND NOT archived FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let linked: Option<Uuid> = sqlx::query_scalar(
        "SELECT portfolio_id FROM financial_portfolio_objects WHERE profile_id=$1 AND object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = linked {
        if request.portfolio_id.is_some_and(|wanted| wanted != id) {
            return Err(ApiError::Conflict);
        }
        return Ok(Json(json!({"portfolio_id":id})));
    }
    let id = if let Some(id) = request.portfolio_id {
        sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM private_portfolios WHERE profile_id=$1 AND id=$2 FOR UPDATE",
        )
        .bind(owner)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?
    } else {
        let input = PortfolioInput {
            as_of: Utc::now().date_naive(),
            trades: Vec::new(),
            marks: Vec::new(),
        };
        let result =
            calculate_portfolio(&input).map_err(|error| ApiError::Bad(error.to_string()))?;
        let id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO private_portfolios(profile_id,id,label,input,result) VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(owner)
        .bind(id)
        .bind(name)
        .bind(DbJson(input))
        .bind(DbJson(result))
        .execute(&mut *tx)
        .await?;
        id
    };
    let inserted = sqlx::query(
        "INSERT INTO financial_portfolio_objects(profile_id,object_id,portfolio_id)
         VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    )
    .bind(owner)
    .bind(object)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() != 1 {
        return Err(ApiError::Conflict);
    }
    tx.commit().await?;
    Ok(Json(json!({"portfolio_id":id})))
}
