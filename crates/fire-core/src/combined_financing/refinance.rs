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

fn close(
    contract: &mut FundingContract,
    on: NaiveDate,
    quote: Money,
) -> Result<FundingSettledContract, CalculationError> {
    let currency = contract.terms.principal.currency;
    let amount = quote.checked(currency, "сумма закрытия кредита")?;
    if on <= contract.terms.issued_on
        || contract.terms.prepayments.iter().any(|row| row.date == on)
        || contract.fees.iter().any(|fee| fee.date > on)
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
    if amount.is_zero() || amount != principal.amount + interest.amount {
        return Err(CalculationError::InvalidAmount(
            "точная сумма закрытия кредита",
        ));
    }
    contract.terms.prepayments.retain(|row| row.date < on);
    contract
        .terms
        .rate_changes
        .retain(|row| row.effective_on <= on);
    contract.terms.prepayments.push(ScheduledLoanPrepayment {
        date: on,
        amount: quote,
        mode: PrepaymentMode::ReduceTerm,
    });
    Ok(FundingSettledContract {
        contract_id: contract.id.clone(),
        principal,
        interest,
        payoff: quote,
    })
}

/// Full same-currency direct bank-to-bank settlement of one or more
/// contracts. The new principal and old payoff are internal, not cash.
pub fn calculate_combined_refinance(
    input: &FundingInput,
    request: &FundingRefinance,
) -> Result<FundingRefinanceResult, CalculationError> {
    let baseline = calculate_combined_financing(input)?;
    if request.on <= input.as_of
        || input.contracts.len() >= 32
        || request.targets.is_empty()
        || request.targets.len() > input.contracts.len()
        || request.successor.basis != FundingBasis::Origination
        || request.successor.terms.issued_on != request.on
        || input
            .contracts
            .iter()
            .any(|row| row.id == request.successor.id)
        || request
            .successor
            .terms
            .prepayments
            .iter()
            .any(|row| row.date <= request.on)
    {
        return Err(CalculationError::InvalidTerms("состав рефинансирования"));
    }
    let currency = request.successor.terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let mut next = input.clone();
    let mut targets = Vec::new();
    let mut ids = BTreeSet::new();
    for row in &request.targets {
        if row.quote.currency != currency || !ids.insert(row.contract_id.as_str()) {
            return Err(CalculationError::InvalidTerms(
                "валюта или повтор закрываемого кредита",
            ));
        }
        let contract = next
            .contracts
            .iter_mut()
            .find(|c| c.id == row.contract_id)
            .ok_or(CalculationError::InvalidTerms("договор рефинансирования"))?;
        targets.push(close(contract, request.on, row.quote)?);
    }
    targets.sort_by(|a, b| a.contract_id.cmp(&b.contract_id));
    let principal: Decimal = targets.iter().map(|row| row.principal.amount).sum();
    let interest: Decimal = targets.iter().map(|row| row.interest.amount).sum();
    let new_principal = money(principal + interest);
    if request.successor.terms.principal != new_principal {
        return Err(CalculationError::InvalidAmount("сумма нового кредита"));
    }
    next.contracts.push(request.successor.clone());
    let mut alternative = calculate_combined_financing(&next)?;
    if !baseline
        .events
        .iter()
        .filter(|row| row.date < request.on)
        .eq(alternative
            .events
            .iter()
            .filter(|row| row.date < request.on))
    {
        return Err(CalculationError::InvalidTerms(
            "изменение графика до рефинансирования",
        ));
    }
    for target in &targets {
        let mut rows = alternative.events.iter_mut().filter(|row| {
            row.contract_id == target.contract_id
                && row.date == request.on
                && row.kind == FundingEventKind::Prepayment
        });
        let row = rows
            .next()
            .ok_or(CalculationError::InvalidTerms("нет закрытия договора"))?;
        if rows.next().is_some()
            || row.cash.amount != -target.payoff.amount
            || row.principal_change.amount != -target.principal.amount
            || row.interest_paid != target.interest
        {
            return Err(CalculationError::InvalidTerms(
                "расхождение при закрытии договора",
            ));
        }
        row.kind = FundingEventKind::RefinancePayoff;
        row.cash = money(Decimal::ZERO);
    }
    let draw = alternative
        .events
        .iter_mut()
        .find(|row| {
            row.contract_id == request.successor.id
                && row.kind == FundingEventKind::Draw
                && row.date == request.on
        })
        .ok_or(CalculationError::InvalidTerms("нет нового договора"))?;
    draw.kind = FundingEventKind::RefinanceOpening;
    draw.cash = money(Decimal::ZERO);
    let alternative = assemble(input.as_of, alternative.contracts, alternative.events);
    Ok(FundingRefinanceResult {
        alternative,
        settlement: FundingSettlement {
            on: request.on,
            successor_id: request.successor.id.clone(),
            targets,
            settled_principal: money(principal),
            settled_interest: money(interest),
            new_principal,
        },
    })
}
