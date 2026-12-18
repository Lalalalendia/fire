use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::check_horizon;
use crate::{
    BondDefinition, BondScheduleRequest, CalculationError, Currency, Money, build_bond_schedule,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomeHolding {
    pub instrument: String,
    pub currency: Currency,
    pub quantity: Decimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomeDefinition {
    pub instrument: String,
    pub definition: BondDefinition,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomeInput {
    pub as_of: NaiveDate,
    pub through: NaiveDate,
    pub holdings: Vec<BondIncomeHolding>,
    pub definitions: Vec<BondIncomeDefinition>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BondIncomeStatus {
    Complete,
    IncompleteSchedule,
    MissingDefinition,
    InvalidQuantity,
    CurrencyMismatch,
    InvalidTerms,
    MaturedPosition,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomePosition {
    pub instrument: String,
    pub currency: Currency,
    pub quantity: Decimal,
    pub status: BondIncomeStatus,
    pub known_coupon: Money,
    pub known_redemption: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomeDay {
    pub date: NaiveDate,
    pub currency: Currency,
    pub known_coupon: Money,
    pub known_redemption: Money,
    pub unknown_coupon_positions: usize,
    pub unknown_redemption_positions: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondIncomeProjection {
    pub as_of: NaiveDate,
    pub through: NaiveDate,
    /// Known subtotals only; consult complete and positions before treating these as totals.
    pub known_coupon_by_currency: BTreeMap<Currency, Money>,
    pub known_redemption_by_currency: BTreeMap<Currency, Money>,
    pub complete: bool,
    pub positions: Vec<BondIncomePosition>,
    pub days: Vec<BondIncomeDay>,
}

#[derive(Default)]
struct Day {
    coupon: Decimal,
    redemption: Decimal,
    unknown_coupon: usize,
    unknown_redemption: usize,
}

fn name(s: &str) -> Result<(), CalculationError> {
    if s.trim().is_empty() || s.chars().count() > 80 {
        return Err(CalculationError::InvalidTerms("код инструмента"));
    }
    Ok(())
}

pub fn project_bond_income(
    input: &BondIncomeInput,
) -> Result<BondIncomeProjection, CalculationError> {
    check_horizon(input.as_of, input.through)?;
    if input.holdings.len() > 3_000 || input.definitions.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }
    let mut definitions = BTreeMap::new();
    for row in &input.definitions {
        name(&row.instrument)?;
        if definitions
            .insert(row.instrument.as_str(), &row.definition)
            .is_some()
        {
            return Err(CalculationError::InvalidTerms("повтор инструмента"));
        }
    }

    // One schedule per instrument/currency, regardless of broker or number of units.
    let mut holdings = BTreeMap::<(&str, Currency), Decimal>::new();
    let mut total = Decimal::ZERO;
    for row in &input.holdings {
        name(&row.instrument)?;
        if row.quantity.is_sign_negative()
            || row.quantity > Decimal::from(3_000_000_000u64)
            || row.quantity.normalize().scale() > 6
        {
            return Err(CalculationError::InvalidTerms("количество облигаций"));
        }
        total += row.quantity;
        if total > Decimal::from(3_000_000_000u64) {
            return Err(CalculationError::InvalidTerms("общее количество облигаций"));
        }
        if !row.quantity.is_zero() {
            *holdings.entry((&row.instrument, row.currency)).or_default() += row.quantity;
        }
    }
    if holdings.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }

    let mut days = BTreeMap::<(NaiveDate, Currency), Day>::new();
    let mut positions = Vec::with_capacity(holdings.len());
    let mut coupons = BTreeMap::<Currency, Money>::new();
    let mut redemptions = BTreeMap::<Currency, Money>::new();
    for ((instrument, currency), quantity) in holdings {
        let money = |v| Money::new(v, currency);
        let mut position = BondIncomePosition {
            instrument: instrument.into(),
            currency,
            quantity,
            status: BondIncomeStatus::Complete,
            known_coupon: money(Decimal::ZERO),
            known_redemption: money(Decimal::ZERO),
        };
        position.status = match definitions.get(instrument) {
            None => BondIncomeStatus::MissingDefinition,
            Some(_) if !quantity.fract().is_zero() => BondIncomeStatus::InvalidQuantity,
            Some(def) if def.nominal.currency != currency => BondIncomeStatus::CurrencyMismatch,
            Some(def) if def.maturity <= input.as_of => BondIncomeStatus::MaturedPosition,
            Some(def) => match build_bond_schedule(&BondScheduleRequest {
                definition: (*def).clone(),
                as_of: input.as_of,
            }) {
                Err(_) => BondIncomeStatus::InvalidTerms,
                Ok(schedule) => {
                    for row in schedule
                        .payments
                        .into_iter()
                        .take_while(|r| r.date <= input.through)
                    {
                        let day = days.entry((row.date, currency)).or_default();
                        if let Some(coupon) = row.amounts.coupon_per_unit {
                            let amount = coupon.amount * quantity;
                            day.coupon += amount;
                            position.known_coupon.amount += amount;
                        } else {
                            day.unknown_coupon += 1;
                        }
                        if let Some(redemption) = row.amounts.redemption_per_unit {
                            let amount = redemption.amount * quantity;
                            day.redemption += amount;
                            position.known_redemption.amount += amount;
                        } else {
                            day.unknown_redemption += 1;
                        }
                    }
                    if schedule.complete {
                        BondIncomeStatus::Complete
                    } else {
                        BondIncomeStatus::IncompleteSchedule
                    }
                }
            },
        };
        coupons
            .entry(currency)
            .or_insert(money(Decimal::ZERO))
            .amount += position.known_coupon.amount;
        redemptions
            .entry(currency)
            .or_insert(money(Decimal::ZERO))
            .amount += position.known_redemption.amount;
        positions.push(position);
    }
    let complete = positions
        .iter()
        .all(|p| p.status == BondIncomeStatus::Complete);
    let days = days
        .into_iter()
        .map(|((date, currency), day)| BondIncomeDay {
            date,
            currency,
            known_coupon: Money::new(day.coupon, currency),
            known_redemption: Money::new(day.redemption, currency),
            unknown_coupon_positions: day.unknown_coupon,
            unknown_redemption_positions: day.unknown_redemption,
        })
        .collect();
    Ok(BondIncomeProjection {
        as_of: input.as_of,
        through: input.through,
        known_coupon_by_currency: coupons,
        known_redemption_by_currency: redemptions,
        complete,
        positions,
        days,
    })
}
