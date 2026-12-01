use chrono::{Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon, check_rate};
use crate::{CalculationError, InterestDayCount, Money};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterestPayment {
    #[default]
    AtMaturity,
    MonthlyPayout,
    MonthlyCapitalization,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct DepositTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    pub start: NaiveDate,
    pub maturity: NaiveDate,
    #[serde(default)]
    pub payment: InterestPayment,
    #[serde(default)]
    pub day_count: InterestDayCount,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DepositValue {
    pub locked_value: Money,
    pub interest_earned: Money,
    pub payouts: Vec<(NaiveDate, Money)>,
}

pub fn value_deposit(
    terms: DepositTerms,
    as_of: NaiveDate,
) -> Result<DepositValue, CalculationError> {
    let currency = terms.principal.currency;
    let principal = terms.principal.checked(currency, "сумма вклада")?;
    check_rate(terms.annual_percent, 100, "ставка вклада")?;
    check_horizon(terms.start, terms.maturity)?;
    if terms.maturity <= terms.start || as_of < terms.start {
        return Err(CalculationError::InvalidDate("период вклада"));
    }

    let mut balance = principal;
    let mut interest_earned = Decimal::ZERO;
    let mut payouts = Vec::new();
    let mut from = terms.start;
    let through = as_of.min(terms.maturity);
    // The validated date horizon bounds this loop, including a final partial month.
    let mut month = 1;
    loop {
        let credit_date = match terms.payment {
            InterestPayment::AtMaturity => terms.maturity,
            _ => terms
                .start
                .checked_add_months(Months::new(month))
                .ok_or(CalculationError::InvalidDate("дата начисления процентов"))?
                .min(terms.maturity),
        };
        let end = through.min(credit_date);
        let interest = terms
            .day_count
            .interest(balance, terms.annual_percent, from, end);
        check_amount(interest_earned + interest, "накопленные проценты по вкладу")?;
        check_amount(balance + interest, "сумма вклада с процентами")?;

        if end < credit_date {
            return Ok(DepositValue {
                locked_value: Money::new(balance + interest, currency),
                interest_earned: Money::new(interest_earned + interest, currency),
                payouts,
            });
        }
        interest_earned += interest;
        if terms.payment == InterestPayment::MonthlyPayout {
            payouts.push((end, Money::new(interest, currency)));
        } else {
            balance += interest;
        }
        if end == terms.maturity {
            payouts.push((end, Money::new(balance, currency)));
            return Ok(DepositValue {
                locked_value: Money::new(Decimal::ZERO, currency),
                interest_earned: Money::new(interest_earned, currency),
                payouts,
            });
        }
        from = end;
        month += 1;
    }
}
