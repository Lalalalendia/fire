use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::loan::annuity;
use crate::money::{check_amount, check_horizon, check_rate, round_money};
use crate::{
    CalculationError, InterestDayCount, LoanKind, LoanPayment, LoanPaymentCalendar, Money,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DatedLoanTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    pub issued_on: NaiveDate,
    pub first_payment: NaiveDate,
    /// Explicit monthly day after the first scheduled payment.
    pub payment_day: Option<u32>,
    pub months: u32,
    #[serde(default)]
    pub kind: LoanKind,
    pub day_count: InterestDayCount,
    pub as_of: Option<NaiveDate>,
    #[serde(default)]
    pub calendar: LoanPaymentCalendar,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DatedLoanPayment {
    #[serde(flatten)]
    pub payment: LoanPayment,
    pub scheduled_on: NaiveDate,
    pub accrual_start: NaiveDate,
    pub accrual_through: NaiveDate,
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

/// Projects a fixed-rate schedule with interest on the selected accrual dates.
/// The equal payment is determined by discounting each scheduled period.
/// Period interest is posted to cents and the final installment clears the debt.
pub fn dated_loan_schedule(terms: DatedLoanTerms) -> Result<DatedLoanSchedule, CalculationError> {
    let currency = terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let principal = terms.principal.checked(currency, "сумма кредита")?;
    check_rate(terms.annual_percent, 200, "ставка кредита")?;
    let as_of = terms.as_of.unwrap_or(terms.issued_on);
    check_horizon(terms.issued_on, as_of)?;

    let dates = terms.calendar.dates(
        terms.issued_on,
        terms.first_payment,
        terms.payment_day,
        terms.months,
    )?;
    let periods = std::iter::once(terms.issued_on)
        .chain(dates.iter().map(|date| date.accrual_through))
        .zip(dates.iter().copied());
    let scheduled = match terms.kind {
        LoanKind::Annuity => annuity(
            principal,
            periods.clone().map(|(from, dates)| {
                terms
                    .day_count
                    .period_rate(terms.annual_percent, from, dates.accrual_through)
            }),
        ),
        LoanKind::EqualPrincipal => round_money(principal / Decimal::from(terms.months)),
    };

    let mut remaining = principal;
    let mut total_interest = Decimal::ZERO;
    let mut outstanding = principal;
    let mut paid_interest = Decimal::ZERO;
    let mut booked_interest = Decimal::ZERO;
    let mut accrual_balance = principal;
    let mut last_accrual_date = terms.issued_on;
    let mut payments = Vec::new();
    for (index, (from, dates_for_row)) in periods.enumerate() {
        if remaining.is_zero() {
            break;
        }
        let interest = terms.day_count.interest(
            remaining,
            terms.annual_percent,
            from,
            dates_for_row.accrual_through,
        );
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
            scheduled_on: dates_for_row.scheduled,
            accrual_start: from,
            accrual_through: dates_for_row.accrual_through,
            opening_principal,
            payment: LoanPayment {
                date: dates_for_row.debit,
                payment: money(payment),
                principal: money(principal_due),
                interest: money(interest),
                remaining: money(remaining),
            },
        });
        if dates_for_row.debit <= as_of {
            outstanding = remaining;
            paid_interest += interest;
        }
        if dates_for_row.accrual_through <= as_of {
            last_accrual_date = dates_for_row.accrual_through;
            accrual_balance = remaining;
            booked_interest += interest;
        }
    }
    let since_last_accrual = terms.day_count.interest(
        accrual_balance,
        terms.annual_percent,
        last_accrual_date,
        as_of,
    );
    Ok(DatedLoanSchedule {
        calculation_version: "dated-loan-v2",
        payments,
        total_interest: money(total_interest),
        as_of,
        outstanding_principal: money(outstanding),
        accrued_interest: money(
            (booked_interest + since_last_accrual - paid_interest).max(Decimal::ZERO),
        ),
    })
}
