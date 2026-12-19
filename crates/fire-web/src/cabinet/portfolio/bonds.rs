use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::NaiveDate;
use fire_core::{
    BondDefinition, BondIncomeDefinition, BondIncomeHolding, BondIncomeInput, BondScheduleRequest,
    PortfolioInput, build_bond_schedule, calculate_portfolio, project_bond_income,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use crate::cabinet::{ApiError, Cabinet, auth};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/bonds", get(list).post(save))
        .route("/api/v1/cabinet/bonds/{id}", get(load))
        .route("/api/v1/cabinet/portfolios/{id}/bond-income", get(income))
}

#[derive(Deserialize)]
struct Save {
    id: Uuid,
    revision: Option<i64>,
    definition: BondDefinition,
    #[serde(default)]
    archived: bool,
}

fn key(id: Uuid) -> String {
    format!("bond:{id}")
}

async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    // Incomplete payments are valid terms; contradictory amounts and dates are not.
    build_bond_schedule(&BondScheduleRequest {
        as_of: request.definition.nominal_on,
        definition: request.definition.clone(),
    })
    .map_err(|error| ApiError::Bad(error.to_string()))?;
    let previous = request.revision.unwrap_or(0);
    if previous < 0 || previous == i64::MAX {
        return Err(ApiError::Bad("Недопустимая версия облигации.".into()));
    }
    let revision = previous + 1;
    let definition = DbJson(&request.definition);
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO private_bond_definitions (profile_id,id,revision,definition,archived)
         SELECT $1,$2,$3,$4,$5 WHERE $6=(
            SELECT coalesce(max(revision),0) FROM private_bond_definitions
            WHERE profile_id=$1 AND id=$2)
         ON CONFLICT DO NOTHING RETURNING revision",
    )
    .bind(owner)
    .bind(request.id)
    .bind(revision)
    .bind(definition)
    .bind(request.archived)
    .bind(previous)
    .fetch_optional(&cabinet.pool)
    .await?;
    if inserted.is_none() {
        // A retry is idempotent only while the identical revision is still current.
        let same: Option<i64> = sqlx::query_scalar(
            "SELECT revision FROM private_bond_definitions
             WHERE profile_id=$1 AND id=$2 AND revision=$3 AND definition=$4 AND archived=$5
             AND revision=(SELECT max(revision) FROM private_bond_definitions WHERE profile_id=$1 AND id=$2)",
        )
        .bind(owner)
        .bind(request.id)
        .bind(revision)
        .bind(definition)
        .bind(request.archived)
        .fetch_optional(&cabinet.pool)
        .await?;
        if same.is_none() {
            return Err(ApiError::Conflict);
        }
    }
    Ok(Json(
        json!({"id":request.id,"instrument":key(request.id),"revision":revision}),
    ))
}

#[derive(Deserialize)]
struct List {
    after: Option<Uuid>,
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(query): Query<List>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(b)-'profile_id' || jsonb_build_object('instrument','bond:'||b.id::text)
         FROM (SELECT DISTINCT ON (id) * FROM private_bond_definitions
               WHERE profile_id=$1 AND ($2::uuid IS NULL OR id>$2)
               ORDER BY id,revision DESC LIMIT 201) b",
    )
    .bind(owner)
    .bind(query.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let more = rows.len() > 200;
    rows.truncate(200);
    let next = if more {
        rows.last().and_then(|r| r.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"bonds":rows,"next_after":next})))
}

#[derive(Deserialize)]
struct Revision {
    revision: Option<i64>,
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<Revision>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row: Value = sqlx::query_scalar(
        "SELECT to_jsonb(b)-'profile_id' || jsonb_build_object('instrument','bond:'||b.id::text)
         FROM private_bond_definitions b WHERE profile_id=$1 AND id=$2
         AND ($3::bigint IS NULL OR revision=$3) ORDER BY revision DESC LIMIT 1",
    )
    .bind(owner)
    .bind(id)
    .bind(query.revision)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}

#[derive(Deserialize)]
struct Income {
    through: NaiveDate,
    as_of: Option<NaiveDate>,
}

async fn income(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<Income>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (mut portfolio, revision): (DbJson<PortfolioInput>, i64) = sqlx::query_as(
        "SELECT input,revision FROM private_portfolios WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if let Some(date) = query.as_of {
        portfolio.0.as_of = date;
    }
    let value =
        calculate_portfolio(&portfolio.0).map_err(|error| ApiError::Bad(error.to_string()))?;
    let account_keys: BTreeSet<_> = value
        .positions
        .iter()
        .filter(|position| !position.quantity.is_zero())
        .map(|position| (position.account.clone(), position.currency))
        .collect();
    let without_issue: Vec<_> = value
        .positions
        .iter()
        .filter(|position| !position.instrument.starts_with("bond:") && !position.quantity.is_zero())
        .map(|p| json!({"instrument":p.instrument,"account":p.account,"quantity":p.quantity,"currency":p.currency}))
        .collect();
    let holdings: Vec<_> = value
        .positions
        .into_iter()
        .filter(|position| position.instrument.starts_with("bond:") && !position.quantity.is_zero())
        .map(|position| BondIncomeHolding {
            instrument: position.instrument,
            currency: position.currency,
            quantity: position.quantity,
        })
        .collect();
    let ids: Vec<_> = holdings
        .iter()
        .filter_map(|row| Uuid::parse_str(row.instrument.strip_prefix("bond:")?).ok())
        .collect();
    let versions: Vec<(Uuid, i64, DbJson<BondDefinition>)> = sqlx::query_as(
        "SELECT DISTINCT ON (id) id,revision,definition FROM private_bond_definitions
         WHERE profile_id=$1 AND id=ANY($2) ORDER BY id,revision DESC",
    )
    .bind(owner)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    let cash_accounts: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'broker_account',b.broker_account,'currency',b.currency,
            'cash_account_id',b.cash_account_id,
            'balance',jsonb_build_object('amount',
                coalesce(sum(e.amount) FILTER (WHERE o.happened_on<=$3),0)::text,
                'currency',b.currency))
         FROM portfolio_cash_accounts b
         LEFT JOIN ledger_entries e ON e.profile_id=b.profile_id AND e.account_id=b.cash_account_id
         LEFT JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         WHERE b.profile_id=$1 AND b.portfolio_id=$2
         GROUP BY b.broker_account,b.currency,b.cash_account_id
         ORDER BY b.broker_account,b.currency",
    )
    .bind(owner)
    .bind(id)
    .bind(portfolio.0.as_of)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let unbound_accounts: Vec<_> = account_keys
        .into_iter()
        .filter(|(account, currency)| {
            !cash_accounts.iter().any(|row| {
                row["broker_account"].as_str() == Some(account.as_str())
                    && row["currency"] == json!(currency)
            })
        })
        .map(|(account, currency)| json!({"broker_account":account,"currency":currency}))
        .collect();
    let revisions: Vec<_> = versions
        .iter()
        .map(|(id, rev, _)| json!({"id":id,"revision":rev}))
        .collect();
    let instrument_names: BTreeMap<_, _> = versions
        .iter()
        .map(|(id, _, def)| (key(*id), def.name.clone()))
        .collect();
    let input = BondIncomeInput {
        as_of: portfolio.0.as_of,
        through: query.through,
        holdings,
        definitions: versions
            .into_iter()
            .map(|(id, _, def)| BondIncomeDefinition {
                instrument: key(id),
                definition: def.0,
            })
            .collect(),
    };
    let mut projection =
        project_bond_income(&input).map_err(|error| ApiError::Bad(error.to_string()))?;
    projection.complete &= without_issue.is_empty();
    Ok(Json(json!({
        "portfolio_id":id,"portfolio_revision":revision,
        "definition_revisions":revisions,"projection":projection,
        "instrument_names":instrument_names,"positions_without_issue":without_issue,
        "cash_accounts":cash_accounts,"unbound_accounts":unbound_accounts,
    })))
}
