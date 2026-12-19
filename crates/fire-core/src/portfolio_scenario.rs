use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{
    CalculationError, Currency, Mark, Money, PortfolioInput, PortfolioValue, Trade,
    calculate_portfolio,
};

/// Explicit alternative trades and closing price assumptions. Opening trades
/// and marks are facts and must not extend past the opening date.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PortfolioScenarioInput {
    pub opening: PortfolioInput,
    pub through: NaiveDate,
    pub baseline: PortfolioScenarioPath,
    pub alternative: PortfolioScenarioPath,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PortfolioScenarioPath {
    #[serde(default)]
    pub trades: Vec<Trade>,
    #[serde(default)]
    pub marks: Vec<Mark>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioScenarioCash {
    pub date: NaiveDate,
    pub account: String,
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioScenarioProjection {
    pub closing: PortfolioValue,
    pub cash_events: Vec<PortfolioScenarioCash>,
    pub cash_by_currency: BTreeMap<Currency, Money>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioScenarioDelta {
    pub currency: Currency,
    pub market_delta: Money,
    pub cash_delta: Money,
    pub capital_delta: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioScenarioComparison {
    pub opening: PortfolioValue,
    pub baseline: PortfolioScenarioProjection,
    pub alternative: PortfolioScenarioProjection,
    pub deltas: Vec<PortfolioScenarioDelta>,
}

fn project(
    input: &PortfolioScenarioInput,
    path: &PortfolioScenarioPath,
) -> Result<PortfolioScenarioProjection, CalculationError> {
    if path.trades.len() > 300 || path.marks.len() > 1000 {
        return Err(CalculationError::TooManyEvents);
    }
    let future = |date| input.opening.as_of < date && date <= input.through;
    if path
        .trades
        .iter()
        .any(|trade| !future(trade.date) || trade.is_opening())
    {
        return Err(CalculationError::InvalidDate("сделки сценария портфеля"));
    }
    let mut marks = BTreeSet::new();
    for mark in &path.marks {
        if !future(mark.date)
            || !marks.insert((mark.date, mark.instrument.as_str(), mark.price.currency))
        {
            return Err(CalculationError::InvalidDate("оценки сценария портфеля"));
        }
    }
    let mut combined = input.opening.clone();
    combined.as_of = input.through;
    combined.trades.extend(path.trades.iter().cloned());
    combined.marks.extend(path.marks.iter().cloned());
    let closing = calculate_portfolio(&combined)?;
    if closing.missing_marks > 0 {
        return Err(CalculationError::InvalidTerms(
            "нет оценки позиции портфеля",
        ));
    }
    let mut cash_events = Vec::new();
    let mut totals = BTreeMap::<Currency, Decimal>::new();
    // Stable order preserves the accounting order for same-day trades.
    let mut trades = path.trades.iter().collect::<Vec<_>>();
    trades.sort_by_key(|trade| trade.date);
    for trade in trades {
        let amount = trade.cash_change()?;
        *totals.entry(amount.currency).or_default() += amount.amount;
        cash_events.push(PortfolioScenarioCash {
            date: trade.date,
            account: trade.account.clone(),
            amount,
        });
    }
    Ok(PortfolioScenarioProjection {
        closing,
        cash_events,
        cash_by_currency: totals
            .into_iter()
            .map(|(currency, amount)| (currency, Money::new(amount, currency)))
            .collect(),
    })
}

fn amount(values: &BTreeMap<Currency, Money>, currency: Currency) -> Decimal {
    values
        .get(&currency)
        .map_or(Decimal::ZERO, |value| value.amount)
}

pub fn compare_portfolio_scenarios(
    input: &PortfolioScenarioInput,
) -> Result<PortfolioScenarioComparison, CalculationError> {
    let date = input.opening.as_of;
    if !(1..=366).contains(&(input.through - date).num_days())
        || input.opening.trades.iter().any(|trade| trade.date > date)
        || input.opening.marks.iter().any(|mark| mark.date > date)
    {
        return Err(CalculationError::InvalidDate("факт и горизонт портфеля"));
    }
    let opening = calculate_portfolio(&input.opening)?;
    if opening.missing_marks > 0
        || opening
            .positions
            .iter()
            .any(|row| !row.quantity.is_zero() && row.mark_date != Some(date))
    {
        return Err(CalculationError::InvalidTerms("нужны оценки на дату факта"));
    }
    let baseline = project(input, &input.baseline)?;
    let alternative = project(input, &input.alternative)?;
    let currencies: BTreeSet<_> = opening
        .valued_market_by_currency
        .keys()
        .chain(baseline.closing.valued_market_by_currency.keys())
        .chain(alternative.closing.valued_market_by_currency.keys())
        .chain(baseline.cash_by_currency.keys())
        .chain(alternative.cash_by_currency.keys())
        .copied()
        .collect();
    let deltas = currencies
        .into_iter()
        .map(|currency| {
            let market = amount(&alternative.closing.valued_market_by_currency, currency)
                - amount(&baseline.closing.valued_market_by_currency, currency);
            let cash = amount(&alternative.cash_by_currency, currency)
                - amount(&baseline.cash_by_currency, currency);
            PortfolioScenarioDelta {
                currency,
                market_delta: Money::new(market, currency),
                cash_delta: Money::new(cash, currency),
                capital_delta: Money::new(market + cash, currency),
            }
        })
        .collect();
    Ok(PortfolioScenarioComparison {
        opening,
        baseline,
        alternative,
        deltas,
    })
}
