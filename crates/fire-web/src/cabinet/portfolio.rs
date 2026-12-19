mod bonds;
mod cash_binding;
mod mortgage;
mod posting;
mod reconciliation;

use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::{DateTime, Utc};
use fire_core::{Currency, PortfolioInput, calculate_portfolio_draft};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json as DbJson};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(bonds::routes())
        .merge(mortgage::routes())
        .route("/api/v1/cabinet/portfolios", get(list).post(save))
        .route("/api/v1/cabinet/portfolios/standalone", get(standalone))
        .route("/api/v1/cabinet/portfolios/{id}", get(load))
        .route(
            "/api/v1/cabinet/portfolios/{id}/cash-account",
            axum::routing::post(cash_binding::attach),
        )
        .route(
            "/api/v1/cabinet/portfolios/{id}/ledger",
            get(reconciliation::list),
        )
        .route(
            "/api/v1/cabinet/portfolios/{id}/ledger/{index}",
            get(reconciliation::candidates)
                .post(reconciliation::link)
                .delete(reconciliation::unlink),
        )
        .route(
            "/api/v1/cabinet/portfolios/{id}/ledger/{index}/posting",
            axum::routing::post(posting::post).delete(posting::reverse),
        )
}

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
    let result = DbJson(
        calculate_portfolio_draft(&input).map_err(|error| ApiError::Bad(error.to_string()))?,
    );
    let id = request.id;
    let mut tx = cabinet.pool.begin().await?;
    // Account labels are the current portfolio account keys. Until a
    // dedicated rename operation exists, a linked account cannot disappear.
    sqlx::query("SELECT id FROM private_portfolios WHERE profile_id=$1 AND id=$2 FOR UPDATE")
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    validate_bond_currencies(&mut tx, owner, &input).await?;
    protect_margin_accounts(&mut tx, owner, id, &input).await?;
    reconciliation::protect_trades(&mut tx, owner, id, &input).await?;
    posting::check_edit(&mut tx, owner, id, &input).await?;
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

async fn validate_bond_currencies(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    input: &PortfolioInput,
) -> Result<(), ApiError> {
    let entries: Vec<_> = input
        .trades
        .iter()
        .map(|r| (r.instrument.as_str(), r.price.currency))
        .chain(
            input
                .marks
                .iter()
                .map(|r| (r.instrument.as_str(), r.price.currency)),
        )
        .filter_map(|(key, currency)| Some((bond_id(key)?, currency)))
        .collect();
    let ids = entries.iter().map(|(id, _)| *id).collect::<BTreeSet<_>>();
    if ids.is_empty() {
        return Ok(());
    }
    let currencies: BTreeMap<Uuid, DbJson<Currency>> = sqlx::query_as(
        "SELECT DISTINCT ON (id) id,definition->'nominal'->'currency'
         FROM private_bond_definitions WHERE profile_id=$1 AND id=ANY($2)
         ORDER BY id,revision DESC",
    )
    .bind(owner)
    .bind(ids.into_iter().collect::<Vec<_>>())
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    if entries
        .iter()
        .any(|(id, currency)| currencies.get(id).is_some_and(|known| known.0 != *currency))
    {
        return Err(ApiError::Bad(
            "Валюта операции или котировки должна совпадать с валютой выбранного выпуска.".into(),
        ));
    }
    Ok(())
}

fn bond_id(instrument: &str) -> Option<Uuid> {
    Uuid::parse_str(instrument.strip_prefix("bond:")?).ok()
}

#[derive(Deserialize)]
pub(super) struct PortfolioFilter {
    #[serde(default)]
    unlinked: bool,
}
pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(filter): Query<PortfolioFilter>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(p) FROM (SELECT p.id,p.label,p.revision,p.updated_at FROM private_portfolios p
         WHERE p.profile_id=$1 AND (NOT $2 OR NOT EXISTS (
            SELECT 1 FROM financial_portfolio_objects o WHERE o.profile_id=p.profile_id AND o.portfolio_id=p.id
         )) ORDER BY p.updated_at DESC,p.id LIMIT 200) p",
    )
    .bind(owner)
    .bind(filter.unlinked)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
struct PortfolioPage {
    after_time: Option<DateTime<Utc>>,
    after_id: Option<Uuid>,
}

async fn standalone(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<PortfolioPage>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if page.after_time.is_some() != page.after_id.is_some() {
        return Err(ApiError::Bad(
            "Неполная ссылка на страницу портфелей.".into(),
        ));
    }
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',p.id,'label',p.label,'updated_at',p.updated_at)
         FROM private_portfolios p
         WHERE p.profile_id=$1 AND NOT EXISTS (
           SELECT 1 FROM financial_portfolio_objects o
           WHERE o.profile_id=p.profile_id AND o.portfolio_id=p.id
         )
         AND ($2::timestamptz IS NULL OR p.updated_at<$2 OR (p.updated_at=$2 AND p.id>$3::uuid))
         ORDER BY p.updated_at DESC,p.id LIMIT 25",
    )
    .bind(owner)
    .bind(page.after_time)
    .bind(page.after_id)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 24 {
        rows.pop();
        rows.last()
            .map(|r| json!({"time":r["updated_at"],"id":r["id"]}))
    } else {
        None
    };
    Ok(Json(json!({"portfolios":rows,"next":next})))
}

pub(super) async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut row: Value = sqlx::query_scalar(
        "SELECT to_jsonb(p)-'profile_id' FROM private_portfolios p WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    add_instrument_names(&cabinet, owner, &mut row).await?;
    Ok(Json(row))
}

pub(super) async fn add_instrument_names(
    cabinet: &Cabinet,
    owner: Uuid,
    row: &mut Value,
) -> Result<(), ApiError> {
    let ids: BTreeSet<_> = ["trades", "marks"]
        .into_iter()
        .filter_map(|field| row["input"][field].as_array())
        .flatten()
        .filter_map(|entry| bond_id(entry["instrument"].as_str()?))
        .collect();
    let mut names = BTreeMap::new();
    let mut details = BTreeMap::new();
    if !ids.is_empty() {
        let instruments: Vec<(Uuid, String, Value)> = sqlx::query_as(
            "SELECT DISTINCT ON (id) id,definition->>'name',
                jsonb_build_object('code',definition->'external_code',
                    'currency',definition->'nominal'->'currency','maturity',definition->'maturity')
             FROM private_bond_definitions
             WHERE profile_id=$1 AND id=ANY($2) ORDER BY id,revision DESC",
        )
        .bind(owner)
        .bind(ids.into_iter().collect::<Vec<_>>())
        .fetch_all(&cabinet.pool)
        .await?;
        for (id, name, data) in instruments {
            let key = format!("bond:{id}");
            names.insert(key.clone(), name);
            details.insert(key, data);
        }
    }
    row["instrument_names"] = json!(names);
    row["instrument_details"] = json!(details);
    Ok(())
}

pub(super) async fn active_object(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    portfolio: Uuid,
) -> Result<(), ApiError> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT o.id FROM financial_portfolio_objects l JOIN financial_objects o
           ON o.profile_id=l.profile_id AND o.id=l.object_id
         WHERE l.profile_id=$1 AND l.portfolio_id=$2 AND NOT o.archived FOR SHARE OF o",
    )
    .bind(owner)
    .bind(portfolio)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(())
}

pub(super) async fn protect_margin_accounts(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    id: Uuid,
    input: &PortfolioInput,
) -> Result<(), ApiError> {
    let linked_accounts: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT m.broker_account FROM financial_margin_links m
         JOIN financial_portfolio_objects l ON l.profile_id=m.profile_id AND l.object_id=m.portfolio_object_id
         WHERE l.profile_id=$1 AND l.portfolio_id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    if linked_accounts
        .iter()
        .any(|account| !input.trades.iter().any(|trade| &trade.account == account))
    {
        return Err(ApiError::Bad(
            "Нельзя удалить или переименовать счёт, связанный с маржинальным долгом.".into(),
        ));
    }
    Ok(())
}
