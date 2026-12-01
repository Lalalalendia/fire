use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{CalculationError, Currency, Money};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Flow {
    In,
    Out,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CashEvent {
    pub date: NaiveDate,
    pub direction: Flow,
    pub amount: Money,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForecastDay {
    pub date: NaiveDate,
    pub currency: Currency,
    pub opening: Money,
    pub lowest: Money,
    pub closing: Money,
    pub events: Vec<CashEvent>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Forecast {
    pub days: Vec<ForecastDay>,
    pub closing: BTreeMap<Currency, Money>,
    pub minimum: BTreeMap<Currency, Money>,
    pub first_shortfall: BTreeMap<Currency, NaiveDate>,
    pub first_below_reserve: BTreeMap<Currency, NaiveDate>,
}

pub fn forecast(
    opening: &[Money],
    reserves: &[Money],
    events: &[CashEvent],
) -> Result<Forecast, CalculationError> {
    if events.len() > 4096 {
        return Err(CalculationError::TooManyEvents);
    }
    let mut balance = BTreeMap::new();
    for value in opening {
        crate::money::check_amount(value.amount.abs(), "начальный остаток")?;
        if balance.insert(value.currency, value.amount).is_some() {
            return Err(CalculationError::InvalidTerms("начальный остаток"));
        }
    }
    let reserves = amounts_by_currency(reserves, "резерв")?;
    let mut minimum = balance.clone();
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for event in events {
        event
            .amount
            .checked(event.amount.currency, "сумма события")?;
        if event.label.trim().is_empty() || event.label.chars().count() > 160 {
            return Err(CalculationError::InvalidTerms("название события"));
        }
        groups
            .entry((event.date, event.amount.currency))
            .or_default()
            .push(event.clone());
    }

    let mut days = Vec::with_capacity(groups.len());
    let mut first_shortfall = BTreeMap::new();
    let mut first_below_reserve = BTreeMap::new();
    for ((date, currency), mut events) in groups {
        // With unknown intraday timing, obligations are checked before incoming funds.
        events.sort_by_key(|event| event.direction == Flow::In);
        let current = balance.entry(currency).or_default();
        let opening = *current;
        let mut lowest = opening;
        for event in &events {
            match event.direction {
                Flow::In => *current += event.amount.amount,
                Flow::Out => *current -= event.amount.amount,
            }
            lowest = lowest.min(*current);
        }
        let worst = minimum.entry(currency).or_insert(opening);
        *worst = (*worst).min(lowest);
        if lowest < Decimal::ZERO {
            first_shortfall.entry(currency).or_insert(date);
        }
        if lowest < reserves.get(&currency).copied().unwrap_or_default() {
            first_below_reserve.entry(currency).or_insert(date);
        }
        days.push(ForecastDay {
            date,
            currency,
            opening: Money::new(opening, currency),
            lowest: Money::new(lowest, currency),
            closing: Money::new(*current, currency),
            events,
        });
    }

    Ok(Forecast {
        days,
        closing: to_money(balance),
        minimum: to_money(minimum),
        first_shortfall,
        first_below_reserve,
    })
}

fn amounts_by_currency(
    values: &[Money],
    field: &'static str,
) -> Result<BTreeMap<Currency, Decimal>, CalculationError> {
    let mut by_currency = BTreeMap::new();
    for value in values {
        let amount = value.checked(value.currency, field)?;
        if by_currency.insert(value.currency, amount).is_some() {
            return Err(CalculationError::InvalidTerms(field));
        }
    }
    Ok(by_currency)
}

fn to_money(values: BTreeMap<Currency, Decimal>) -> BTreeMap<Currency, Money> {
    values
        .into_iter()
        .map(|(currency, amount)| (currency, Money::new(amount, currency)))
        .collect()
}
