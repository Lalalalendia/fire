use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::check_horizon;
use crate::{
    BondInput, CalculationError, CashEvent, ComparisonInput, Currency, DepositTerms, Flow,
    Forecast, Money, Strategy, calculate_bond, compare, forecast, value_deposit,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AllocationSearch {
    pub comparison: ComparisonInput,
    pub allocations: Vec<Money>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Candidate {
    pub strategy: Strategy,
    pub allocation: Money,
    pub net_worth: Money,
    pub lowest_cash: Money,
    pub first_shortfall: Option<NaiveDate>,
    pub first_below_reserve: Option<NaiveDate>,
}

pub fn search_allocations(input: &AllocationSearch) -> Result<Vec<Candidate>, CalculationError> {
    if input.allocations.is_empty() || input.allocations.len() > 16 {
        return Err(CalculationError::InvalidTerms("набор сумм для сравнения"));
    }
    let currency = input.comparison.opening.currency;
    let unique = input
        .allocations
        .iter()
        .map(|value| value.checked(currency, "сумма для сравнения"))
        .collect::<Result<BTreeSet<_>, _>>()?;
    let mut candidates = Vec::new();
    for amount in unique {
        let allocation = Money::new(amount, currency);
        let mut scenario = input.comparison.clone();
        scenario.allocation = allocation;
        scenario.bond = None;
        for variant in compare(&scenario)?.variants {
            if variant.strategy == Strategy::Baseline && !candidates.is_empty() {
                continue;
            }
            candidates.push(Candidate {
                strategy: variant.strategy,
                allocation: if variant.strategy == Strategy::Baseline {
                    Money::new(Decimal::ZERO, currency)
                } else {
                    allocation
                },
                net_worth: variant.net_worth,
                lowest_cash: variant.forecast.minimum[&currency],
                first_shortfall: variant.forecast.first_shortfall.get(&currency).copied(),
                first_below_reserve: variant.forecast.first_below_reserve.get(&currency).copied(),
            });
        }
    }
    candidates.sort_by(|first, second| {
        first
            .first_shortfall
            .is_some()
            .cmp(&second.first_shortfall.is_some())
            .then_with(|| {
                first
                    .first_below_reserve
                    .is_some()
                    .cmp(&second.first_below_reserve.is_some())
            })
            .then_with(|| second.net_worth.amount.cmp(&first.net_worth.amount))
    });
    Ok(candidates)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CashLadder {
    pub start: NaiveDate,
    pub horizon: NaiveDate,
    pub opening: Vec<Money>,
    pub reserves: Vec<Money>,
    #[serde(default)]
    pub cash_events: Vec<CashEvent>,
    #[serde(default)]
    pub deposits: Vec<DepositTerms>,
    #[serde(default)]
    pub bonds: Vec<BondInput>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ladder {
    pub calendar: Forecast,
    pub locked_deposits: BTreeMap<Currency, Money>,
}

pub fn cash_ladder(input: &CashLadder) -> Result<Ladder, CalculationError> {
    check_horizon(input.start, input.horizon)?;
    if input.deposits.len() + input.bonds.len() > 32 || input.cash_events.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }
    let range = input.start..=input.horizon;
    let mut events = input.cash_events.clone();
    if events.iter().any(|event| !range.contains(&event.date)) {
        return Err(CalculationError::InvalidDate("событие вне горизонта"));
    }
    let mut locked = BTreeMap::<Currency, Decimal>::new();
    for terms in &input.deposits {
        if !range.contains(&terms.start) {
            return Err(CalculationError::InvalidDate(
                "открытие вклада вне горизонта",
            ));
        }
        let value = value_deposit(*terms, input.horizon)?;
        *locked.entry(terms.principal.currency).or_default() += value.locked_value.amount;
        events.push(CashEvent {
            date: terms.start,
            amount: terms.principal,
            direction: Flow::Out,
            label: "Открытие вклада".into(),
        });
        events.extend(value.payouts.into_iter().map(|(date, amount)| CashEvent {
            date,
            amount,
            direction: Flow::In,
            label: "Выплата по вкладу".into(),
        }));
        if events.len() > 4096 {
            return Err(CalculationError::TooManyEvents);
        }
    }
    for bond in &input.bonds {
        if !range.contains(&bond.settlement) {
            return Err(CalculationError::InvalidDate(
                "покупка облигации вне горизонта",
            ));
        }
        events.extend(
            calculate_bond(bond)?
                .cash_events
                .into_iter()
                .filter(|event| range.contains(&event.date)),
        );
        if events.len() > 4096 {
            return Err(CalculationError::TooManyEvents);
        }
    }

    events.extend(input.opening.iter().map(|value| CashEvent {
        date: input.start,
        amount: Money::new(Decimal::ZERO, value.currency),
        direction: Flow::In,
        label: "Начальный остаток".into(),
    }));
    Ok(Ladder {
        calendar: forecast(&input.opening, &input.reserves, &events)?,
        locked_deposits: locked
            .into_iter()
            .map(|(currency, amount)| (currency, Money::new(amount, currency)))
            .collect(),
    })
}
