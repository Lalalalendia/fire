use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_rate};
use crate::{CalculationError, Currency, Money};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum UtilityQuantity {
    Direct { quantity: Decimal },
    Meter { previous: Decimal, current: Decimal },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct UtilityInput {
    pub currency: Currency,
    pub quantity: UtilityQuantity,
    pub unit_price: Decimal,
    #[serde(default)]
    pub fixed: Option<Money>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UtilityCharge {
    pub quantity: Decimal,
    pub variable: Money,
    pub fixed: Money,
    pub total: Money,
}

fn check_quantity(quantity: Decimal) -> Result<(), CalculationError> {
    if quantity.is_sign_negative()
        || quantity > Decimal::from(1_000_000_000_000_u64)
        || quantity.normalize().scale() > 6
    {
        return Err(CalculationError::InvalidTerms("показания или объём"));
    }
    Ok(())
}

/// Calculates a single linear utility line, not a complete regulated tariff.
/// Quantity supports six fractional digits, tariff eight; the variable
/// charge is rounded once to cents by exact integer half-up arithmetic.
pub fn calculate_utility(input: UtilityInput) -> Result<UtilityCharge, CalculationError> {
    let mut quantity = match input.quantity {
        UtilityQuantity::Direct { quantity } => {
            check_quantity(quantity)?;
            quantity
        }
        UtilityQuantity::Meter { previous, current } => {
            check_quantity(previous)?;
            check_quantity(current)?;
            if current < previous {
                return Err(CalculationError::InvalidTerms(
                    "текущие показания меньше предыдущих",
                ));
            }
            current - previous
        }
    };
    let mut rate = input.unit_price;
    check_rate(rate, 1_000_000_000, "тариф")?;
    let fixed = match input.fixed {
        Some(fixed) => fixed.checked(input.currency, "фиксированная плата")?,
        None => Decimal::ZERO,
    };
    quantity.rescale(6);
    rate.rescale(8);
    // Quantity has 6 decimals, tariff 8; dividing by 10^12 produces cents.
    // The validated maxima keep the product within i128.
    const CENT_DIVISOR: i128 = 1_000_000_000_000;
    let weighted = quantity.mantissa() * rate.mantissa();
    let cents = (weighted + CENT_DIVISOR / 2) / CENT_DIVISOR;
    let variable = Decimal::from_i128_with_scale(cents, 2);
    let total = variable + fixed;
    check_amount(total, "итог начисления")?;
    Ok(UtilityCharge {
        quantity: quantity.normalize(),
        variable: Money::new(variable, input.currency),
        fixed: Money::new(fixed, input.currency),
        total: Money::new(total, input.currency),
    })
}
