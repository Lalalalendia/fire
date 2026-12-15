use chrono::NaiveDate;
use serde::Serialize;

use crate::CalculationError;

use super::allocation::allocate_input;
use super::refinance::{ChainParts, chain_parts, finish_chain};
use super::{
    FundingAllocation, FundingAllocationDay, FundingInput, FundingProjection, FundingRefinanceStep,
    FundingSettlement, calculate_combined_financing,
};

#[derive(Clone, Debug, Serialize)]
pub struct FundingStrategyResult {
    pub alternative: FundingProjection,
    pub settlements: Vec<FundingSettlement>,
    pub allocation_days: Vec<FundingAllocationDay>,
    pub allocation_after: Option<NaiveDate>,
}

/// Fixed rate changes and explicit payments are already in the supplied
/// terms. Validate the entire refinance chain first. Automatic allocation
/// then starts strictly after the last fixed prepayment or settlement,
/// using only the post-chain contractual calendar as its recycling base.
pub fn calculate_funding_strategy(
    input: &FundingInput,
    steps: &[FundingRefinanceStep],
    allocation: Option<&FundingAllocation>,
) -> Result<FundingStrategyResult, CalculationError> {
    let ChainParts {
        input: mut next,
        mut projection,
        settlements,
    } = if steps.is_empty() {
        ChainParts {
            input: input.clone(),
            projection: calculate_combined_financing(input)?,
            settlements: Vec::new(),
        }
    } else {
        chain_parts(input, steps)?
    };
    let mut allocation_days = Vec::new();
    let mut allocation_after = None;
    if let Some(request) = allocation {
        let boundary = next
            .contracts
            .iter()
            .flat_map(|row| row.terms.prepayments.iter().map(|event| event.date))
            .chain(settlements.iter().map(|row| row.on))
            .fold(input.as_of, NaiveDate::max);
        next.as_of = boundary;
        let (mut allocated, result) = allocate_input(&next, request)?;
        allocated.as_of = input.as_of;
        let revised = calculate_combined_financing(&allocated)?;
        if !projection
            .events
            .iter()
            .filter(|row| row.date <= boundary)
            .eq(revised.events.iter().filter(|row| row.date <= boundary))
            || projection
                .contracts
                .iter()
                .zip(&revised.contracts)
                .any(|(a, b)| {
                    a.id != b.id
                        || a.principal != b.principal
                        || a.accrued_interest != b.accrued_interest
                        || a.annual_percent != b.annual_percent
                })
        {
            return Err(CalculationError::InvalidTerms(
                "распределение изменяет фиксированные этапы",
            ));
        }
        projection = revised;
        allocation_days = result.days;
        allocation_after = Some(boundary);
    }
    let alternative = finish_chain(projection, &settlements)?;
    Ok(FundingStrategyResult {
        alternative,
        settlements,
        allocation_days,
        allocation_after,
    })
}
