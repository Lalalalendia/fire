use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::bond::purchase_amounts;
use crate::money::{check_amount, check_rate};
use crate::{BondDefinition, BondScheduleRequest, CalculationError, Money, build_bond_schedule};

const MAX_UNITS: u32 = 1_000_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BondOrderSize {
    Quantity { quantity: u32 },
    Budget { budget: Money },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondOrderInput {
    pub definition: BondDefinition,
    pub settlement: NaiveDate,
    pub clean_price_percent: Decimal,
    pub commission: Money,
    pub accrued_coupon_per_unit: Option<Money>,
    pub size: BondOrderSize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondOrder {
    pub quantity: u32,
    pub lots: u32,
    pub clean_price: Money,
    pub accrued_coupon: Money,
    /// Total security consideration including NKD, but excluding commission.
    pub consideration: Money,
    pub commission: Money,
    pub purchase_cost: Money,
    pub budget_remaining: Option<Money>,
    pub quantity_limit_reached: bool,
}

pub fn calculate_bond_order(input: BondOrderInput) -> Result<BondOrder, CalculationError> {
    let c = input.definition.nominal.currency;
    let lot = input.definition.lot_size;
    let schedule = build_bond_schedule(&BondScheduleRequest {
        definition: input.definition,
        as_of: input.settlement,
    })?;
    let nominal = schedule
        .current_nominal
        .ok_or(CalculationError::InvalidTerms(
            "неизвестный текущий номинал",
        ))?
        .checked(c, "номинал")?;
    let accrued = input
        .accrued_coupon_per_unit
        .or(schedule.accrued_coupon_per_unit)
        .ok_or(CalculationError::InvalidTerms("неизвестный НКД"))?
        .checked(c, "НКД на бумагу")?;
    let commission = input.commission.checked(c, "комиссия")?;
    check_rate(input.clean_price_percent, 10_000, "чистая цена")?;
    if nominal.is_zero() || (input.clean_price_percent.is_zero() && accrued.is_zero()) {
        return Err(CalculationError::InvalidTerms("номинал или цена покупки"));
    }
    let cost = |quantity| {
        purchase_amounts(
            nominal,
            input.clean_price_percent,
            quantity,
            accrued,
            commission,
        )
    };
    let max_lots = MAX_UNITS / lot;
    let (lots, budget) = match input.size {
        BondOrderSize::Quantity { quantity } => {
            if quantity == 0 || quantity > MAX_UNITS || !quantity.is_multiple_of(lot) {
                return Err(CalculationError::InvalidTerms("целые лоты покупки"));
            }
            (quantity / lot, None)
        }
        BondOrderSize::Budget { budget } => {
            let budget = budget.checked(c, "бюджет покупки")?;
            // Cost is nondecreasing: fixed commission plus positive unit consideration.
            let (mut low, mut high) = (0, max_lots);
            while low < high {
                let mid = low + (high - low).div_ceil(2);
                if cost(mid * lot).2 <= budget {
                    low = mid;
                } else {
                    high = mid - 1;
                }
            }
            (low, Some(budget))
        }
    };
    let quantity = lots * lot;
    let (clean, nkd, paid, fee) = if quantity == 0 {
        (Decimal::ZERO, Decimal::ZERO, Decimal::ZERO, Decimal::ZERO)
    } else {
        let (clean, nkd, paid) = cost(quantity);
        check_amount(paid, "стоимость покупки")?;
        if paid.is_zero() {
            return Err(CalculationError::InvalidAmount("стоимость покупки"));
        }
        (clean, nkd, paid, commission)
    };
    let money = |v| Money::new(v, c);
    Ok(BondOrder {
        quantity,
        lots,
        clean_price: money(clean),
        accrued_coupon: money(nkd),
        consideration: money(clean + nkd),
        commission: money(fee),
        purchase_cost: money(paid),
        budget_remaining: budget.map(|b| money(b - paid)),
        quantity_limit_reached: budget.is_some() && lots == max_lots,
    })
}
