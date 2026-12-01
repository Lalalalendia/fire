use num_bigint_dig::BigUint;
use rust_decimal::{Decimal, prelude::ToPrimitive};

use super::{ApiError, conversion_limit};

pub(in crate::cabinet) struct Rate {
    numerator: BigUint,
    denominator: BigUint,
    pub(in crate::cabinet) display: Decimal,
}

impl Rate {
    pub(in crate::cabinet) fn direct(value: Decimal) -> Self {
        Self {
            numerator: value.mantissa().unsigned_abs().into(),
            denominator: 10u128.pow(value.scale()).into(),
            display: value,
        }
    }

    // Each official quote is the ruble price for its declared number of units.
    pub(super) fn cross(base: (Decimal, u32), quote: (Decimal, u32)) -> Result<Self, ApiError> {
        let (base, base_units) = base;
        let (quote, quote_units) = quote;
        let display = (base / Decimal::from(base_units))
            .checked_div(quote / Decimal::from(quote_units))
            .ok_or(ApiError::Source)?;
        Ok(Self {
            numerator: BigUint::from(base.mantissa().unsigned_abs())
                * quote_units
                * 10u128.pow(quote.scale()),
            denominator: BigUint::from(quote.mantissa().unsigned_abs())
                * base_units
                * 10u128.pow(base.scale()),
            display,
        })
    }

    pub(in crate::cabinet) fn convert(&self, amount: Decimal) -> Result<Decimal, ApiError> {
        // Round the exact share of one cent once, with ties away from zero.
        let numerator = &self.numerator * amount.mantissa().unsigned_abs() * 100u8;
        let denominator = &self.denominator * 10u128.pow(amount.scale());
        let rounded = (numerator * 2u8 + &denominator) / (denominator * 2u8);
        let mut cents = rounded.to_i128().ok_or_else(conversion_limit)?;
        if amount.is_sign_negative() {
            cents = -cents;
        }
        let mut scale = 2;
        while cents.unsigned_abs() > Decimal::MAX.mantissa().unsigned_abs()
            && scale > 0
            && cents % 10 == 0
        {
            cents /= 10;
            scale -= 1;
        }
        Decimal::try_from_i128_with_scale(cents, scale).map_err(|_| conversion_limit())
    }
}
