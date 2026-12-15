use std::collections::BTreeSet;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{
    CalculationError, Money, PrepaymentMode, ScheduledLoanPrepayment, dated_loan_schedule,
};

use super::{
    FundingBasis, FundingContract, FundingEventKind, FundingInput, FundingProjection, assemble,
    calculate_combined_financing,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingPayoffQuote {
    pub contract_id: String,
    pub quote: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingRefinance {
    pub on: NaiveDate,
    pub targets: Vec<FundingPayoffQuote>,
    /// A hypothetical new contract. Its principal must equal the exact
    /// gross payoff of all replaced contracts, in the same currency.
    pub successor: FundingContract,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingSettledContract {
    pub contract_id: String,
    pub principal: Money,
    pub interest: Money,
    pub payoff: Money,
    pub remaining_principal: Money,
    pub full_close: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingSettlement {
    pub on: NaiveDate,
    pub successor_id: String,
    pub targets: Vec<FundingSettledContract>,
    pub settled_principal: Money,
    pub settled_interest: Money,
    pub new_principal: Money,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingRefinanceResult {
    pub alternative: FundingProjection,
    pub settlement: FundingSettlement,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingRefinanceTarget {
    pub contract_id: String,
    pub amount: Money,
    /// None means exact full closure. A mode means a strict partial
    /// payment, including accrued interest, with positive principal reduction.
    pub mode: Option<PrepaymentMode>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingRefinanceStep {
    pub on: NaiveDate,
    pub targets: Vec<FundingRefinanceTarget>,
    pub successor: FundingContract,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingRefinanceChainResult {
    pub alternative: FundingProjection,
    pub settlements: Vec<FundingSettlement>,
}

fn settle(
    contract: &mut FundingContract,
    on: NaiveDate,
    target: &FundingRefinanceTarget,
) -> Result<FundingSettledContract, CalculationError> {
    let currency = contract.terms.principal.currency;
    let amount = target.amount.checked(currency, "сумма рефинансирования")?;
    if on <= contract.terms.issued_on
        || contract.terms.prepayments.iter().any(|row| row.date == on)
        || (target.mode.is_none() && contract.fees.iter().any(|fee| fee.date > on))
    {
        return Err(CalculationError::InvalidTerms(
            "дата закрытия или неопределённые будущие комиссии",
        ));
    }
    let mut terms = contract.terms.clone();
    terms.as_of = Some(on);
    let snapshot = dated_loan_schedule(terms)?;
    // No implicit ordering between a scheduled debit, the interest cutoff
    // and refinancing. The first implementation requires a distinct date.
    if snapshot.payments.iter().any(|row| {
        let debit = row.payment.date;
        let cutoff = row.accrual_through;
        (debit.min(cutoff)..=debit.max(cutoff)).contains(&on)
    }) {
        return Err(CalculationError::InvalidDate(
            "рефинансирование в интервале платежа и отсечки",
        ));
    }
    let principal = snapshot.outstanding_principal;
    let interest = snapshot.accrued_interest;
    let payoff = principal.amount + interest.amount;
    let full = target.mode.is_none();
    if principal.amount.is_zero()
        || (full && amount != payoff)
        || (!full && (amount <= interest.amount || amount >= payoff))
    {
        return Err(CalculationError::InvalidAmount(
            "точная сумма полного или частичного рефинансирования",
        ));
    }
    if full {
        contract.terms.prepayments.retain(|row| row.date < on);
        contract
            .terms
            .rate_changes
            .retain(|row| row.effective_on <= on);
    }
    contract.terms.prepayments.push(ScheduledLoanPrepayment {
        date: on,
        amount: target.amount,
        mode: target.mode.unwrap_or(PrepaymentMode::ReduceTerm),
    });
    let paid = Money::new(amount - interest.amount, currency);
    Ok(FundingSettledContract {
        contract_id: contract.id.clone(),
        principal: paid,
        interest,
        payoff: target.amount,
        remaining_principal: Money::new(principal.amount - paid.amount, currency),
        full_close: full,
    })
}

/// Backward-compatible full, direct single-step settlement.
pub fn calculate_combined_refinance(
    input: &FundingInput,
    request: &FundingRefinance,
) -> Result<FundingRefinanceResult, CalculationError> {
    let step = FundingRefinanceStep {
        on: request.on,
        targets: request
            .targets
            .iter()
            .map(|row| FundingRefinanceTarget {
                contract_id: row.contract_id.clone(),
                amount: row.quote,
                mode: None,
            })
            .collect(),
        successor: request.successor.clone(),
    };
    let mut result = calculate_refinance_chain(input, &[step])?;
    let settlement = result
        .settlements
        .pop()
        .ok_or(CalculationError::InvalidTerms("нет рефинансирования"))?;
    Ok(FundingRefinanceResult {
        alternative: result.alternative,
        settlement,
    })
}

fn apply_step(
    input: &mut FundingInput,
    step: &FundingRefinanceStep,
) -> Result<FundingSettlement, CalculationError> {
    if input.contracts.len() >= 32
        || step.targets.is_empty()
        || step.targets.len() > input.contracts.len()
        || step.successor.basis != FundingBasis::Origination
        || step.successor.terms.issued_on != step.on
        || input
            .contracts
            .iter()
            .any(|row| row.id == step.successor.id)
        || step
            .successor
            .terms
            .prepayments
            .iter()
            .any(|row| row.date <= step.on)
    {
        return Err(CalculationError::InvalidTerms("состав рефинансирования"));
    }
    let currency = step.successor.terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let mut targets = Vec::new();
    let mut ids = BTreeSet::new();
    for row in &step.targets {
        if row.amount.currency != currency || !ids.insert(row.contract_id.as_str()) {
            return Err(CalculationError::InvalidTerms("валюта или повтор договора"));
        }
        let contract = input
            .contracts
            .iter_mut()
            .find(|c| c.id == row.contract_id)
            .ok_or(CalculationError::InvalidTerms("договор рефинансирования"))?;
        targets.push(settle(contract, step.on, row)?);
    }
    targets.sort_by(|a, b| a.contract_id.cmp(&b.contract_id));
    let principal: Decimal = targets.iter().map(|row| row.principal.amount).sum();
    let interest: Decimal = targets.iter().map(|row| row.interest.amount).sum();
    let new_principal = money(principal + interest);
    if step.successor.terms.principal != new_principal {
        return Err(CalculationError::InvalidAmount("сумма нового кредита"));
    }
    input.contracts.push(step.successor.clone());
    Ok(FundingSettlement {
        on: step.on,
        successor_id: step.successor.id.clone(),
        targets,
        settled_principal: money(principal),
        settled_interest: money(interest),
        new_principal,
    })
}

fn mark_internal(
    projection: &mut FundingProjection,
    settlement: &FundingSettlement,
) -> Result<(), CalculationError> {
    let money = |amount| Money::new(amount, settlement.new_principal.currency);
    for target in &settlement.targets {
        let mut rows = projection.events.iter_mut().filter(|row| {
            row.contract_id == target.contract_id
                && row.date == settlement.on
                && row.kind == FundingEventKind::Prepayment
        });
        let row = rows
            .next()
            .ok_or(CalculationError::InvalidTerms("нет внутреннего платежа"))?;
        if rows.next().is_some()
            || row.cash.amount != -target.payoff.amount
            || row.cash.currency != target.payoff.currency
            || row.principal_change.amount != -target.principal.amount
            || row.interest_paid != target.interest
        {
            return Err(CalculationError::InvalidTerms(
                "расхождение внутреннего платежа",
            ));
        }
        row.kind = FundingEventKind::RefinancePayoff;
        row.cash = money(Decimal::ZERO);
    }
    let mut draws = projection.events.iter_mut().filter(|row| {
        row.contract_id == settlement.successor_id
            && row.kind == FundingEventKind::Draw
            && row.date == settlement.on
    });
    let draw = draws
        .next()
        .ok_or(CalculationError::InvalidTerms("нет нового договора"))?;
    if draws.next().is_some()
        || draw.cash != settlement.new_principal
        || draw.principal_change != settlement.new_principal
    {
        return Err(CalculationError::InvalidTerms(
            "расхождение нового договора",
        ));
    }
    draw.kind = FundingEventKind::RefinanceOpening;
    draw.cash = money(Decimal::ZERO);
    Ok(())
}

/// Up to eight chronological full or partial bank-to-bank settlements.
/// Earlier raw contractual events must survive every step unchanged.
/// Retag all internal legs only after validating the complete chain.
pub fn calculate_refinance_chain(
    input: &FundingInput,
    steps: &[FundingRefinanceStep],
) -> Result<FundingRefinanceChainResult, CalculationError> {
    let ChainParts {
        projection,
        settlements,
        ..
    } = chain_parts(input, steps)?;
    let alternative = finish_chain(projection, &settlements)?;
    Ok(FundingRefinanceChainResult {
        alternative,
        settlements,
    })
}

pub(super) struct ChainParts {
    pub input: FundingInput,
    pub projection: FundingProjection,
    pub settlements: Vec<FundingSettlement>,
}

pub(super) fn chain_parts(
    input: &FundingInput,
    steps: &[FundingRefinanceStep],
) -> Result<ChainParts, CalculationError> {
    if steps.is_empty() || steps.len() > 8 || input.contracts.len() + steps.len() > 32 {
        return Err(CalculationError::InvalidTerms(
            "число этапов рефинансирования",
        ));
    }
    let mut next = input.clone();
    let mut projection = calculate_combined_financing(input)?;
    let mut last = input.as_of;
    let mut settlements = Vec::new();
    for step in steps {
        if step.on <= last {
            return Err(CalculationError::InvalidDate(
                "этапы рефинансирования должны идти по возрастающим датам",
            ));
        }
        let settlement = apply_step(&mut next, step)?;
        let revised = calculate_combined_financing(&next)?;
        if !projection
            .events
            .iter()
            .filter(|row| row.date < step.on)
            .eq(revised.events.iter().filter(|row| row.date < step.on))
        {
            return Err(CalculationError::InvalidTerms(
                "изменение графика до этапа рефинансирования",
            ));
        }
        projection = revised;
        settlements.push(settlement);
        last = step.on;
    }
    Ok(ChainParts {
        input: next,
        projection,
        settlements,
    })
}

pub(super) fn finish_chain(
    mut projection: FundingProjection,
    settlements: &[FundingSettlement],
) -> Result<FundingProjection, CalculationError> {
    for settlement in settlements {
        mark_internal(&mut projection, settlement)?;
    }
    Ok(assemble(
        projection.as_of,
        projection.contracts,
        projection.events,
    ))
}
