use std::collections::BTreeSet;

use chrono::{Datelike, Months, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};

use crate::CalculationError;
use crate::money::check_horizon;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BusinessDayConvention {
    #[default]
    Unadjusted,
    Following,
    ModifiedFollowing,
    Preceding,
    ModifiedPreceding,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccrualCutoff {
    #[default]
    DebitDate,
    ScheduledDate,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MonthlyAnchor {
    #[default]
    FirstPayment,
    IssueDate,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct PaymentDayChange {
    pub effective_on: NaiveDate,
    pub day: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LoanPaymentCalendar {
    pub monthly_anchor: MonthlyAnchor,
    pub convention: BusinessDayConvention,
    pub accrual_cutoff: AccrualCutoff,
    pub holidays: BTreeSet<NaiveDate>,
    pub extra_working_days: BTreeSet<NaiveDate>,
    pub day_changes: Vec<PaymentDayChange>,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct PaymentDates {
    pub scheduled: NaiveDate,
    pub debit: NaiveDate,
    pub accrual_through: NaiveDate,
}

impl LoanPaymentCalendar {
    pub(crate) fn dates(
        &self,
        issued_on: NaiveDate,
        first_payment: NaiveDate,
        payment_day: Option<u32>,
        months: u32,
    ) -> Result<Vec<PaymentDates>, CalculationError> {
        if !(1..=600).contains(&months) {
            return Err(CalculationError::InvalidTerms("число платежей по кредиту"));
        }
        if first_payment <= issued_on {
            return Err(CalculationError::InvalidDate("первый платёж по кредиту"));
        }
        if !self.holidays.is_disjoint(&self.extra_working_days) {
            return Err(CalculationError::InvalidTerms("календарь рабочих дней"));
        }
        let mut day = payment_day.unwrap_or(match self.monthly_anchor {
            MonthlyAnchor::FirstPayment => first_payment.day(),
            MonthlyAnchor::IssueDate => issued_on.day(),
        });
        check_day(day)?;
        let mut changes = self.day_changes.clone();
        changes.sort_unstable_by_key(|change| change.effective_on);
        for change in &changes {
            check_day(change.day)?;
            check_horizon(issued_on, change.effective_on)?;
        }
        if changes
            .windows(2)
            .any(|pair| pair[0].effective_on == pair[1].effective_on)
        {
            return Err(CalculationError::InvalidTerms(
                "даты изменения числа платежа",
            ));
        }
        let mut changes = changes.into_iter().peekable();
        let first_month = first_payment.with_day(1).ok_or_else(date_error)?;
        let mut previous_debit = issued_on;
        let mut dates = Vec::with_capacity(months as usize);
        for offset in 0..months {
            let scheduled = if offset == 0 {
                first_payment
            } else {
                let month = first_month
                    .checked_add_months(Months::new(offset))
                    .ok_or_else(date_error)?;
                let mut due = date_in_month(month, day).ok_or_else(date_error)?;
                while let Some(change) = changes.next_if(|change| change.effective_on <= due) {
                    day = change.day;
                    let moved = date_in_month(month, day).ok_or_else(date_error)?;
                    if moved >= change.effective_on {
                        due = moved;
                    }
                }
                due
            };
            let debit = self.adjust(scheduled).ok_or_else(date_error)?;
            if debit <= previous_debit {
                return Err(CalculationError::InvalidDate(
                    "даты списаний по кредиту должны возрастать",
                ));
            }
            check_horizon(issued_on, scheduled.max(debit))?;
            previous_debit = debit;
            let accrual_through = match self.accrual_cutoff {
                AccrualCutoff::DebitDate => debit,
                AccrualCutoff::ScheduledDate => scheduled,
            };
            dates.push(PaymentDates {
                scheduled,
                debit,
                accrual_through,
            });
        }
        Ok(dates)
    }

    fn adjust(&self, date: NaiveDate) -> Option<NaiveDate> {
        let forward = match self.convention {
            BusinessDayConvention::Unadjusted => return Some(date),
            BusinessDayConvention::Following | BusinessDayConvention::ModifiedFollowing => true,
            BusinessDayConvention::Preceding | BusinessDayConvention::ModifiedPreceding => false,
        };
        let adjusted = self.business_day(date, forward)?;
        if matches!(
            self.convention,
            BusinessDayConvention::ModifiedFollowing | BusinessDayConvention::ModifiedPreceding
        ) && (adjusted.year(), adjusted.month()) != (date.year(), date.month())
        {
            return self.business_day(date, !forward);
        }
        Some(adjusted)
    }

    fn business_day(&self, mut date: NaiveDate, forward: bool) -> Option<NaiveDate> {
        loop {
            if self.extra_working_days.contains(&date)
                || (!matches!(date.weekday(), Weekday::Sat | Weekday::Sun)
                    && !self.holidays.contains(&date))
            {
                return Some(date);
            }
            date = if forward {
                date.succ_opt()?
            } else {
                date.pred_opt()?
            };
        }
    }
}

fn date_in_month(month: NaiveDate, day: u32) -> Option<NaiveDate> {
    month.with_day(day).or_else(|| {
        month
            .checked_add_months(Months::new(1))
            .and_then(|next| next.pred_opt())
    })
}

fn check_day(day: u32) -> Result<(), CalculationError> {
    if (1..=31).contains(&day) {
        Ok(())
    } else {
        Err(CalculationError::InvalidTerms("число месяца для платежа"))
    }
}

fn date_error() -> CalculationError {
    CalculationError::InvalidDate("даты платежей по кредиту")
}
