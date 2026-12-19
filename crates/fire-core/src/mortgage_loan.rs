//! Adapter to the existing dated loan state; no separate interest calculation.
use chrono::NaiveDate;
use rust_decimal::Decimal;

use crate::dated_loan_state::{RegularPlan, ScheduleState, Snapshot};
use crate::loan_calendar::PaymentDates;
use crate::loan_rates::LoanRateHistory;
use crate::{CalculationError, DatedLoanTerms, Money, PrepaymentMode, ScheduledLoanPrepayment};

pub(crate) struct DatedMortgage<'a> {
    state: ScheduleState,
    snapshot: Snapshot,
    dates: &'a [PaymentDates],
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
        let state = ScheduleState::new(
            terms.principal,
            terms.kind,
            terms.day_count,
            rates,
            terms.issued_on,
            dates,
        );
        Ok(Self {
            state,
            snapshot: Snapshot::new(terms.principal.amount, terms.issued_on, terms.issued_on),
            dates,
            plan: None,
            currency: terms.principal.currency,
        })
    }

    pub fn prepare(&mut self, index: usize) -> Result<(Decimal, Decimal), CalculationError> {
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
                index + 1,
                self.dates,
                &mut self.snapshot,
            )?;
        }
        Ok(())
    }

    pub fn balance(&self) -> (Decimal, Decimal) {
        self.state.balance()
    }
}
