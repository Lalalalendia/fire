use chrono::NaiveDate;
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use thiserror::Error;

const MAX_AMOUNT: Decimal = Decimal::from_parts(3_567_587_328, 232, 0, false, 0);

#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(rename_all = "UPPERCASE")]
pub enum Currency {
    #[default]
    Rub,
    Byn,
    Kzt,
    Usd,
    Eur,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Money {
    pub amount: Decimal,
    pub currency: Currency,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CalculationError {
    #[error("Проверьте поле «{0}»: сумма или точность вне допустимого диапазона.")]
    InvalidAmount(&'static str),
    #[error("Проверьте поле «{0}»: дата или период вне допустимого диапазона.")]
    InvalidDate(&'static str),
    #[error("Проверьте поле «{0}»: значение вне допустимого диапазона.")]
    InvalidTerms(&'static str),
    #[error("Валюта суммы должна совпадать с валютой инструмента.")]
    CurrencyMismatch,
    #[error("Слишком много событий для одного расчёта.")]
    TooManyEvents,
}

impl Money {
    pub fn new(amount: Decimal, currency: Currency) -> Self {
        Self { amount, currency }
    }

    pub(crate) fn checked(
        self,
        currency: Currency,
        field: &'static str,
    ) -> Result<Decimal, CalculationError> {
        if self.currency != currency {
            return Err(CalculationError::CurrencyMismatch);
        }
        check_amount(self.amount, field)?;
        Ok(self.amount)
    }
}

pub(crate) fn check_amount(amount: Decimal, field: &'static str) -> Result<(), CalculationError> {
    if amount.is_sign_negative() || amount > MAX_AMOUNT || amount.normalize().scale() > 2 {
        return Err(CalculationError::InvalidAmount(field));
    }
    Ok(())
}

pub(crate) fn round_money(amount: Decimal) -> Decimal {
    amount.round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero)
}

pub(crate) fn check_rate(
    rate: Decimal,
    max: u32,
    field: &'static str,
) -> Result<(), CalculationError> {
    if rate.is_sign_negative() || rate > Decimal::from(max) || rate.normalize().scale() > 8 {
        return Err(CalculationError::InvalidTerms(field));
    }
    Ok(())
}

pub(crate) fn check_horizon(start: NaiveDate, end: NaiveDate) -> Result<(), CalculationError> {
    if !(0..=18_300).contains(&(end - start).num_days()) {
        return Err(CalculationError::InvalidDate(
            "горизонт расчёта (до 50 лет)",
        ));
    }
    Ok(())
}
