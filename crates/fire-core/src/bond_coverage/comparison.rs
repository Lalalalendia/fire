use rust_decimal::Decimal;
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
    pub direct_full_cash_verified: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CoverageAlternative {
    pub instrument: String,
    pub result: Option<CoverageSummary>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct RatioPart {
    pub instrument: String,
    pub lots_per_step: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct CoverageRatioAlternative {
    pub key: String,
    pub basket: Vec<RatioPart>,
    pub result: Option<CoverageSummary>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BondCoverageComparison {
    pub primary: BondCoverageResult,
    pub alternatives: Vec<CoverageAlternative>,
    pub ratio_alternatives: Vec<CoverageRatioAlternative>,
    /// Cheapest verified goal among the actually evaluated, priced variants.
    /// "fixed" is the primary basket; other values are issue IDs or ratio keys.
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
        direct_full_cash_verified: result.direct_full_cash_verified,
    }
}

pub fn compare_bond_coverage(
    input: BondCoverageInput,
    compare_singles: bool,
) -> Result<BondCoverageComparison, CalculationError> {
    compare_bond_coverage_with_ratios(input, compare_singles, false)
}

// This fixed finite set is not a global integer optimizer. Each candidate
// is solved exactly using the same dates, price assumptions and limits.
fn ratio_weights(count: usize) -> Vec<Vec<u32>> {
    if !(2..=4).contains(&count) {
        return Vec::new();
    }
    let mut weights = vec![vec![1; count]];
    for i in 0..count {
        let mut row = vec![1; count];
        row[i] = 2;
        weights.push(row);
        if count == 2 {
            let mut row = vec![1; count];
            row[i] = 3;
            weights.push(row);
        }
    }
    if count == 2 {
        weights.extend([vec![2, 3], vec![3, 2]]);
    }
    weights
}

fn consider(cheapest: &mut Option<(String, Decimal)>, key: &str, result: &BondCoverageResult) {
    if let Some(cost) = result.purchase_cost.filter(|_| result.after.goal_met)
        && cheapest
            .as_ref()
            .is_none_or(|(_, previous)| cost.amount < *previous)
    {
        *cheapest = Some((key.to_string(), cost.amount));
    }
}

pub fn compare_bond_coverage_with_ratios(
    input: BondCoverageInput,
    compare_singles: bool,
    compare_ratios: bool,
) -> Result<BondCoverageComparison, CalculationError> {
    if (compare_singles || compare_ratios) && input.basket.len() > 4 {
        return Err(CalculationError::InvalidTerms(
            "сравнение не более четырёх выпусков",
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
                    consider(&mut cheapest, &instrument, &result);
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
    let mut ratio_alternatives = Vec::new();
    if compare_ratios {
        let current: Vec<_> = input.basket.iter().map(|row| row.lots_per_step).collect();
        for weights in ratio_weights(input.basket.len()) {
            if weights == current {
                continue;
            }
            let key = format!(
                "ratio:{}",
                weights
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(":")
            );
            let mut variant = input.clone();
            for (row, lots) in variant.basket.iter_mut().zip(weights) {
                row.lots_per_step = lots;
            }
            let basket = variant
                .basket
                .iter()
                .map(|row| RatioPart {
                    instrument: row.instrument.clone(),
                    lots_per_step: row.lots_per_step,
                })
                .collect();
            let (result, error) = match solve_bond_coverage(variant) {
                Ok(result) => {
                    consider(&mut cheapest, &key, &result);
                    (Some(summary(result)), None)
                }
                Err(error) => (None, Some(error.to_string())),
            };
            ratio_alternatives.push(CoverageRatioAlternative {
                key,
                basket,
                result,
                error,
            });
        }
    }
    Ok(BondCoverageComparison {
        primary,
        alternatives,
        ratio_alternatives,
        cheapest_known: cheapest.map(|(key, _)| key),
    })
}

#[cfg(test)]
mod tests {
    use super::ratio_weights;
    use std::collections::BTreeSet;

    #[test]
    fn ratio_search_has_a_fixed_small_unique_domain() {
        for (count, expected) in [(0, 0), (1, 0), (2, 7), (3, 4), (4, 5), (5, 0)] {
            let weights = ratio_weights(count);
            assert_eq!(weights.len(), expected);
            assert!(weights.iter().all(|row| row.len() == count));
            assert!(weights.iter().flatten().all(|&lot| (1..=3).contains(&lot)));
            assert_eq!(weights.iter().collect::<BTreeSet<_>>().len(), expected);
            if count > 1 {
                assert!(1 + count + weights.len() <= 10);
            }
        }
    }
}
