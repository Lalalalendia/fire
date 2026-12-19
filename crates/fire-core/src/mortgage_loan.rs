//! Adapter to the existing dated loan state; no separate interest calculation.
use chrono::NaiveDate;
use rust_decimal::Decimal;

use crate::dated_loan::validate_prepayments;
use crate::dated_loan_state::{RegularPlan, ScheduleState, Snapshot};
use crate::loan_calendar::PaymentDates;
use crate::loan_rates::LoanRateHistory;
use crate::money::check_horizon;
use crate::{CalculationError, DatedLoanTerms, Money, PrepaymentMode, ScheduledLoanPrepayment};

pub(crate) struct DatedMortgage<'a> {
    state: ScheduleState,
    snapshot: Snapshot,
    dates: &'a [PaymentDates],
    offset: usize,
    plan: Option<RegularPlan>,
    currency: crate::Currency,
}

impl<'a> DatedMortgage<'a> {
    pub fn new(
        terms: &DatedLoanTerms,
        dates: &'a [PaymentDates],
    ) -> Result<Self, CalculationError> {
        let rates = LoanRateHistory::new(
            terms.annual_percent,
            terms.rate_changes.clone(),
            terms.issued_on,
        )?;
        let mut state = ScheduleState::new(
            terms.principal,
            terms.kind,
            terms.day_count,
            rates,
            terms.issued_on,
            dates,
        );
        let as_of = terms.as_of.unwrap_or(terms.issued_on);
        check_horizon(terms.issued_on, as_of)?;
        let offset = dates.partition_point(|date| date.debit <= as_of);
        let mut snapshot = Snapshot::new(terms.principal.amount, terms.issued_on, as_of);
        let mut events = terms.prepayments.clone();
        validate_prepayments(&mut events, terms.issued_on, dates, terms.principal)?;
        if events.iter().any(|event| event.date > as_of) {
            return Err(CalculationError::InvalidDate("будущий досрочный взнос"));
        }
        let mut events = events.into_iter().peekable();
        for (index, date) in dates.iter().take(offset).enumerate() {
            while let Some(event) = events.next_if(|event| event.date < date.accrual_through) {
                state.prepay(event, index, dates, &mut snapshot)?;
            }
            if index < state.maturity {
                state.regular_payment(&dates[index..state.maturity], &mut snapshot)?;
            }
        }
        for event in events {
            state.prepay(event, offset, dates, &mut snapshot)?;
        }
        Ok(Self {
            state,
            snapshot,
            dates,
            offset,
            plan: None,
            currency: terms.principal.currency,
        })
    }

    pub fn prepare(&mut self, index: usize) -> Result<(Decimal, Decimal), CalculationError> {
        let index = self.offset + index;
        self.plan = if index < self.state.maturity {
            self.state
                .prepare_regular(&self.dates[index..self.state.maturity])?
        } else {
            None
        };
        Ok(self
            .plan
            .as_ref()
            .map_or((Decimal::ZERO, Decimal::ZERO), |plan| {
                (plan.due, plan.accrued)
            }))
    }

    pub fn settle(&mut self, paid: Decimal) -> Result<(), CalculationError> {
        if let Some(plan) = self.plan.take() {
            self.state.settle_regular(plan, paid, &mut self.snapshot)?;
        } else if !paid.is_zero() {
            return Err(CalculationError::InvalidAmount("плановый платёж"));
        }
        Ok(())
    }

    pub fn prepay(
        &mut self,
        index: usize,
        date: NaiveDate,
        amount: Decimal,
    ) -> Result<(), CalculationError> {
        if !amount.is_zero() {
            self.state.prepay(
                ScheduledLoanPrepayment {
                    date,
                    amount: Money::new(amount, self.currency),
                    mode: PrepaymentMode::ReduceTerm,
                },
                self.offset + index + 1,
                self.dates,
                &mut self.snapshot,
            )?;
        }
        Ok(())
    }

    pub fn opening_interest(&self) -> Money {
        self.state.snapshot_interest(&self.snapshot)
    }

    pub fn balance(&self) -> (Decimal, Decimal) {
        self.state.balance()
    }
}
