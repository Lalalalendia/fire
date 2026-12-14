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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanAllocation {
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
}

/// Confirmed application by the bank, not a transfer from a participant.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanPayment {
    pub date: NaiveDate,
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub allocations: Vec<DistributedLoanAllocation>,
}

/// Confirmed bank replacement after the specified number of ordinary payments.
/// The payment boundary also resolves two operations on the same calendar day.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedLoanRefinancing {
    pub date: NaiveDate,
    pub after_payment_count: usize,
    pub quoted_payoff: Money,
    pub new_annual_percent: Decimal,
    pub new_day_count: InterestDayCount,
    pub owner_cash_fee: Money,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refinancings: Vec<DistributedLoanRefinancing>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanBalance {
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
    pub paid_principal: Money,
    pub paid_interest: Money,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refinanced_interest: Option<Money>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedLoanResult {
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub participants: Vec<DistributedLoanBalance>,
}

/// Replay each bank contract in order. A replacement capitalizes outstanding
/// bank interest without booking a cash payment or creating personal advances.
pub fn calculate_distributed_loan(
    terms: &DistributedLoanTerms,
) -> Result<DistributedLoanResult, CalculationError> {
    let currency = terms.principal.currency;
    let principal = terms.principal.checked(currency, "основной долг банка")?;
    check_horizon(terms.balance_on, terms.as_of)?;
    if terms.payments.len() > MAX_LOAN_PAYMENTS
        || terms.rate_changes.len() > MAX_LOAN_PAYMENTS
        || terms.refinancings.len() > 32
    {
        return Err(CalculationError::TooManyEvents);
    }
    LoanRateHistory::new(
        terms.annual_percent,
        terms.rate_changes.clone(),
        terms.balance_on,
    )?;
    let mut state = Replay {
        balances: initialize(terms)?,
        preceding: terms.balance_on,
        principal,
        interest: Decimal::ZERO,
    };
    let mut start = terms.balance_on;
    let mut rate = terms.annual_percent;
    let mut basis = terms.day_count;
    let mut index = 0;
    for event in &terms.refinancings {
        if event.date <= start || event.date > terms.as_of {
            return Err(CalculationError::InvalidDate("дата рефинансирования"));
        }
        let payments = terms
            .payments
            .get(index..event.after_payment_count)
            .ok_or(CalculationError::InvalidTerms("граница банковских договоров"))?;
        let rates = segment_rates(terms, start, event.date, rate)?;
        state.segment(payments, &rates, basis, event.date)?;
        state.refinance(event)?;
        start = event.date;
        rate = event.new_annual_percent;
        basis = event.new_day_count;
        index = event.after_payment_count;
    }
    let rates = segment_rates(terms, start, terms.as_of, rate)?;
    state.segment(&terms.payments[index..], &rates, basis, terms.as_of)?;
    verify_totals(&state.balances, state.principal, state.interest)?;
    check_amount(state.principal + state.interest, "сумма полного погашения")?;
    Ok(DistributedLoanResult {
        bank_principal: Money::new(state.principal, currency),
        bank_interest: Money::new(state.interest, currency),
        participants: state.balances,
    })
}

fn segment_rates(
    terms: &DistributedLoanTerms,
    start: NaiveDate,
    end: NaiveDate,
    rate: Decimal,
) -> Result<LoanRateHistory, CalculationError> {
    let changes = terms
        .rate_changes
        .iter()
        .copied()
        .filter(|change| start < change.effective_on && change.effective_on <= end)
        .collect();
    LoanRateHistory::new(rate, changes, start)
}

struct Replay {
    balances: Vec<DistributedLoanBalance>,
    preceding: NaiveDate,
    principal: Decimal,
    interest: Decimal,
}

impl Replay {
    fn accrue_to(
        &mut self,
        date: NaiveDate,
        rates: &LoanRateHistory,
        basis: InterestDayCount,
    ) -> Result<(), CalculationError> {
        let factor = rates.period(basis, self.preceding, date).factor;
        self.interest += factor.interest(self.principal);
        accrue(&mut self.balances, factor)?;
        self.preceding = date;
        Ok(())
    }

    fn segment(
        &mut self,
        payments: &[DistributedLoanPayment],
        rates: &LoanRateHistory,
        basis: InterestDayCount,
        end: NaiveDate,
    ) -> Result<(), CalculationError> {
        for payment in payments {
            if !(self.preceding..=end).contains(&payment.date) {
                return Err(CalculationError::InvalidDate("даты банковских платежей"));
            }
            self.accrue_to(payment.date, rates, basis)?;
            self.pay(payment)?;
        }
        self.accrue_to(end, rates, basis)
    }

    fn pay(&mut self, payment: &DistributedLoanPayment) -> Result<(), CalculationError> {
        let currency = self.balances[0].principal.currency;
        let principal = payment
            .bank_principal
            .checked(currency, "погашение тела банка")?;
        let interest = payment
            .bank_interest
            .checked(currency, "погашение процентов банка")?;
        let total = principal + interest;
        check_amount(total, "банковский платёж")?;
        if total.is_zero()
            || principal > self.principal
            || interest > self.interest
            || (!principal.is_zero() && interest != self.interest)
        {
            return Err(CalculationError::InvalidTerms(
                "распределение банковского платежа",
            ));
        }
        apply_payment(&mut self.balances, payment)?;
        self.principal -= principal;
        self.interest -= interest;
        verify_totals(&self.balances, self.principal, self.interest)
    }

    fn refinance(&mut self, event: &DistributedLoanRefinancing) -> Result<(), CalculationError> {
        let currency = self.balances[0].principal.currency;
        let payoff = event
            .quoted_payoff
            .checked(currency, "сумма рефинансирования")?;
        event
            .owner_cash_fee
            .checked(currency, "комиссия заёмщика")?;
        if payoff.is_zero() || payoff != self.principal + self.interest {
            return Err(CalculationError::InvalidTerms("сумма рефинансирования"));
        }
        verify_totals(&self.balances, self.principal, self.interest)?;
        for balance in &mut self.balances {
            let interest = balance.interest.amount;
            balance.principal.amount += interest;
            if !interest.is_zero() {
                let total = balance
                    .refinanced_interest
                    .map_or(Decimal::ZERO, |value| value.amount)
                    + interest;
                check_amount(total, "рефинансированные проценты")?;
                balance.refinanced_interest = Some(Money::new(total, currency));
            }
            balance.interest.amount = Decimal::ZERO;
        }
        self.principal = payoff;
        self.interest = Decimal::ZERO;
        verify_totals(&self.balances, self.principal, self.interest)
    }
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
            refinanced_interest: None,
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
