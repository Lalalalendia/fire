use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::loan_rates::LoanRateHistory;
use crate::money::{check_amount, check_horizon};
use crate::{CalculationError, InterestDayCount, LoanRateChange, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LoanPayoffTerms {
    pub principal: Money,
    #[serde(default)]
    pub outstanding_interest: Option<Money>,
    pub annual_percent: Decimal,
    #[serde(default)]
    pub rate_changes: Vec<LoanRateChange>,
    pub balance_on: NaiveDate,
    pub payoff_on: NaiveDate,
    pub day_count: InterestDayCount,
    #[serde(default)]
    pub payments: Vec<LoanDatedPayment>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct LoanDatedPayment {
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanPayoff {
    pub principal: Money,
    pub interest: Money,
    pub total: Money,
    pub accrued_days: i64,
    pub payments: Vec<LoanPayoffPayment>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanPayoffPayment {
    pub date: NaiveDate,
    pub amount: Money,
    pub paid_interest: Money,
    pub paid_principal: Money,
    pub remaining_principal: Money,
    pub remaining_interest: Money,
    pub excess: Money,
}

/// Loan with interest booked at each payment or final settlement.
/// Payments cover outstanding interest first, followed by principal.
pub fn calculate_loan_payoff(terms: &LoanPayoffTerms) -> Result<LoanPayoff, CalculationError> {
    let currency = terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let rates = LoanRateHistory::new(
        terms.annual_percent,
        terms.rate_changes.clone(),
        terms.balance_on,
    )?;
    check_horizon(terms.balance_on, terms.payoff_on)?;
    if terms.payments.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }

    let mut principal = terms.principal.checked(currency, "остаток кредита")?;
    let mut interest = terms
        .outstanding_interest
        .map_or(Ok(Decimal::ZERO), |value| {
            value.checked(currency, "неуплаченные проценты")
        })?;
    let mut preceding_date = terms.balance_on;
    let mut accrued_days = 0;
    let mut payments = Vec::with_capacity(terms.payments.len());

    for payment in &terms.payments {
        if !(preceding_date..=terms.payoff_on).contains(&payment.date) {
            return Err(CalculationError::InvalidDate("даты платежей по кредиту"));
        }
        let amount = payment.amount.checked(currency, "платёж по кредиту")?;
        if amount.is_zero() {
            return Err(CalculationError::InvalidAmount("платёж по кредиту"));
        }
        interest += rates
            .period(terms.day_count, preceding_date, payment.date)
            .factor
            .interest(principal);
        if !principal.is_zero() {
            accrued_days += (payment.date - preceding_date).num_days();
        }
        preceding_date = payment.date;

        let paid_interest = amount.min(interest);
        let paid_principal = (amount - paid_interest).min(principal);
        interest -= paid_interest;
        principal -= paid_principal;
        check_amount(interest, "начисленные проценты по кредиту")?;
        payments.push(LoanPayoffPayment {
            date: payment.date,
            amount: payment.amount,
            paid_interest: money(paid_interest),
            paid_principal: money(paid_principal),
            remaining_principal: money(principal),
            remaining_interest: money(interest),
            excess: money(amount - paid_interest - paid_principal),
        });
    }

    interest += rates
        .period(terms.day_count, preceding_date, terms.payoff_on)
        .factor
        .interest(principal);
    if !principal.is_zero() {
        accrued_days += (terms.payoff_on - preceding_date).num_days();
    }
    let total = principal + interest;
    check_amount(total, "сумма полного погашения")?;
    Ok(LoanPayoff {
        principal: money(principal),
        interest: money(interest),
        total: money(total),
        accrued_days,
        payments,
    })
}
