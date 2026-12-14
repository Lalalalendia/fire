use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_cash::{
    DistributedCashResult, DistributedCashTerms, calculate_distributed_cash,
};
use crate::loan_rates::LoanRateChange;
use crate::money::{check_amount, check_horizon, check_rate};
use crate::{CalculationError, InterestDayCount, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedRatePreviewRequest {
    pub change: LoanRateChange,
    pub horizon: NaiveDate,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedRatePreview {
    pub terms: DistributedCashTerms,
    pub as_of: NaiveDate,
    pub horizon: NaiveDate,
    pub old_future_interest: Money,
    pub new_future_interest: Money,
    pub bank_interest_saved: Money,
}

fn at(
    base: &DistributedCashTerms,
    date: NaiveDate,
) -> Result<DistributedCashResult, CalculationError> {
    let mut terms = base.clone();
    terms.owner.loan.as_of = date;
    calculate_distributed_cash(&terms)
}

/// Append a future, explicitly confirmed change to the same bank contract.
/// The existing payment history and initial APR remain untouched.
pub fn preview_distributed_rate(
    base: &DistributedCashTerms,
    request: &DistributedRatePreviewRequest,
) -> Result<DistributedRatePreview, CalculationError> {
    let initial = calculate_distributed_cash(base)?;
    let loan = &base.owner.loan;
    let as_of = loan.as_of;
    let effective = request.change.effective_on;
    check_horizon(as_of, request.horizon)?;
    if effective <= as_of
        || effective > request.horizon
        || loan
            .rate_changes
            .iter()
            .any(|change| change.effective_on >= effective)
    {
        return Err(CalculationError::InvalidDate("новая дата ставки"));
    }
    let mut terms = base.clone();
    terms.owner.loan.rate_changes.push(request.change);
    let unchanged = calculate_distributed_cash(&terms)?;
    if initial != unchanged {
        return Err(CalculationError::InvalidTerms("изменение прошлых остатков"));
    }
    let old = at(base, request.horizon)?;
    let new = at(&terms, request.horizon)?;
    let accrued = initial.owner.loan.bank_interest.amount;
    let old_interest = old.owner.loan.bank_interest.amount - accrued;
    let new_interest = new.owner.loan.bank_interest.amount - accrued;
    let money = |amount| Money::new(amount, loan.principal.currency);
    Ok(DistributedRatePreview {
        terms,
        as_of,
        horizon: request.horizon,
        old_future_interest: money(old_interest),
        new_future_interest: money(new_interest),
        bank_interest_saved: money(old_interest - new_interest),
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedRefinanceRequest {
    pub refinance_on: NaiveDate,
    pub horizon: NaiveDate,
    /// Full old bank payoff, quoted for refinance_on.
    pub quoted_payoff: Money,
    pub new_annual_percent: Decimal,
    pub new_day_count: InterestDayCount,
    /// Cash fee paid by the borrower, not financed or charged to participants.
    pub owner_cash_fee: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedRefinanceParticipant {
    pub participant_id: String,
    pub old_principal: Money,
    pub old_unpaid_interest: Money,
    pub new_principal: Money,
    /// Existing personal debt including any unpaid private interest at closing.
    pub personal_claim_at_transition: Money,
    pub total_obligation_at_transition: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedRefinancePreview {
    pub as_of: NaiveDate,
    pub refinance_on: NaiveDate,
    pub horizon: NaiveDate,
    pub old_principal: Money,
    pub old_unpaid_interest: Money,
    pub new_principal: Money,
    pub old_future_interest: Money,
    pub new_future_interest: Money,
    pub owner_cash_fee: Money,
    /// Old future interest minus new future interest and cash fee.
    pub net_savings: Money,
    pub personal_claims_at_transition: Money,
    pub held_participant_cash_at_transition: Money,
    pub participants: Vec<DistributedRefinanceParticipant>,
}

/// A non-mutating, same-currency, exact-payoff, no-payment comparison.
/// Do not represent the refinancing proceeds as the borrower's own advance.
pub fn preview_distributed_refinance(
    base: &DistributedCashTerms,
    request: &DistributedRefinanceRequest,
) -> Result<DistributedRefinancePreview, CalculationError> {
    calculate_distributed_cash(base)?;
    let loan = &base.owner.loan;
    let currency = loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    check_horizon(loan.as_of, request.refinance_on)?;
    check_horizon(request.refinance_on, request.horizon)?;
    check_horizon(loan.balance_on, request.horizon)?;
    if request.horizon == request.refinance_on {
        return Err(CalculationError::InvalidDate("горизонт рефинансирования"));
    }
    check_rate(request.new_annual_percent, 200, "ставка рефинансирования")?;
    let quoted = request
        .quoted_payoff
        .checked(currency, "сумма закрытия банка")?;
    let fee = request
        .owner_cash_fee
        .checked(currency, "комиссия заёмщика")?;
    let closing = at(base, request.refinance_on)?;
    let bank = &closing.owner.loan;
    let payoff = bank.bank_principal.amount + bank.bank_interest.amount;
    if payoff.is_zero() || quoted != payoff {
        return Err(CalculationError::InvalidTerms(
            "сумма закрытия не совпадает с расчётом",
        ));
    }
    let old_end = at(base, request.horizon)?;
    let old_interest = old_end.owner.loan.bank_interest.amount - bank.bank_interest.amount;
    let new_interest = request.new_day_count.interest(
        payoff,
        request.new_annual_percent,
        request.refinance_on,
        request.horizon,
    );
    check_amount(payoff + new_interest, "остаток нового кредита")?;
    check_amount(new_interest + fee, "расходы рефинансирования")?;
    let private = closing.private.as_ref();
    let mut participants = Vec::with_capacity(bank.participants.len());
    for balance in &bank.participants {
        let claim = closing
            .owner
            .claims
            .iter()
            .find(|row| row.participant_id == balance.participant_id);
        let personal = private.and_then(|private| {
            private
                .participants
                .iter()
                .find(|row| row.participant_id == balance.participant_id)
        });
        let personal_amount = personal.map_or_else(
            || {
                claim.map_or(Decimal::ZERO, |row| {
                    row.principal.amount + row.interest.amount
                })
            },
            |row| row.remaining_claims.amount,
        );
        let principal = balance.principal.amount + balance.interest.amount;
        participants.push(DistributedRefinanceParticipant {
            participant_id: balance.participant_id.clone(),
            old_principal: balance.principal,
            old_unpaid_interest: balance.interest,
            new_principal: money(principal),
            personal_claim_at_transition: money(personal_amount),
            total_obligation_at_transition: money(principal + personal_amount),
        });
    }
    let personal_total =
        private.map_or(closing.owner.owner_claims_total, |row| row.remaining_claims);
    if participants
        .iter()
        .map(|row| row.new_principal.amount)
        .sum::<Decimal>()
        != payoff
        || participants
            .iter()
            .map(|row| row.personal_claim_at_transition.amount)
            .sum::<Decimal>()
            != personal_total.amount
    {
        return Err(CalculationError::InvalidTerms("сохранение обязательств"));
    }
    Ok(DistributedRefinancePreview {
        as_of: loan.as_of,
        refinance_on: request.refinance_on,
        horizon: request.horizon,
        old_principal: bank.bank_principal,
        old_unpaid_interest: bank.bank_interest,
        new_principal: money(payoff),
        old_future_interest: money(old_interest),
        new_future_interest: money(new_interest),
        owner_cash_fee: request.owner_cash_fee,
        net_savings: money(old_interest - new_interest - fee),
        personal_claims_at_transition: personal_total,
        held_participant_cash_at_transition: closing.cash_held,
        participants,
    })
}
