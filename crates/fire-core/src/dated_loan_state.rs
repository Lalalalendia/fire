use chrono::NaiveDate;
use rust_decimal::Decimal;

use crate::InterestDayCount;
use crate::dated_loan::{DatedLoanPayment, DatedLoanPrepayment, ScheduledLoanPrepayment};
use crate::day_count::InterestFactor;
use crate::loan::{LoanKind, LoanPayment, PrepaymentMode, annuity_with_first_interest};
use crate::loan_balance::{LoanBalance, LoanPayoffPayment};
use crate::loan_calendar::PaymentDates;
use crate::loan_rates::{LoanRateHistory, LoanRatePeriod};
use crate::money::{CalculationError, Currency, Money, check_amount, round_money};

pub(crate) struct RegularPlan {
    date: PaymentDates,
    accrual_start: NaiveDate,
    annual_percent: Decimal,
    pub accrued: Decimal,
    pub due: Decimal,
}

pub(crate) struct ScheduleState {
    currency: Currency,
    kind: LoanKind,
    day_count: InterestDayCount,
    rates: LoanRateHistory,
    balance: LoanBalance,
    through: NaiveDate,
    regular_due: Decimal,
    pub maturity: usize,
    pub total_interest: Decimal,
    pub deferred_interest_model: bool,
}

impl ScheduleState {
    pub fn new(
        principal: Money,
        kind: LoanKind,
        day_count: InterestDayCount,
        rates: LoanRateHistory,
        issued_on: NaiveDate,
        dates: &[PaymentDates],
    ) -> Self {
        let mut state = Self {
            currency: principal.currency,
            kind,
            day_count,
            rates,
            balance: LoanBalance {
                principal: principal.amount,
                interest: Decimal::ZERO,
            },
            through: issued_on,
            regular_due: Decimal::ZERO,
            maturity: dates.len(),
            total_interest: Decimal::ZERO,
            deferred_interest_model: false,
        };
        let initial = state.rates.period(day_count, issued_on, issued_on);
        state.recast(dates, issued_on, &initial);
        state
    }

    pub fn prepay(
        &mut self,
        event: ScheduledLoanPrepayment,
        index: usize,
        dates: &[PaymentDates],
        snapshot: &mut Snapshot,
    ) -> Result<DatedLoanPrepayment, CalculationError> {
        let opening_principal = self.money(self.balance.principal);
        let accrual_start = self.through;
        let period = self.rates.period(self.day_count, self.through, event.date);
        let remaining_dates = &dates[index.min(self.maturity)..self.maturity];
        // A term reduction keeps the payment calculated at the rate in force
        // immediately before this contribution.
        if period.changed && self.kind == LoanKind::Annuity && remaining_dates.len() > 1 {
            self.recast(remaining_dates, event.date, &period);
        }
        let accrued = period.factor.interest(self.balance.principal);
        self.balance.interest += accrued;
        let allocation = self.balance.apply(event.date, event.amount)?;
        self.book(event.date, accrued, &allocation, snapshot);

        if !allocation.paid_principal.amount.is_zero() && !remaining_dates.is_empty() {
            match event.mode {
                PrepaymentMode::ReducePayment => {
                    let current = self.rates.period(self.day_count, event.date, event.date);
                    self.recast(remaining_dates, event.date, &current);
                }
                PrepaymentMode::ReduceTerm => {
                    self.maturity = index
                        + self.shortened_term(remaining_dates, period.annual_percent_at_cutoff);
                }
            }
        }
        Ok(DatedLoanPrepayment {
            mode: event.mode,
            accrual_start,
            annual_percent_at_cutoff: period.annual_percent_at_cutoff,
            opening_principal,
            allocation,
        })
    }

    pub fn regular_payment(
        &mut self,
        dates: &[PaymentDates],
        snapshot: &mut Snapshot,
    ) -> Result<Option<DatedLoanPayment>, CalculationError> {
        let Some(plan) = self.prepare_regular(dates)? else {
            return Ok(None);
        };
        let due = plan.due;
        self.settle_regular(plan, due, snapshot).map(Some)
    }

    pub(crate) fn prepare_regular(
        &mut self,
        dates: &[PaymentDates],
    ) -> Result<Option<RegularPlan>, CalculationError> {
        if self.balance.principal.is_zero() && self.balance.interest.is_zero() {
            return Ok(None);
        }
        let date = dates[0];
        let accrual_start = self.through;
        let period = self
            .rates
            .period(self.day_count, accrual_start, date.accrual_through);
        if period.changed && self.kind == LoanKind::Annuity && dates.len() > 1 {
            self.recast(dates, date.accrual_through, &period);
        }
        let accrued = period.factor.interest(self.balance.principal);
        let interest = self.balance.interest + accrued;
        let outstanding = self.balance.principal + interest;
        let due = if dates.len() == 1 {
            outstanding
        } else {
            match self.kind {
                LoanKind::Annuity => self.regular_due.min(outstanding),
                LoanKind::EqualPrincipal => self.regular_due.min(self.balance.principal) + interest,
            }
        };
        check_amount(due, "платёж по кредиту")?;
        Ok(Some(RegularPlan {
            date,
            accrual_start,
            annual_percent: period.annual_percent_at_cutoff,
            accrued,
            due,
        }))
    }

    pub(crate) fn settle_regular(
        &mut self,
        plan: RegularPlan,
        paid: Decimal,
        snapshot: &mut Snapshot,
    ) -> Result<DatedLoanPayment, CalculationError> {
        if paid < Decimal::ZERO || paid > plan.due {
            return Err(CalculationError::InvalidAmount("плановый платёж"));
        }
        let opening_principal = self.money(self.balance.principal);
        self.balance.interest += plan.accrued;
        let allocation = self.balance.apply(plan.date.debit, self.money(paid))?;
        self.book(
            plan.date.accrual_through,
            plan.accrued,
            &allocation,
            snapshot,
        );
        let carry = allocation.remaining_interest;
        let remaining_interest = (!carry.amount.is_zero()).then_some(carry);
        self.deferred_interest_model |= remaining_interest.is_some();
        Ok(DatedLoanPayment {
            scheduled_on: plan.date.scheduled,
            accrual_start: plan.accrual_start,
            accrual_through: plan.date.accrual_through,
            annual_percent_at_cutoff: plan.annual_percent,
            opening_principal,
            remaining_interest,
            payment: LoanPayment {
                date: plan.date.debit,
                payment: allocation.amount,
                principal: allocation.paid_principal,
                interest: allocation.paid_interest,
                remaining: allocation.remaining_principal,
            },
        })
    }

    pub(crate) fn balance(&self) -> (Decimal, Decimal) {
        (self.balance.principal, self.balance.interest)
    }

    pub fn snapshot_interest(&self, snapshot: &Snapshot) -> Money {
        let pending = self
            .rates
            .period(self.day_count, snapshot.through, snapshot.as_of)
            .factor
            .interest(snapshot.accrual_principal);
        self.money((snapshot.booked_interest + pending - snapshot.paid_interest).max(Decimal::ZERO))
    }

    fn book(
        &mut self,
        through: NaiveDate,
        accrued: Decimal,
        payment: &LoanPayoffPayment,
        snapshot: &mut Snapshot,
    ) {
        self.through = through;
        self.total_interest += accrued;
        if payment.date <= snapshot.as_of {
            snapshot.principal -= payment.paid_principal.amount;
            snapshot.paid_interest += payment.paid_interest.amount;
        }
        if through <= snapshot.as_of {
            snapshot.through = through;
            snapshot.accrual_principal = payment.remaining_principal.amount;
            snapshot.booked_interest += accrued;
        }
    }

    fn recast(&mut self, dates: &[PaymentDates], from: NaiveDate, period: &LoanRatePeriod) {
        self.regular_due = match self.kind {
            LoanKind::Annuity => {
                let rate = period.annual_percent_at_cutoff;
                let first =
                    period
                        .factor
                        .add(self.day_count.factor(rate, from, dates[0].accrual_through));
                let factors: Vec<_> = std::iter::once(first)
                    .chain(dates.windows(2).map(|pair| {
                        self.day_count.factor(
                            rate,
                            pair[0].accrual_through,
                            pair[1].accrual_through,
                        )
                    }))
                    .collect();
                let later = dates.windows(2).map(|pair| {
                    self.day_count.period_rate(
                        rate,
                        pair[0].accrual_through,
                        pair[1].accrual_through,
                    )
                });
                let discounted = annuity_with_first_interest(
                    self.balance.principal,
                    self.balance.interest,
                    std::iter::once(first.period_rate()).chain(later),
                );
                let (due, deferred) = scheduled_annuity(&self.balance, &factors, discounted);
                self.deferred_interest_model |= deferred;
                due
            }
            LoanKind::EqualPrincipal => {
                round_money(self.balance.principal / Decimal::from(dates.len()))
            }
        };
    }

    fn shortened_term(&self, dates: &[PaymentDates], rate: Decimal) -> usize {
        // Use the active rate when setting maturity. Future rate changes
        // reprice payments over the remaining dates.
        let mut from = self.through;
        let mut remaining = self.balance.principal;
        let mut interest = self.balance.interest;
        for (index, date) in dates.iter().enumerate() {
            interest += self
                .day_count
                .interest(remaining, rate, from, date.accrual_through);
            let principal_due = match self.kind {
                LoanKind::Annuity => (self.regular_due - interest).max(Decimal::ZERO),
                LoanKind::EqualPrincipal => self.regular_due,
            };
            if principal_due >= remaining {
                return index + 1;
            }
            remaining -= principal_due;
            interest = (interest - self.regular_due).max(Decimal::ZERO);
            from = date.accrual_through;
        }
        dates.len()
    }

    fn money(&self, amount: Decimal) -> Money {
        Money::new(amount, self.currency)
    }
}

// Keep the existing discounted payment when it covers interest at every
// non-final settlement. Otherwise solve the actual interest-first cash flow
// in minor units. Unpaid interest is carried separately, never capitalized.
fn scheduled_annuity(
    balance: &LoanBalance,
    factors: &[InterestFactor],
    discounted: Decimal,
) -> (Decimal, bool) {
    let (_, shortfall) = projected_balance(balance, factors, discounted);
    if !shortfall {
        return (discounted, false);
    }

    // Paying everything at the first installment is a valid upper bound.
    // The remaining balance is monotonic in the regular payment; interest
    // rounding and the allocation waterfall are identical to actual bookings.
    let mut upper = balance.principal + balance.interest + factors[0].interest(balance.principal);
    upper.rescale(2);
    let mut high = upper.mantissa();
    let mut low = 0_i128;
    while low < high {
        let middle = low + (high - low) / 2;
        let payment = Decimal::from_i128_with_scale(middle, 2);
        if projected_balance(balance, factors, payment).0.is_zero() {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    (Decimal::from_i128_with_scale(low, 2), true)
}

fn projected_balance(
    balance: &LoanBalance,
    factors: &[InterestFactor],
    payment: Decimal,
) -> (Decimal, bool) {
    let mut principal = balance.principal;
    let mut interest = balance.interest;
    let mut shortfall = false;
    for (index, factor) in factors.iter().enumerate() {
        interest += factor.interest(principal);
        let paid_interest = payment.min(interest);
        interest -= paid_interest;
        principal -= (payment - paid_interest).min(principal);
        shortfall |= !interest.is_zero() && index + 1 < factors.len();
        if principal.is_zero() && interest.is_zero() {
            break;
        }
    }
    (principal + interest, shortfall)
}

pub(crate) struct Snapshot {
    pub principal: Decimal,
    as_of: NaiveDate,
    through: NaiveDate,
    accrual_principal: Decimal,
    booked_interest: Decimal,
    paid_interest: Decimal,
}

impl Snapshot {
    pub fn new(principal: Decimal, issued_on: NaiveDate, as_of: NaiveDate) -> Self {
        Self {
            principal,
            as_of,
            through: issued_on,
            accrual_principal: principal,
            booked_interest: Decimal::ZERO,
            paid_interest: Decimal::ZERO,
        }
    }
}
