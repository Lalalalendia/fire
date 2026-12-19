use std::collections::{BTreeMap, BTreeSet};

use chrono::{Days, Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon, check_rate, round_money};
use crate::{
    BondFlow, BondInput, BondValuation, CalculationError, Currency, Money, calculate_bond,
};

const MAX_PAYMENTS: usize = 1200;

/// Nominal is the outstanding principal per unit immediately after nominal_on.
/// Dates and amounts entered by the user are terms, not confirmed receipts.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondDefinition {
    pub name: String,
    #[serde(default)]
    pub external_code: Option<String>,
    pub nominal: Money,
    pub nominal_on: NaiveDate,
    pub maturity: NaiveDate,
    pub lot_size: u32,
    /// Optional known accrual boundary on or before nominal_on.
    #[serde(default)]
    pub accrual_start: Option<NaiveDate>,
    pub terms: BondScheduleTerms,
    #[serde(default)]
    pub overrides: Vec<BondPaymentOverride>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BondScheduleTerms {
    Regular {
        coupon: BondCoupon,
        interval: BondCouponInterval,
        /// Defaults to maturity. A separate final redemption is always generated.
        #[serde(default)]
        last_coupon: Option<NaiveDate>,
    },
    Manual {
        payments: Vec<BondPayment>,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BondCoupon {
    FixedAmount {
        amount: Money,
    },
    /// Explicit equal-period convention, applied to the outstanding nominal.
    AnnualRate {
        percent: Decimal,
        payments_per_year: u32,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "unit", rename_all = "snake_case")]
pub enum BondCouponInterval {
    Days { count: u32 },
    Months { count: u32 },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct BondPaymentAmounts {
    /// Null is unknown; zero is a known absence of that cash flow.
    pub coupon_per_unit: Option<Money>,
    pub redemption_per_unit: Option<Money>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct BondPayment {
    pub date: NaiveDate,
    #[serde(flatten)]
    pub amounts: BondPaymentAmounts,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct BondPaymentOverride {
    pub date: NaiveDate,
    /// Null removes the generated or manually entered event.
    pub payment: Option<BondPaymentAmounts>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BondPaymentSource {
    Generated,
    Manual,
    Override,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct BondScheduledPayment {
    pub date: NaiveDate,
    #[serde(flatten)]
    pub amounts: BondPaymentAmounts,
    pub remaining_nominal: Option<Money>,
    pub source: BondPaymentSource,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondScheduleRequest {
    pub definition: BondDefinition,
    /// End of day: earlier and same-day scheduled payments are excluded from future flows.
    pub as_of: NaiveDate,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondSchedule {
    pub as_of: NaiveDate,
    pub current_nominal: Option<Money>,
    pub remaining_nominal: Option<Money>,
    pub previous_coupon: Option<NaiveDate>,
    pub next_coupon: Option<NaiveDate>,
    /// Linear interpolation between known coupon boundaries, not an exchange quote.
    pub accrued_coupon_per_unit: Option<Money>,
    pub known_coupon_total_per_unit: Money,
    pub known_redemption_total_per_unit: Money,
    pub complete: bool,
    pub payments: Vec<BondScheduledPayment>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondPurchaseInput {
    pub definition: BondDefinition,
    pub settlement: NaiveDate,
    pub quantity: u32,
    pub clean_price_percent: Decimal,
    pub commission: Money,
    /// An actual/user-entered NKD takes precedence over calculated NKD.
    #[serde(default)]
    pub accrued_coupon_per_unit: Option<Money>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondPurchasePreview {
    pub schedule: BondSchedule,
    pub valuation: BondValuation,
}

#[derive(Clone, Copy)]
enum Event {
    Generated {
        coupon: Option<BondCoupon>,
        final_redemption: bool,
    },
    Entered(BondPaymentAmounts, BondPaymentSource),
}

impl BondCouponInterval {
    fn validate(self) -> Result<(), CalculationError> {
        match self {
            Self::Days { count } if (1..=18_300).contains(&count) => Ok(()),
            Self::Months { count } if (1..=600).contains(&count) => Ok(()),
            _ => Err(CalculationError::InvalidTerms("купонный интервал")),
        }
    }

    fn before(self, anchor: NaiveDate, index: u32) -> Result<NaiveDate, CalculationError> {
        // Always subtract from the original anchor, preserving month-end clamping
        // without propagating February's shorter day into following periods.
        match self {
            Self::Days { count } => {
                anchor.checked_sub_days(Days::new(u64::from(count) * u64::from(index)))
            }
            Self::Months { count } => anchor.checked_sub_months(Months::new(count * index)),
        }
        .ok_or(CalculationError::InvalidDate("купонный интервал"))
    }
}

impl BondCoupon {
    fn validate(self, currency: Currency) -> Result<(), CalculationError> {
        match self {
            Self::FixedAmount { amount } => {
                amount.checked(currency, "купон на бумагу")?;
            }
            Self::AnnualRate {
                percent,
                payments_per_year,
            } => {
                check_rate(percent, 10_000, "купонная ставка")?;
                if !(1..=366).contains(&payments_per_year) {
                    return Err(CalculationError::InvalidTerms("число купонов в год"));
                }
            }
        }
        Ok(())
    }

    fn amount(self, remaining: Option<Decimal>) -> Option<Decimal> {
        match self {
            Self::FixedAmount { amount } => Some(amount.amount),
            Self::AnnualRate {
                percent,
                payments_per_year,
            } => remaining.map(|value| {
                round_money(
                    value * percent / Decimal::ONE_HUNDRED / Decimal::from(payments_per_year),
                )
            }),
        }
    }
}

fn check_date(def: &BondDefinition, date: NaiveDate) -> Result<(), CalculationError> {
    if date <= def.nominal_on || date > def.maturity {
        return Err(CalculationError::InvalidDate(
            "выплата между датой номинала и погашением",
        ));
    }
    Ok(())
}

fn checked_amounts(
    amounts: BondPaymentAmounts,
    currency: Currency,
) -> Result<(), CalculationError> {
    for amount in [amounts.coupon_per_unit, amounts.redemption_per_unit]
        .into_iter()
        .flatten()
    {
        amount.checked(currency, "выплата на бумагу")?;
    }
    Ok(())
}

fn events(
    def: &BondDefinition,
) -> Result<(BTreeMap<NaiveDate, Event>, Option<NaiveDate>), CalculationError> {
    let c = def.nominal.currency;
    let mut rows = BTreeMap::new();
    let mut previous = def.accrual_start;
    match &def.terms {
        BondScheduleTerms::Regular {
            coupon,
            interval,
            last_coupon,
        } => {
            coupon.validate(c)?;
            interval.validate()?;
            let anchor = last_coupon.unwrap_or(def.maturity);
            if anchor > def.maturity {
                return Err(CalculationError::InvalidDate("последний купон"));
            }
            check_horizon(anchor, def.maturity)?;
            for index in 0..=MAX_PAYMENTS as u32 {
                let date = interval.before(anchor, index)?;
                if date <= def.nominal_on {
                    if previous.is_none() {
                        previous = Some(date);
                    }
                    break;
                }
                if index == MAX_PAYMENTS as u32 {
                    return Err(CalculationError::TooManyEvents);
                }
                rows.insert(
                    date,
                    Event::Generated {
                        coupon: Some(*coupon),
                        final_redemption: date == def.maturity,
                    },
                );
            }
            rows.entry(def.maturity).or_insert(Event::Generated {
                coupon: None,
                final_redemption: true,
            });
        }
        BondScheduleTerms::Manual { payments } => {
            if payments.len() > MAX_PAYMENTS {
                return Err(CalculationError::TooManyEvents);
            }
            for payment in payments {
                check_date(def, payment.date)?;
                checked_amounts(payment.amounts, c)?;
                if rows
                    .insert(
                        payment.date,
                        Event::Entered(payment.amounts, BondPaymentSource::Manual),
                    )
                    .is_some()
                {
                    return Err(CalculationError::InvalidTerms("повтор даты выплаты"));
                }
            }
        }
    }
    if def.overrides.len() > MAX_PAYMENTS {
        return Err(CalculationError::TooManyEvents);
    }
    let mut seen = BTreeSet::new();
    for change in &def.overrides {
        check_date(def, change.date)?;
        if !seen.insert(change.date) {
            return Err(CalculationError::InvalidTerms("повтор исправления выплаты"));
        }
        if let Some(amounts) = change.payment {
            checked_amounts(amounts, c)?;
            rows.insert(
                change.date,
                Event::Entered(amounts, BondPaymentSource::Override),
            );
        } else {
            rows.remove(&change.date);
        }
    }
    if rows.len() > MAX_PAYMENTS {
        return Err(CalculationError::TooManyEvents);
    }
    Ok((rows, previous))
}

fn accrue(
    as_of: NaiveDate,
    previous: Option<NaiveDate>,
    next: Option<&BondScheduledPayment>,
    c: Currency,
) -> Option<Money> {
    let Some(next) = next else {
        return Some(Money::new(Decimal::ZERO, c));
    };
    let coupon = next.amounts.coupon_per_unit?;
    if coupon.amount.is_zero() {
        return Some(coupon);
    }
    let previous = previous?;
    let elapsed = (as_of - previous).num_days();
    let period = (next.date - previous).num_days();
    if elapsed < 0 || period <= elapsed {
        return None;
    }
    Some(Money::new(
        round_money(coupon.amount * Decimal::from(elapsed) / Decimal::from(period)),
        c,
    ))
}

pub fn build_bond_schedule(
    request: &BondScheduleRequest,
) -> Result<BondSchedule, CalculationError> {
    let def = &request.definition;
    let c = def.nominal.currency;
    let nominal = def.nominal.checked(c, "номинал")?;
    if def.name.trim().is_empty()
        || def.name.chars().count() > 160
        || def
            .external_code
            .as_ref()
            .is_some_and(|code| code.chars().count() > 128)
        || nominal.is_zero()
        || !(1..=100_000).contains(&def.lot_size)
    {
        return Err(CalculationError::InvalidTerms("название, номинал или лот"));
    }
    check_horizon(def.nominal_on, def.maturity)?;
    if def.nominal_on == def.maturity {
        return Err(CalculationError::InvalidDate("погашение облигации"));
    }
    check_horizon(def.nominal_on, request.as_of)?;
    if let Some(start) = def.accrual_start {
        check_horizon(start, def.nominal_on)?;
    }
    let (events, mut previous_coupon) = events(def)?;
    let money = |v| Money::new(v, c);
    let mut remaining = Some(nominal);
    let mut current = remaining;
    let mut known_redeemed = Decimal::ZERO;
    let mut coupon_total = Decimal::ZERO;
    let mut redemption_total = Decimal::ZERO;
    let mut payments = Vec::new();
    let mut next_coupon_index = None;
    let mut known = true;

    for (date, event) in events {
        let (amounts, source, coupon_event) = match event {
            Event::Generated {
                coupon,
                final_redemption,
            } => (
                BondPaymentAmounts {
                    coupon_per_unit: match coupon {
                        Some(coupon) => coupon.amount(remaining).map(money),
                        None => Some(money(Decimal::ZERO)),
                    },
                    redemption_per_unit: if final_redemption {
                        remaining.map(money)
                    } else {
                        Some(money(Decimal::ZERO))
                    },
                },
                BondPaymentSource::Generated,
                coupon.is_some(),
            ),
            Event::Entered(amounts, source) => (
                amounts,
                source,
                amounts.coupon_per_unit.is_none_or(|v| !v.amount.is_zero()),
            ),
        };
        checked_amounts(amounts, c)?;
        if let Some(redemption) = amounts.redemption_per_unit {
            known_redeemed += redemption.amount;
            if known_redeemed > nominal {
                return Err(CalculationError::InvalidAmount("погашение больше номинала"));
            }
            remaining = remaining.map(|value| value - redemption.amount);
        } else {
            remaining = None;
        }
        if date <= request.as_of {
            current = remaining;
            if coupon_event {
                previous_coupon = Some(date);
            }
            continue;
        }
        if coupon_event && next_coupon_index.is_none() {
            next_coupon_index = Some(payments.len());
        }
        if let Some(coupon) = amounts.coupon_per_unit {
            coupon_total += coupon.amount;
        } else {
            known = false;
        }
        if let Some(redemption) = amounts.redemption_per_unit {
            redemption_total += redemption.amount;
        } else {
            known = false;
        }
        payments.push(BondScheduledPayment {
            date,
            amounts,
            remaining_nominal: remaining.map(money),
            source,
        });
    }
    check_amount(coupon_total, "сумма купонов на бумагу")?;
    let next = next_coupon_index.and_then(|index| payments.get(index));
    let accrued = if next.is_none()
        && matches!(&def.terms, BondScheduleTerms::Manual { .. })
        && remaining != Some(Decimal::ZERO)
    {
        None
    } else {
        accrue(request.as_of, previous_coupon, next, c)
    };
    Ok(BondSchedule {
        as_of: request.as_of,
        current_nominal: current.map(money),
        remaining_nominal: remaining.map(money),
        previous_coupon,
        next_coupon: next.map(|row| row.date),
        accrued_coupon_per_unit: accrued,
        known_coupon_total_per_unit: money(coupon_total),
        known_redemption_total_per_unit: money(redemption_total),
        complete: known && current.is_some() && remaining == Some(Decimal::ZERO),
        payments,
    })
}

pub fn preview_bond_purchase(
    input: BondPurchaseInput,
) -> Result<BondPurchasePreview, CalculationError> {
    let schedule = build_bond_schedule(&BondScheduleRequest {
        definition: input.definition,
        as_of: input.settlement,
    })?;
    let nominal = schedule
        .current_nominal
        .ok_or(CalculationError::InvalidTerms(
            "неизвестный текущий номинал",
        ))?;
    let accrued = input
        .accrued_coupon_per_unit
        .or(schedule.accrued_coupon_per_unit)
        .ok_or(CalculationError::InvalidTerms("неизвестный НКД"))?;
    let flows = schedule
        .payments
        .iter()
        .map(|row| {
            Ok(BondFlow {
                date: row.date,
                coupon_per_unit: row
                    .amounts
                    .coupon_per_unit
                    .ok_or(CalculationError::InvalidTerms("неизвестный купон"))?,
                redemption_per_unit: row
                    .amounts
                    .redemption_per_unit
                    .ok_or(CalculationError::InvalidTerms("неизвестное погашение"))?,
            })
        })
        .collect::<Result<Vec<_>, CalculationError>>()?;
    let valuation = calculate_bond(&BondInput {
        settlement: input.settlement,
        nominal,
        quantity: input.quantity,
        clean_price_percent: input.clean_price_percent,
        commission: input.commission,
        accrued_coupon_per_unit: accrued,
        flows,
        projected_coupon: true,
    })?;
    Ok(BondPurchasePreview {
        schedule,
        valuation,
    })
}
