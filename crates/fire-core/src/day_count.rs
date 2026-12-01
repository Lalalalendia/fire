use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterestDayCount {
    #[default]
    #[serde(rename = "actual_365_fixed")]
    Actual365Fixed,
    ActualByCalendarYear,
}

impl InterestDayCount {
    /// Periodic simple rate for discounting unrounded scheduled payments.
    pub(crate) fn period_rate(
        self,
        annual_percent: Decimal,
        from: NaiveDate,
        through: NaiveDate,
    ) -> Decimal {
        let (days, basis) = self.fraction(from, through);
        annual_percent * Decimal::from(days) / Decimal::from(basis * 100)
    }

    /// Accrues simple interest over (from, through], rounded once for the period.
    pub(crate) fn interest(
        self,
        mut principal: Decimal,
        annual_percent: Decimal,
        from: NaiveDate,
        through: NaiveDate,
    ) -> Decimal {
        let (weighted_days, denominator) = self.fraction(from, through);
        // Validated amounts have at most two decimal places. Exact integer
        // division keeps the half-cent boundary even with an eight-place rate.
        principal.rescale(2);
        let rate = annual_percent.normalize();
        let numerator = principal.mantissa() * rate.mantissa() * i128::from(weighted_days);
        let divisor = i128::from(denominator) * 100 * 10_i128.pow(rate.scale());
        Decimal::from_i128_with_scale((numerator + divisor / 2) / divisor, 2)
    }

    fn fraction(self, from: NaiveDate, through: NaiveDate) -> (i64, i32) {
        let days = (through - from).num_days();
        match self {
            Self::Actual365Fixed => (days, 365),
            Self::ActualByCalendarYear => {
                let leap_days = leap_year_days(from, through);
                ((days - leap_days) * 366 + leap_days * 365, 365 * 366)
            }
        }
    }
}

fn leap_year_days(mut from: NaiveDate, through: NaiveDate) -> i64 {
    let mut days = 0;
    for year in from.year()..=through.year() {
        let end = if year == through.year() {
            through
        } else {
            // With a later year in the interval, this year-end is representable.
            NaiveDate::from_ymd_opt(year, 12, 31).unwrap()
        };
        if NaiveDate::from_ymd_opt(year, 2, 29).is_some() {
            days += (end - from).num_days();
        }
        from = end;
    }
    days
}
