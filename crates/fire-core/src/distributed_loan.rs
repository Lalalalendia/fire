use std::cmp::Reverse;
use std::collections::BTreeSet;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::day_count::InterestFactor;
use crate::loan_balance::MAX_LOAN_PAYMENTS;
use crate::loan_rates::LoanRateHistory;
use crate::money::{check_amount, check_horizon};
use crate::{CalculationError, InterestDayCount, LoanRateChange, Money};

const MAX_PARTICIPANTS: usize = 100;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedLoanShare {
    pub participant_id: String,
    pub principal: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedLoanAllocation {
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
}

/// Confirmed application by the bank, not a transfer from a participant.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedLoanPayment {
    pub date: NaiveDate,
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub allocations: Vec<DistributedLoanAllocation>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedLoanTerms {
    pub principal: Money,
    pub shares: Vec<DistributedLoanShare>,
    pub annual_percent: Decimal,
    #[serde(default)]
    pub rate_changes: Vec<LoanRateChange>,
    pub balance_on: NaiveDate,
    pub as_of: NaiveDate,
    pub day_count: InterestDayCount,
    #[serde(default)]
    pub payments: Vec<DistributedLoanPayment>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanBalance {
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
    pub paid_principal: Money,
    pub paid_interest: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanResult {
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub participants: Vec<DistributedLoanBalance>,
}

/// Replay an interest-first loan with no opening accrued interest or fees.
/// Interest is booked on bank payment dates; the final accrual is an estimate.
/// Participant funding and reimbursement are separate from bank allocations.
pub fn calculate_distributed_loan(
    terms: &DistributedLoanTerms,
) -> Result<DistributedLoanResult, CalculationError> {
    let currency = terms.principal.currency;
    let principal = terms.principal.checked(currency, "основной долг банка")?;
    check_horizon(terms.balance_on, terms.as_of)?;
    if terms.payments.len() > MAX_LOAN_PAYMENTS || terms.rate_changes.len() > MAX_LOAN_PAYMENTS {
        return Err(CalculationError::TooManyEvents);
    }
    let rates = LoanRateHistory::new(
        terms.annual_percent,
        terms.rate_changes.clone(),
        terms.balance_on,
    )?;
    let mut balances = initialize(terms)?;
    let mut preceding = terms.balance_on;
    let mut expected_principal = principal;
    let mut expected_interest = Decimal::ZERO;

    for payment in &terms.payments {
        if !(preceding..=terms.as_of).contains(&payment.date) {
            return Err(CalculationError::InvalidDate("даты банковских платежей"));
        }
        let factor = rates
            .period(terms.day_count, preceding, payment.date)
            .factor;
        expected_interest += factor.interest(expected_principal);
        accrue(&mut balances, factor)?;
        let bank_principal = payment
            .bank_principal
            .checked(currency, "погашение тела банка")?;
        let bank_interest = payment
            .bank_interest
            .checked(currency, "погашение процентов банка")?;
        let total = bank_principal + bank_interest;
        check_amount(total, "банковский платёж")?;
        if total.is_zero()
            || bank_principal > expected_principal
            || bank_interest > expected_interest
            || (!bank_principal.is_zero() && bank_interest != expected_interest)
        {
            return Err(CalculationError::InvalidTerms(
                "распределение банковского платежа",
            ));
        }
        apply_payment(&mut balances, payment)?;
        expected_principal -= bank_principal;
        expected_interest -= bank_interest;
        verify_totals(&balances, expected_principal, expected_interest)?;
        preceding = payment.date;
    }

    let factor = rates.period(terms.day_count, preceding, terms.as_of).factor;
    expected_interest += factor.interest(expected_principal);
    accrue(&mut balances, factor)?;
    verify_totals(&balances, expected_principal, expected_interest)?;
    check_amount(
        expected_principal + expected_interest,
        "сумма полного погашения",
    )?;

    Ok(DistributedLoanResult {
        bank_principal: Money::new(expected_principal, currency),
        bank_interest: Money::new(expected_interest, currency),
        participants: balances,
    })
}

fn initialize(
    terms: &DistributedLoanTerms,
) -> Result<Vec<DistributedLoanBalance>, CalculationError> {
    if terms.shares.is_empty() || terms.shares.len() > MAX_PARTICIPANTS {
        return Err(CalculationError::InvalidTerms("число участников кредита"));
    }
    let currency = terms.principal.currency;
    let zero = Money::new(Decimal::ZERO, currency);
    let mut balances = Vec::with_capacity(terms.shares.len());
    let mut total = Decimal::ZERO;
    for share in &terms.shares {
        if share.participant_id.is_empty()
            || share.participant_id.len() > 128
            || share.participant_id.trim() != share.participant_id
        {
            return Err(CalculationError::InvalidTerms("идентификатор участника"));
        }
        let amount = share.principal.checked(currency, "доля основного долга")?;
        if amount.is_zero() {
            return Err(CalculationError::InvalidAmount("доля основного долга"));
        }
        total += amount;
        balances.push(DistributedLoanBalance {
            participant_id: share.participant_id.clone(),
            principal: share.principal,
            interest: zero,
            paid_principal: zero,
            paid_interest: zero,
        });
    }
    balances.sort_unstable_by(|a, b| a.participant_id.cmp(&b.participant_id));
    if total != terms.principal.amount
        || balances
            .windows(2)
            .any(|pair| pair[0].participant_id == pair[1].participant_id)
    {
        return Err(CalculationError::InvalidTerms("исходные доли кредита"));
    }
    Ok(balances)
}

/// Distribute the aggregate rounded interest by exact largest remainders.
/// Stable participant IDs resolve equal remainders, not input order.
fn accrue(
    balances: &mut [DistributedLoanBalance],
    factor: InterestFactor,
) -> Result<(), CalculationError> {
    let principal: Decimal = balances
        .iter()
        .map(|balance| balance.principal.amount)
        .sum();
    let mut total = factor.interest(principal);
    total.rescale(2);
    let mut parts: Vec<_> = balances
        .iter()
        .enumerate()
        .map(|(index, balance)| {
            let (whole, remainder) = factor.weighted(balance.principal.amount).minor_parts();
            (index, whole, remainder)
        })
        .collect();
    let floors: i128 = parts.iter().map(|part| part.1).sum();
    let remainder = usize::try_from(total.mantissa() - floors)
        .map_err(|_| CalculationError::InvalidTerms("округление процентов"))?;
    if remainder > parts.len() {
        return Err(CalculationError::InvalidTerms("округление процентов"));
    }
    parts.sort_unstable_by_key(|&(index, _, fraction)| (Reverse(fraction), index));
    for (rank, (index, whole, _)) in parts.into_iter().enumerate() {
        let cents = whole + if rank < remainder { 1 } else { 0 };
        balances[index].interest.amount += Decimal::from_i128_with_scale(cents, 2);
        check_amount(balances[index].interest.amount, "проценты участника")?;
    }
    Ok(())
}

fn apply_payment(
    balances: &mut [DistributedLoanBalance],
    payment: &DistributedLoanPayment,
) -> Result<(), CalculationError> {
    if payment.allocations.is_empty() || payment.allocations.len() > balances.len() {
        return Err(CalculationError::InvalidTerms(
            "распределение банковского платежа",
        ));
    }
    let currency = payment.bank_principal.currency;
    let mut seen = BTreeSet::new();
    let mut principal_total = Decimal::ZERO;
    let mut interest_total = Decimal::ZERO;
    for allocation in &payment.allocations {
        let index = balances
            .binary_search_by(|balance| balance.participant_id.cmp(&allocation.participant_id))
            .map_err(|_| CalculationError::InvalidTerms("неизвестный участник платежа"))?;
        if !seen.insert(index) {
            return Err(CalculationError::InvalidTerms("повтор участника платежа"));
        }
        let principal = allocation
            .principal
            .checked(currency, "погашение тела участника")?;
        let interest = allocation
            .interest
            .checked(currency, "погашение процентов участника")?;
        let balance = &mut balances[index];
        if principal > balance.principal.amount
            || interest > balance.interest.amount
            || (principal + interest).is_zero()
        {
            return Err(CalculationError::InvalidTerms(
                "погашение сверх долга участника",
            ));
        }
        balance.principal.amount -= principal;
        balance.interest.amount -= interest;
        balance.paid_principal.amount += principal;
        balance.paid_interest.amount += interest;
        check_amount(
            balance.paid_interest.amount,
            "уплаченные проценты участника",
        )?;
        principal_total += principal;
        interest_total += interest;
    }
    if principal_total != payment.bank_principal.amount
        || interest_total != payment.bank_interest.amount
    {
        return Err(CalculationError::InvalidTerms(
            "платёж банка не равен распределению",
        ));
    }
    Ok(())
}

fn verify_totals(
    balances: &[DistributedLoanBalance],
    expected_principal: Decimal,
    expected_interest: Decimal,
) -> Result<(), CalculationError> {
    let principal: Decimal = balances
        .iter()
        .map(|balance| balance.principal.amount)
        .sum();
    let interest: Decimal = balances.iter().map(|balance| balance.interest.amount).sum();
    if principal != expected_principal || interest != expected_interest {
        return Err(CalculationError::InvalidTerms(
            "остатки не совпадают с долгом банка",
        ));
    }
    Ok(())
}
