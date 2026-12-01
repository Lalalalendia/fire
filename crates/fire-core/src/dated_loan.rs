use chrono::{Datelike, Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::loan::annuity;
use crate::money::{check_amount, check_horizon, check_rate, round_money};
use crate::{CalculationError, InterestDayCount, LoanKind, LoanPayment, Money};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct DatedLoanTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    pub issued_on: NaiveDate,
    pub first_payment: NaiveDate,
    /// Monthly anchor after the first payment. Defaults to its day of month.
    pub payment_day: Option<u32>,
    pub months: u32,
    #[serde(default)]
    pub kind: LoanKind,
    pub day_count: InterestDayCount,
    pub as_of: Option<NaiveDate>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DatedLoanPayment {
    #[serde(flatten)]
    pub payment: LoanPayment,
    pub accrual_start: NaiveDate,
    pub opening_principal: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DatedLoanSchedule {
    pub calculation_version: &'static str,
    pub payments: Vec<DatedLoanPayment>,
    pub total_interest: Money,
    pub as_of: NaiveDate,
    pub outstanding_principal: Money,
    pub accrued_interest: Money,
}

/// Projects a fixed-rate schedule with interest on the actual payment dates.
/// The equal payment is determined by discounting each scheduled period.
/// Period interest is posted to cents and the final installment clears the debt.
pub fn dated_loan_schedule(terms: DatedLoanTerms) -> Result<DatedLoanSchedule, CalculationError> {
    let currency = terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let principal = terms.principal.checked(currency, "сумма кредита")?;
    check_rate(terms.annual_percent, 200, "ставка кредита")?;
    let as_of = terms.as_of.unwrap_or(terms.issued_on);
    check_horizon(terms.issued_on, as_of)?;

    let dates = payment_dates(terms)?;
    let periods = std::iter::once(terms.issued_on)
        .chain(dates.iter().copied())
        .zip(dates.iter().copied());
    let scheduled = match terms.kind {
        LoanKind::Annuity => annuity(
            principal,
            periods.clone().map(|(from, through)| {
                terms
                    .day_count
                    .period_rate(terms.annual_percent, from, through)
            }),
        ),
        LoanKind::EqualPrincipal => round_money(principal / Decimal::from(terms.months)),
    };

    let mut remaining = principal;
    let mut total_interest = Decimal::ZERO;
    let mut outstanding = principal;
    let mut last_paid = terms.issued_on;
    let mut payments = Vec::new();
    for (index, (from, date)) in periods.enumerate() {
        if remaining.is_zero() {
            break;
        }
        let interest = terms
            .day_count
            .interest(remaining, terms.annual_percent, from, date);
        let principal_due = if index + 1 == dates.len() {
            remaining
        } else {
            match terms.kind {
                LoanKind::Annuity if scheduled < interest => {
                    return Err(CalculationError::InvalidTerms(
                        "аннуитетный платёж меньше процентов за период",
                    ));
                }
                LoanKind::Annuity => (scheduled - interest).min(remaining),
                LoanKind::EqualPrincipal => scheduled.min(remaining),
            }
        };
        let opening_principal = money(remaining);
        remaining -= principal_due;
        total_interest += interest;
        let payment = principal_due + interest;
        check_amount(payment, "платёж по кредиту")?;
        payments.push(DatedLoanPayment {
            accrual_start: from,
            opening_principal,
            payment: LoanPayment {
                date,
                payment: money(payment),
                principal: money(principal_due),
                interest: money(interest),
                remaining: money(remaining),
            },
        });
        if date <= as_of {
            last_paid = date;
            outstanding = remaining;
        }
    }
    Ok(DatedLoanSchedule {
        calculation_version: "dated-loan-v1",
        payments,
        total_interest: money(total_interest),
        as_of,
        outstanding_principal: money(outstanding),
        accrued_interest: money(terms.day_count.interest(
            outstanding,
            terms.annual_percent,
            last_paid,
            as_of,
        )),
    })
}

fn payment_dates(terms: DatedLoanTerms) -> Result<Vec<NaiveDate>, CalculationError> {
    if !(1..=600).contains(&terms.months) {
        return Err(CalculationError::InvalidTerms("число платежей по кредиту"));
    }
    if terms.first_payment <= terms.issued_on {
        return Err(CalculationError::InvalidDate("первый платёж по кредиту"));
    }
    let day = terms.payment_day.unwrap_or(terms.first_payment.day());
    if !(1..=31).contains(&day) {
        return Err(CalculationError::InvalidTerms("число месяца для платежа"));
    }
    let date_error = CalculationError::InvalidDate("даты платежей по кредиту");
    let first_month = terms.first_payment.with_day(1).ok_or(date_error)?;
    let mut dates = vec![terms.first_payment];
    for offset in 1..terms.months {
        let month = first_month
            .checked_add_months(Months::new(offset))
            .ok_or(CalculationError::InvalidDate("даты платежей по кредиту"))?;
        let date = month
            .with_day(day)
            .or_else(|| {
                month
                    .checked_add_months(Months::new(1))
                    .and_then(|next| next.pred_opt())
            })
            .ok_or(CalculationError::InvalidDate("даты платежей по кредиту"))?;
        dates.push(date);
    }
    check_horizon(terms.issued_on, *dates.last().unwrap())?;
    Ok(dates)
}
