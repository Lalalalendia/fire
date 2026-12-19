use std::collections::BTreeMap;

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use fire_core::{
    BondCoverageCandidate, BondCoverageGoal, BondCoverageInput, Money,
    compare_bond_coverage_with_ratios,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Assumption, bad, resolve_assumptions, selected_cash, sources};
use crate::cabinet::{ApiError, Cabinet, auth};

use crate::tools::BOND_REVERSE_SLOTS;

#[derive(Deserialize)]
pub(in crate::cabinet::portfolio) struct Cover {
    loan: Uuid,
    as_of: Option<NaiveDate>,
    token: String,
    #[serde(default)]
    candidates: Vec<Uuid>,
    horizon_months: u32,
    coverage_bps: u32,
    goal: BondCoverageGoal,
    reserve: Money,
    include_cash: bool,
    #[serde(default)]
    allow_bond_only: bool,
    #[serde(default)]
    include_redemption_for_timing: bool,
    #[serde(default)]
    compare_singles: bool,
    #[serde(default)]
    compare_ratios: bool,
    issues: Vec<Assumption>,
    #[serde(default)]
    basket: Vec<BondCoverageCandidate>,
    purchase_budget: Option<Money>,
}

pub(in crate::cabinet::portfolio) async fn cover(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Cover>,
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
    let c = source.loan.principal.currency;
    let cash = selected_cash(&source, request.include_cash, request.allow_bond_only)?;
    let archived: BTreeMap<_, _> = source
        .definitions
        .iter()
        .map(|row| (format!("bond:{}", row.id), row.archived))
        .collect();
    if request
        .basket
        .iter()
        .any(|row| archived.get(&row.instrument) != Some(&false))
    {
        return Err(bad("Для покупки выберите активный выпуск из снимка."));
    }
    let issues = resolve_assumptions(&source, request.issues)?;
    let input = BondCoverageInput {
        loan: source.loan.clone(),
        horizon_months: request.horizon_months,
        coverage_bps: request.coverage_bps,
        goal: request.goal,
        opening_cash: Money::new(cash, c),
        reserve: request.reserve,
        include_redemption_for_timing: request.include_redemption_for_timing,
        holdings: source.holdings.clone(),
        issues,
        basket: request.basket,
        purchase_budget: request.purchase_budget,
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        compare_bond_coverage_with_ratios(input, request.compare_singles, request.compare_ratios)
    })
    .await
    .map_err(|_| ApiError::Internal)?
    .map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Json(json!({
        "token":token,
        "as_of":source.as_of,
        "portfolio_revision":source.portfolio_revision,
        "loan_revision":source.loan_revision,
        "included_cash":Money::new(cash,c),
        "reserve":request.reserve,
        "result":result,
    })))
}
