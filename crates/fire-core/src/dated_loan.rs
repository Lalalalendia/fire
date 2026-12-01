use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::loan::annuity;
use crate::loan_rates::LoanRateHistory;
use crate::money::{check_amount, check_horizon, round_money};
use crate::{
    CalculationError, InterestDayCount, LoanKind, LoanPayment, LoanPaymentCalendar, LoanRateChange,
    Money,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DatedLoanTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    #[serde(default)]
    pub rate_changes: Vec<LoanRateChange>,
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
    pub annual_percent_at_cutoff: Decimal,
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

/// Projects a schedule with interest on the selected accrual dates. A change
/// in APR reprices the annuity from its first affected installment using the
/// actual mixed-rate period and the latest APR for the remaining projections.
pub fn dated_loan_schedule(terms: DatedLoanTerms) -> Result<DatedLoanSchedule, CalculationError> {
    let currency = terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let principal = terms.principal.checked(currency, "сумма кредита")?;
    let rates = LoanRateHistory::new(terms.annual_percent, terms.rate_changes, terms.issued_on)?;
    let as_of = terms.as_of.unwrap_or(terms.issued_on);
    check_horizon(terms.issued_on, as_of)?;

    let dates = terms.calendar.dates(
        terms.issued_on,
        terms.first_payment,
        terms.payment_day,
        terms.months,
    )?;
    let periods: Vec<_> = std::iter::once(terms.issued_on)
        .chain(dates.iter().map(|date| date.accrual_through))
        .zip(dates.iter().copied())
        .collect();
    let mut scheduled = match terms.kind {
        LoanKind::Annuity => annuity(
            principal,
            periods.iter().map(|&(from, dates)| {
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
    for (index, &(from, dates_for_row)) in periods.iter().enumerate() {
        if remaining.is_zero() {
            break;
        }
        let period = rates.period(terms.day_count, from, dates_for_row.accrual_through);
        if terms.kind == LoanKind::Annuity && period.changed && index + 1 < periods.len() {
            let projected = periods[index + 1..].iter().map(|&(from, dates)| {
                terms.day_count.period_rate(
                    period.annual_percent_at_cutoff,
                    from,
                    dates.accrual_through,
                )
            });
            scheduled = annuity(
                remaining,
                std::iter::once(period.factor.period_rate()).chain(projected),
            );
        }
        let interest = period.factor.interest(remaining);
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
            annual_percent_at_cutoff: period.annual_percent_at_cutoff,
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
    let since_last_accrual = rates
        .period(terms.day_count, last_accrual_date, as_of)
        .factor
        .interest(accrual_balance);
    Ok(DatedLoanSchedule {
        calculation_version: "dated-loan-v3",
        payments,
        total_interest: money(total_interest),
        as_of,
        outstanding_principal: money(outstanding),
        accrued_interest: money(
            (booked_interest + since_last_accrual - paid_interest).max(Decimal::ZERO),
        ),
    })
}
