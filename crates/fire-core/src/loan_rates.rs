use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::day_count::InterestFactor;
use crate::money::{check_horizon, check_rate};
use crate::{CalculationError, InterestDayCount};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanRateChange {
    /// The new APR applies from this date, including the date itself.
    pub effective_on: NaiveDate,
    pub annual_percent: Decimal,
}

pub(crate) struct LoanRateHistory {
    initial: Decimal,
    changes: Vec<LoanRateChange>,
}

pub(crate) struct LoanRatePeriod {
    pub factor: InterestFactor,
    pub annual_percent_at_cutoff: Decimal,
    pub changed: bool,
}

impl LoanRateHistory {
    pub(crate) fn new(
        initial: Decimal,
        mut changes: Vec<LoanRateChange>,
        start: NaiveDate,
    ) -> Result<Self, CalculationError> {
        check_rate(initial, 200, "исходная ставка кредита")?;
        changes.sort_unstable_by_key(|change| change.effective_on);
        let mut previous = start;
        for change in &changes {
            if change.effective_on <= previous {
                return Err(CalculationError::InvalidDate(
                    "даты изменения ставки кредита",
                ));
            }
            check_horizon(start, change.effective_on)?;
            check_rate(change.annual_percent, 200, "новая ставка кредита")?;
            previous = change.effective_on;
        }
        Ok(Self { initial, changes })
    }

    pub(crate) fn period(
        &self,
        day_count: InterestDayCount,
        from: NaiveDate,
        through: NaiveDate,
    ) -> LoanRatePeriod {
        let start = self
            .changes
            .partition_point(|change| change.effective_on <= from);
        let mut rate = self.changes[..start]
            .last()
            .map_or(self.initial, |change| change.annual_percent);
        let mut segment_start = from;
        let mut factor = day_count.factor(rate, from, from);
        let mut changed = false;
        for change in self.changes[start..]
            .iter()
            .take_while(|change| change.effective_on <= through)
        {
            if change.annual_percent == rate {
                continue;
            }
            // The interval is (start, end], so the old rate ends the day before.
            let old_rate_end = change.effective_on.pred_opt().unwrap();
            factor = factor.add(day_count.factor(rate, segment_start, old_rate_end));
            segment_start = old_rate_end;
            rate = change.annual_percent;
            changed = true;
        }
        LoanRatePeriod {
            factor: factor.add(day_count.factor(rate, segment_start, through)),
            annual_percent_at_cutoff: rate,
            changed,
        }
    }
}
