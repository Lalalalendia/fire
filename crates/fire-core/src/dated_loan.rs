use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::dated_loan_state::{ScheduleState, Snapshot};
use crate::loan_balance::{LoanPayoffPayment, MAX_LOAN_PAYMENTS, check_payment};
use crate::loan_calendar::PaymentDates;
use crate::loan_rates::LoanRateHistory;
use crate::money::check_horizon;
use crate::{
    CalculationError, InterestDayCount, LoanKind, LoanPayment, LoanPaymentCalendar, LoanRateChange,
    Money, PrepaymentMode,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DatedLoanTerms {
    pub principal: Money,
    pub annual_percent: Decimal,
    #[serde(default)]
    pub rate_changes: Vec<LoanRateChange>,
    #[serde(default)]
    pub prepayments: Vec<ScheduledLoanPrepayment>,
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
    /// Unpaid simple interest carried to the next settlement, not principal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_interest: Option<Money>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct ScheduledLoanPrepayment {
    pub date: NaiveDate,
    pub amount: Money,
    pub mode: PrepaymentMode,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DatedLoanPrepayment {
    pub mode: PrepaymentMode,
    pub accrual_start: NaiveDate,
    pub annual_percent_at_cutoff: Decimal,
    pub opening_principal: Money,
    #[serde(flatten)]
    pub allocation: LoanPayoffPayment,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DatedLoanSchedule {
    pub calculation_version: &'static str,
    pub payments: Vec<DatedLoanPayment>,
    #[serde(default)]
    pub prepayments: Vec<DatedLoanPrepayment>,
    pub total_interest: Money,
    pub as_of: NaiveDate,
    pub outstanding_principal: Money,
    pub accrued_interest: Money,
}

/// Projects the dated schedule and applies extra contributions after any
/// regular payment on the same day. Interest is booked at each settlement.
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
    let mut events = terms.prepayments;
    validate_prepayments(&mut events, terms.issued_on, &dates, terms.principal)?;
    let mut events = events.into_iter().peekable();
    let mut state = ScheduleState::new(
        terms.principal,
        terms.kind,
        terms.day_count,
        rates,
        terms.issued_on,
        &dates,
    );
    let mut snapshot = Snapshot::new(principal, terms.issued_on, as_of);
    let mut payments = Vec::new();
    let mut prepayments = Vec::new();
    for (index, date) in dates.iter().enumerate() {
        while let Some(event) = events.next_if(|event| event.date < date.accrual_through) {
            prepayments.push(state.prepay(event, index, &dates, &mut snapshot)?);
        }
        if index < state.maturity
            && let Some(payment) =
                state.regular_payment(&dates[index..state.maturity], &mut snapshot)?
        {
            payments.push(payment);
        }
    }
    for event in events {
        prepayments.push(state.prepay(event, dates.len(), &dates, &mut snapshot)?);
    }
    Ok(DatedLoanSchedule {
        calculation_version: if state.deferred_interest_model {
            "dated-loan-v5"
        } else {
            "dated-loan-v4"
        },
        payments,
        prepayments,
        total_interest: money(state.total_interest),
        as_of,
        outstanding_principal: money(snapshot.principal),
        accrued_interest: state.snapshot_interest(&snapshot),
    })
}

pub(crate) fn validate_prepayments(
    events: &mut [ScheduledLoanPrepayment],
    issued_on: NaiveDate,
    dates: &[PaymentDates],
    principal: Money,
) -> Result<(), CalculationError> {
    if events.len() > MAX_LOAN_PAYMENTS {
        return Err(CalculationError::TooManyEvents);
    }
    let last = dates.last().unwrap();
    let maturity = last.debit.max(last.accrual_through);
    // Keep the user's ordering for events on the same day.
    events.sort_by_key(|event| event.date);
    for event in events {
        if !(issued_on..=maturity).contains(&event.date) {
            return Err(CalculationError::InvalidDate("дата досрочного взноса"));
        }
        // An overlapping settlement needs a rule for applying its principal
        // while the regular payment's accrual and cash balances differ.
        if dates.iter().any(|date| {
            let first = date.debit.min(date.accrual_through);
            let last = date.debit.max(date.accrual_through);
            (first..last).contains(&event.date)
        }) {
            return Err(CalculationError::InvalidDate(
                "досрочный взнос между окончанием начисления и списанием планового платежа",
            ));
        }
        check_payment(event.amount, principal.currency)?;
    }
    Ok(())
}
