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
    #[error("Сумма для сравнения не может быть больше, чем {0}.")]
    AllocationExceeds(&'static str),
    #[error("Проверьте поле «{0}»: дата или период вне допустимого диапазона.")]
    InvalidDate(&'static str),
    #[error("Проверьте поле «{0}»: значение вне допустимого диапазона.")]
    InvalidTerms(&'static str),
    #[error("Валюта суммы должна совпадать с валютой инструмента.")]
    CurrencyMismatch,
    #[error(
        "Для погашения или частичного возврата номинала выберите выпуск из справочника облигаций."
    )]
    BondIssueRequired,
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

/// Distribute signed money by positive shares in basis points (10_000 = 100%).
/// The largest-remainder rule assigns leftover minor units by descending
/// remainder, then by input order. Callers must provide a stable owner order.
pub fn allocate_money(total: Money, shares_bps: &[u32]) -> Result<Vec<Money>, CalculationError> {
    check_amount(total.amount.abs(), "распределяемая сумма")?;
    allocate_balance(total, shares_bps)
}

/// An aggregate ledger balance can exceed the limit for one financial input.
/// Apply the same minor-unit distribution without the individual amount cap.
pub fn allocate_balance(total: Money, shares_bps: &[u32]) -> Result<Vec<Money>, CalculationError> {
    if shares_bps.is_empty()
        || shares_bps.len() > 100
        || shares_bps.iter().any(|share| !(1..=10_000).contains(share))
        || shares_bps
            .iter()
            .map(|&share| u64::from(share))
            .sum::<u64>()
            != 10_000
    {
        return Err(CalculationError::InvalidTerms("доли (сумма 100%)"));
    }
    let absolute = total.amount.abs().normalize();
    let Some(padding) = 2_u32.checked_sub(absolute.scale()) else {
        return Err(CalculationError::InvalidAmount("распределяемая сумма"));
    };
    // Decimal has a 96-bit mantissa, leaving room in i128 to multiply by 100 and 10,000.
    let cents = absolute.mantissa() * 10_i128.pow(padding);
    let mut parts: Vec<_> = shares_bps
        .iter()
        .enumerate()
        .map(|(index, &share)| {
            let weighted = cents * i128::from(share);
            (index, weighted / 10_000, weighted % 10_000)
        })
        .collect();
    let leftover = cents - parts.iter().map(|part| part.1).sum::<i128>();
    parts.sort_unstable_by_key(|&(index, _, remainder)| (std::cmp::Reverse(remainder), index));
    let leftover = usize::try_from(leftover)
        .map_err(|_| CalculationError::InvalidAmount("распределяемая сумма"))?;
    for part in parts.iter_mut().take(leftover) {
        part.1 += 1;
    }
    parts.sort_unstable_by_key(|part| part.0);
    parts
        .into_iter()
        .map(|(_, cents, _)| {
            let signed = if total.amount < Decimal::ZERO {
                -cents
            } else {
                cents
            };
            let amount = (0..=2)
                .find_map(|zeros| {
                    let factor = 10_i128.pow(zeros);
                    if signed % factor == 0 {
                        Decimal::try_from_i128_with_scale(signed / factor, 2 - zeros).ok()
                    } else {
                        None
                    }
                })
                .ok_or(CalculationError::InvalidAmount("распределяемая сумма"))?;
            Ok(Money::new(amount, total.currency))
        })
        .collect()
}
