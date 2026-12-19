use serde::Serialize;

use super::{BondCoverageInput, BondCoverageResult, CoveragePurchase, solve_bond_coverage};
use crate::{CalculationError, Money};

#[derive(Clone, Debug, Serialize)]
pub struct CoverageSummary {
    pub status: &'static str,
    pub goal_met: bool,
    pub coupon_gap: Money,
    pub additional_cash_required: Money,
    pub purchase_cost: Option<Money>,
    pub purchases: Vec<CoveragePurchase>,
    pub first_deficit: Option<chrono::NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CoverageAlternative {
    pub instrument: String,
    pub result: Option<CoverageSummary>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BondCoverageComparison {
    pub primary: BondCoverageResult,
    pub alternatives: Vec<CoverageAlternative>,
    /// Cheapest verified goal among the actually evaluated, priced variants.
    /// "fixed" is the primary basket; other values are single issue IDs.
    pub cheapest_known: Option<String>,
}

fn summary(result: BondCoverageResult) -> CoverageSummary {
    CoverageSummary {
        status: result.status,
        goal_met: result.after.goal_met,
        coupon_gap: result.after.coupon_gap,
        additional_cash_required: result.after.additional_cash_required,
        purchase_cost: result.purchase_cost,
        purchases: result.purchases,
        first_deficit: result.after.first_deficit,
    }
}

pub fn compare_bond_coverage(
    input: BondCoverageInput,
    compare_singles: bool,
) -> Result<BondCoverageComparison, CalculationError> {
    if compare_singles && input.basket.len() > 4 {
        return Err(CalculationError::InvalidTerms(
            "сравнение не более четырёх отдельных выпусков",
        ));
    }
    let primary = solve_bond_coverage(input.clone())?;
    let mut cheapest = primary
        .purchase_cost
        .filter(|_| primary.after.goal_met)
        .map(|cost| ("fixed".to_string(), cost.amount));
    let mut alternatives = Vec::new();
    if compare_singles && input.basket.len() > 1 {
        for candidate in &input.basket {
            let mut variant = input.clone();
            let mut single = candidate.clone();
            single.lots_per_step = 1;
            variant.basket = vec![single];
            let instrument = candidate.instrument.clone();
            match solve_bond_coverage(variant) {
                Ok(result) => {
                    if let Some(cost) = result.purchase_cost.filter(|_| result.after.goal_met)
                        && cheapest
                            .as_ref()
                            .is_none_or(|(_, previous)| cost.amount < *previous)
                    {
                        cheapest = Some((instrument.clone(), cost.amount));
                    }
                    alternatives.push(CoverageAlternative {
                        instrument,
                        result: Some(summary(result)),
                        error: None,
                    });
                }
                Err(error) => alternatives.push(CoverageAlternative {
                    instrument,
                    result: None,
                    error: Some(error.to_string()),
                }),
            }
        }
    }
    Ok(BondCoverageComparison {
        primary,
        alternatives,
        cheapest_known: cheapest.map(|(key, _)| key),
    })
}
