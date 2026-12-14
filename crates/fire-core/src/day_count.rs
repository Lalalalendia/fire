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
        self.factor(annual_percent, from, through).period_rate()
    }

    /// Accrues simple interest over (from, through], rounded once for the period.
    pub(crate) fn interest(
        self,
        principal: Decimal,
        annual_percent: Decimal,
        from: NaiveDate,
        through: NaiveDate,
    ) -> Decimal {
        self.factor(annual_percent, from, through)
            .interest(principal)
    }

    pub(crate) fn factor(
        self,
        mut annual_percent: Decimal,
        from: NaiveDate,
        through: NaiveDate,
    ) -> InterestFactor {
        let (days, basis) = self.fraction(from, through);
        // All validated APRs fit in eight places. A common denominator lets
        // us add segments without rounding when the APR changes mid-period.
        annual_percent.rescale(8);
        InterestFactor {
            numerator: annual_percent.mantissa() * i128::from(days),
            divisor: i128::from(basis) * 100 * 100_000_000,
        }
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

#[derive(Clone, Copy, Debug)]
pub(crate) struct InterestFactor {
    numerator: i128,
    divisor: i128,
}

impl InterestFactor {
    pub(crate) fn add(self, other: Self) -> Self {
        debug_assert_eq!(self.divisor, other.divisor);
        Self {
            numerator: self.numerator + other.numerator,
            divisor: self.divisor,
        }
    }

    pub(crate) fn period_rate(self) -> Decimal {
        Decimal::from(self.numerator) / Decimal::from(self.divisor)
    }

    pub(crate) fn interest(self, principal: Decimal) -> Decimal {
        self.weighted(principal).rounded()
    }

    /// Keep a principal-weighted accrual unrounded across balance changes.
    pub(crate) fn weighted(self, mut principal: Decimal) -> WeightedInterest {
        principal.rescale(2);
        WeightedInterest {
            numerator: principal.mantissa() * self.numerator,
            divisor: self.divisor,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct WeightedInterest {
    numerator: i128,
    divisor: i128,
}

impl WeightedInterest {
    pub(crate) fn add(self, other: Self) -> Self {
        debug_assert_eq!(self.divisor, other.divisor);
        Self {
            numerator: self.numerator + other.numerator,
            divisor: self.divisor,
        }
    }

    /// Exact whole minor units and fractional numerator for a nonnegative accrual.
    /// Factors using the same day-count convention share a divisor.
    pub(crate) fn minor_parts(self) -> (i128, i128) {
        (self.numerator / self.divisor, self.numerator % self.divisor)
    }

    pub(crate) fn rounded(self) -> Decimal {
        Decimal::from_i128_with_scale((self.numerator + self.divisor / 2) / self.divisor, 2)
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
