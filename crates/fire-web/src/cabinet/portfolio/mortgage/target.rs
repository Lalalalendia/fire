use std::collections::BTreeSet;

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use fire_core::{BondTargetInput, Money, solve_bond_target};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Assumption, bad, resolve_assumptions, selected_cash, sources};
use crate::cabinet::{ApiError, Cabinet, auth};
use crate::tools::BOND_REVERSE_SLOTS;

#[derive(Deserialize)]
pub(in crate::cabinet::portfolio) struct Target {
    loan: Uuid,
    as_of: Option<NaiveDate>,
    token: String,
    #[serde(default)]
    candidates: Vec<Uuid>,
    target_month: u32,
    monthly_budget: Money,
    reserve: Money,
    include_cash: bool,
    #[serde(default)]
    allow_bond_only: bool,
    issues: Vec<Assumption>,
}

pub(in crate::cabinet::portfolio) async fn target(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Target>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let slot = BOND_REVERSE_SLOTS
        .try_acquire()
        .map_err(|_| bad("Расчёт занят. Повторите запрос позже."))?;
    let source = sources(
        &cabinet,
        owner,
        id,
        request.loan,
        request.as_of,
        &request.candidates,
    )
    .await?;
    let token = source.token()?;
    if token != request.token {
        return Err(ApiError::Conflict);
    }
    let cash = selected_cash(&source, request.include_cash, request.allow_bond_only)?;
    let held: BTreeSet<_> = source
        .holdings
        .iter()
        .map(|row| row.instrument.as_str())
        .collect();
    let mut issues = resolve_assumptions(&source, request.issues)?;
    issues.retain(|row| held.contains(row.instrument.as_str()));
    let input = BondTargetInput {
        loan: source.loan.clone(),
        target_month: request.target_month,
        opening_cash: Money::new(cash, source.loan.principal.currency),
        reserve: request.reserve,
        monthly_budget: request.monthly_budget,
        holdings: source.holdings.clone(),
        issues,
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        solve_bond_target(input)
    })
    .await
    .map_err(|_| ApiError::Internal)?
    .map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Json(json!({
        "token":token,
        "as_of":source.as_of,
        "portfolio_revision":source.portfolio_revision,
        "loan_revision":source.loan_revision,
        "result":result,
    })))
}
