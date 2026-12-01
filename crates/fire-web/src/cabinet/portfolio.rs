use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use fire_core::{PortfolioInput, Trade, calculate_portfolio};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label, portfolio_posting};

#[derive(Deserialize)]
pub(super) struct SavePortfolio {
    label: String,
    input: PortfolioInput,
    id: Uuid,
    revision: Option<i64>,
}

pub(super) async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<SavePortfolio>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let label = label(&request.label)?;
    let input = DbJson(request.input);
    let result =
        DbJson(calculate_portfolio(&input).map_err(|error| ApiError::Bad(error.to_string()))?);
    let id = request.id;
    let mut tx = cabinet.pool.begin().await?;
    if request.revision.is_some() {
        // A concurrent reconciliation must finish before the linked rows are checked.
        sqlx::query("SELECT id FROM private_portfolios WHERE profile_id=$1 AND id=$2 FOR UPDATE")
            .bind(owner)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
        let linked: Vec<(i32, DbJson<Trade>)> = sqlx::query_as(
            "SELECT trade_index,trade FROM portfolio_ledger_links WHERE profile_id=$1 AND portfolio_id=$2",
        ).bind(owner).bind(id).fetch_all(&mut *tx).await?;
        if linked.into_iter().any(|(index, trade)| {
            input.trades.get(index as usize) != Some(&trade.0) || trade.date > input.as_of
        }) {
            return Err(ApiError::Bad(
                "Сначала снимите связь с журналом у изменённых строк портфеля.".into(),
            ));
        }
        portfolio_posting::check_edit(&mut tx, owner, id, &input).await?;
    }
    let row: Option<i64> = match request.revision {
        None => sqlx::query_scalar(
            "INSERT INTO private_portfolios (profile_id,id,label,input,result)
             VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING revision",
        ).bind(owner).bind(id).bind(label).bind(&input).bind(&result).fetch_optional(&mut *tx).await?,
        Some(revision) => sqlx::query_scalar(
            "UPDATE private_portfolios SET label=$3,input=$4,result=$5,revision=revision+1,updated_at=now()
             WHERE profile_id=$1 AND id=$2 AND revision=$6 RETURNING revision",
        ).bind(owner).bind(id).bind(label).bind(&input).bind(&result).bind(revision).fetch_optional(&mut *tx).await?,
    };
    let revision = match row {
        Some(revision) => revision,
        None => sqlx::query_scalar(
            "SELECT revision FROM private_portfolios WHERE profile_id=$1 AND id=$2
             AND label=$3 AND input=$4 AND result=$5 AND revision=$6",
        )
        .bind(owner)
        .bind(id)
        .bind(label)
        .bind(&input)
        .bind(&result)
        .bind(
            request
                .revision
                .map_or(1, |revision| revision.saturating_add(1)),
        )
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Conflict)?,
    };
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":revision})))
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(p) FROM (SELECT id,label,revision,updated_at FROM private_portfolios
         WHERE profile_id=$1 ORDER BY updated_at DESC,id LIMIT 200) p",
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
    let row: Value = sqlx::query_scalar(
        "SELECT to_jsonb(p)-'profile_id' FROM private_portfolios p WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}
