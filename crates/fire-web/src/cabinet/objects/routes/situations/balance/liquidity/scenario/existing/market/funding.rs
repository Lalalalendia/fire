use std::collections::{BTreeMap, BTreeSet};

use fire_core::{
    Collateral, Currency, MarginInput, MarginScenarioComparison, MarginScenarioInput,
    MarginScenarioMovement, MarginScenarioPath, MarginTariff, Money, PortfolioScenarioComparison,
    PortfolioScenarioProjection, compare_margin_scenarios,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use super::{ApiError, Context, invalid};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Amendment {
    opening_unpaid_fees: Money,
    #[serde(default)]
    pub(super) baseline_movements: Vec<MarginScenarioMovement>,
    #[serde(default)]
    pub(super) alternative_movements: Vec<MarginScenarioMovement>,
    #[serde(default)]
    alternative_tariffs: Vec<MarginTariff>,
    /// Both percentages are explicitly conditional, not broker-confirmed limits.
    collateral_haircut_percent: Option<Decimal>,
    stress_drop_percent: Option<Decimal>,
}

pub(super) fn tariffs(
    terms: &MarginInput,
    context: &Context<'_>,
    changes: &[MarginTariff],
) -> Result<Vec<MarginTariff>, ApiError> {
    let mut versions: BTreeMap<_, _> = terms
        .tariffs
        .iter()
        .filter(|row| row.effective_from <= context.through)
        .map(|row| (row.effective_from, row.clone()))
        .collect();
    let mut seen = BTreeSet::new();
    for row in changes {
        if row.effective_from <= context.date
            || row.effective_from > context.through
            || !seen.insert(row.effective_from)
        {
            return Err(invalid("Новые тарифы должны иметь разные будущие даты."));
        }
        versions.insert(row.effective_from, row.clone());
    }
    let start = context.date.succ_opt().ok_or(ApiError::Internal)?;
    let opening = versions
        .range(..=start)
        .next_back()
        .map(|(date, _)| *date)
        .ok_or_else(|| invalid("Нет тарифа на начало прогноза."))?;
    Ok(versions
        .into_iter()
        .filter(|(date, _)| *date >= opening)
        .map(|(_, row)| row)
        .collect())
}

pub(super) fn compare(
    amount: Decimal,
    terms: &MarginInput,
    request: &Amendment,
    portfolio: &PortfolioScenarioComparison,
    context: &Context<'_>,
    currency: Currency,
) -> Result<MarginScenarioComparison, ApiError> {
    let fees = request.opening_unpaid_fees;
    if fees.currency != currency || fees.amount < Decimal::ZERO || fees.amount > amount {
        return Err(invalid(
            "Начисленные проценты должны входить в подтверждённый остаток долга.",
        ));
    }
    let collateral = |path: &PortfolioScenarioProjection| -> Result<Vec<Collateral>, ApiError> {
        match (
            request.collateral_haircut_percent,
            request.stress_drop_percent,
        ) {
            (None, None) => Ok(Vec::new()),
            (Some(haircut), Some(stress)) => Ok(vec![Collateral {
                mark: path
                    .closing
                    .valued_market_by_currency
                    .get(&currency)
                    .copied()
                    .unwrap_or(Money::new(Decimal::ZERO, currency)),
                haircut_percent: haircut,
                stress_drop_percent: stress,
            }]),
            _ => Err(invalid(
                "Укажите оба дисконта обеспечения или оставьте оба пустыми.",
            )),
        }
    };
    compare_margin_scenarios(&MarginScenarioInput {
        as_of: context.date,
        through: context.through,
        opening_principal: Money::new(amount - fees.amount, currency),
        opening_unpaid_fees: fees,
        baseline: MarginScenarioPath {
            tariffs: tariffs(terms, context, &[])?,
            movements: request.baseline_movements.clone(),
            closing_collateral: collateral(&portfolio.baseline)?,
        },
        alternative: MarginScenarioPath {
            tariffs: tariffs(terms, context, &request.alternative_tariffs)?,
            movements: request.alternative_movements.clone(),
            closing_collateral: collateral(&portfolio.alternative)?,
        },
    })
    .map_err(|error| invalid(&error.to_string()))
}
