use chrono::{Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_rate, round_money};
use crate::{CalculationError, Money};

const MONTHLY_RATE_DIVISOR: u32 = 1200;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LoanKind {
    #[default]
    Annuity,
    EqualPrincipal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrepaymentMode {
    ReduceTerm,
    ReducePayment,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct LoanTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    pub first_payment: NaiveDate,
    pub months: u32,
    #[serde(default)]
    pub kind: LoanKind,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Prepayment {
    pub amount: Money,
    pub mode: PrepaymentMode,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanPayment {
    pub date: NaiveDate,
    pub payment: Money,
    pub principal: Money,
    pub interest: Money,
    pub remaining: Money,
}

pub fn loan_schedule(
    terms: LoanTerms,
    prepayment: Option<Prepayment>,
) -> Result<Vec<LoanPayment>, CalculationError> {
    let currency = terms.principal.currency;
    let principal = terms.principal.checked(currency, "остаток кредита")?;
    check_rate(terms.annual_percent, 200, "ставка кредита")?;
    if !(1..=600).contains(&terms.months) {
        return Err(CalculationError::InvalidTerms("число платежей по кредиту"));
    }

    let prepaid = match prepayment {
        Some(prepayment) => prepayment.amount.checked(currency, "досрочное погашение")?,
        None => Decimal::ZERO,
    };
    if prepaid > principal {
        return Err(CalculationError::InvalidAmount("досрочное погашение"));
    }
    let mut remaining = principal - prepaid;
    if remaining.is_zero() {
        return Ok(Vec::new());
    }

    let monthly_rate_divisor = Decimal::from(MONTHLY_RATE_DIVISOR);
    let monthly_rate = terms.annual_percent / monthly_rate_divisor;
    let schedule_basis = match prepayment {
        Some(Prepayment {
            mode: PrepaymentMode::ReduceTerm,
            ..
        }) => principal,
        _ => remaining,
    };
    let scheduled = match terms.kind {
        LoanKind::Annuity => annuity(
            schedule_basis,
            std::iter::repeat_n(monthly_rate, terms.months as usize),
        ),
        LoanKind::EqualPrincipal => round_money(schedule_basis / Decimal::from(terms.months)),
    };
    let mut rows = Vec::new();
    for month in 0..terms.months {
        // Multiply before dividing so a recurring monthly rate cannot shift a half-cent.
        let interest = round_money(remaining * terms.annual_percent / monthly_rate_divisor);
        let principal_due = match terms.kind {
            LoanKind::Annuity => (scheduled - interest).max(Decimal::ZERO),
            LoanKind::EqualPrincipal => scheduled,
        };
        let principal_due = if month + 1 == terms.months {
            remaining
        } else {
            principal_due.min(remaining)
        };
        remaining -= principal_due;
        let date = terms
            .first_payment
            .checked_add_months(Months::new(month))
            .ok_or(CalculationError::InvalidDate("даты платежей по кредиту"))?;
        rows.push(LoanPayment {
            date,
            payment: Money::new(principal_due + interest, currency),
            principal: Money::new(principal_due, currency),
            interest: Money::new(interest, currency),
            remaining: Money::new(remaining, currency),
        });
        if remaining.is_zero() {
            break;
        }
    }
    Ok(rows)
}

pub(crate) fn accrued_interest(
    principal: Decimal,
    annual_percent: Decimal,
    period_start: NaiveDate,
    as_of: NaiveDate,
    next_payment: NaiveDate,
) -> Decimal {
    debug_assert!(period_start <= as_of && as_of < next_payment);
    let elapsed_days = Decimal::from((as_of - period_start).num_days());
    let period_days = Decimal::from((next_payment - period_start).num_days());
    round_money(
        principal * annual_percent * elapsed_days
            / (Decimal::from(MONTHLY_RATE_DIVISOR) * period_days),
    )
}

pub(crate) fn annuity(principal: Decimal, rates: impl IntoIterator<Item = Decimal>) -> Decimal {
    annuity_with_first_interest(principal, Decimal::ZERO, rates)
}

pub(crate) fn annuity_with_first_interest(
    principal: Decimal,
    first_interest: Decimal,
    rates: impl IntoIterator<Item = Decimal>,
) -> Decimal {
    let mut discount = Decimal::ONE;
    let mut present_value_factor = Decimal::ZERO;
    let mut present_value = principal;
    for (index, rate) in rates.into_iter().enumerate() {
        discount /= Decimal::ONE + rate;
        present_value_factor += discount;
        if index == 0 && !first_interest.is_zero() {
            present_value += first_interest * discount;
        }
    }
    round_money(present_value / present_value_factor)
}
