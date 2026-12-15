use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{
    CalculationError, Collateral, Currency, DebtAt, MarginInput, MarginTariff, Money,
    calculate_margin,
};

/// All movements are prospective. The opening position is the confirmed
/// end-of-day position; new accrual starts the next calendar day.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MarginScenarioInput {
    pub as_of: NaiveDate,
    pub through: NaiveDate,
    pub opening_principal: Money,
    pub opening_unpaid_fees: Money,
    pub baseline: MarginScenarioPath,
    pub alternative: MarginScenarioPath,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MarginScenarioPath {
    pub tariffs: Vec<MarginTariff>,
    #[serde(default)]
    pub movements: Vec<MarginScenarioMovement>,
    #[serde(default)]
    pub closing_collateral: Vec<Collateral>,
}

/// Start-of-day principal movements, then daily accrual, then fee settlement.
/// Capitalized fees increase debt but never constitute a cash receipt.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MarginScenarioMovement {
    pub date: NaiveDate,
    pub draw: Money,
    pub repay_principal: Money,
    pub pay_fees: Money,
    pub capitalize_fees: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginScenarioDay {
    pub date: NaiveDate,
    pub charged: Money,
    pub principal: Money,
    pub unpaid_fees: Money,
    pub broker_cash_delta: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginScenarioProjection {
    pub days: Vec<MarginScenarioDay>,
    pub closing_principal: Money,
    pub closing_unpaid_fees: Money,
    pub accrued_fees: Money,
    pub broker_cash_delta: Money,
    pub coverage_after_fees: Option<Money>,
    pub stressed_coverage_after_fees: Option<Money>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginScenarioComparison {
    pub baseline: MarginScenarioProjection,
    pub alternative: MarginScenarioProjection,
    pub debt_delta: Money,
    pub broker_cash_delta: Money,
    pub accrued_fees_delta: Money,
    /// Incremental effect of margin funding alone; excludes portfolio marks.
    pub funding_capital_delta: Money,
}

fn index_movements<'a>(
    input: &MarginScenarioInput,
    path: &'a MarginScenarioPath,
) -> Result<BTreeMap<NaiveDate, &'a MarginScenarioMovement>, CalculationError> {
    let mut movements = BTreeMap::new();
    if path.movements.len() > 366 {
        return Err(CalculationError::TooManyEvents);
    }
    for row in &path.movements {
        if row.date <= input.as_of
            || row.date > input.through
            || movements.insert(row.date, row).is_some()
        {
            return Err(CalculationError::InvalidDate("движения маржи"));
        }
    }
    Ok(movements)
}

fn index_tariffs(
    start: NaiveDate,
    through: NaiveDate,
    tariffs: &[MarginTariff],
) -> Result<BTreeMap<NaiveDate, &MarginTariff>, CalculationError> {
    if tariffs.is_empty() || tariffs.len() > 64 {
        return Err(CalculationError::InvalidTerms("тарифы сценария маржи"));
    }
    let mut versions = BTreeMap::new();
    for tariff in tariffs {
        if tariff.effective_from > through
            || versions.insert(tariff.effective_from, tariff).is_some()
        {
            return Err(CalculationError::InvalidDate("тарифы сценария маржи"));
        }
    }
    // Require one active opening tariff, then only future tariff versions.
    if versions.range(..=start).count() != 1 {
        return Err(CalculationError::InvalidDate("начальный тариф маржи"));
    }
    Ok(versions)
}

fn project(
    input: &MarginScenarioInput,
    path: &MarginScenarioPath,
    start: NaiveDate,
    currency: Currency,
) -> Result<MarginScenarioProjection, CalculationError> {
    let money = |amount| Money::new(amount, currency);
    let mut principal = input.opening_principal.checked(currency, "долг по марже")?;
    let mut unpaid = input
        .opening_unpaid_fees
        .checked(currency, "неоплаченные проценты маржи")?;
    let movements = index_movements(input, path)?;
    let tariffs = index_tariffs(start, input.through, &path.tariffs)?;
    let mut days = Vec::new();
    let mut accrued = Decimal::ZERO;
    let mut cash = Decimal::ZERO;
    let mut date = start;
    let (coverage, stressed) = loop {
        let movement = movements.get(&date);
        let mut delta = Decimal::ZERO;
        let mut pay = Decimal::ZERO;
        let mut capitalize = Decimal::ZERO;
        if let Some(row) = movement {
            let draw = row.draw.checked(currency, "выборка маржи")?;
            let repay = row.repay_principal.checked(currency, "погашение маржи")?;
            pay = row.pay_fees.checked(currency, "оплата процентов маржи")?;
            capitalize = row
                .capitalize_fees
                .checked(currency, "капитализация процентов маржи")?;
            principal += draw - repay;
            money(principal).checked(currency, "остаток маржи")?;
            delta = draw - repay - pay;
        }
        let tariff = tariffs
            .range(..=date)
            .next_back()
            .ok_or(CalculationError::InvalidDate("тариф на день начисления"))?;
        let result = calculate_margin(&MarginInput {
            start: date,
            end: date,
            currency,
            balances: vec![DebtAt {
                date,
                debt: money(principal),
            }],
            tariffs: vec![(*tariff.1).clone()],
            collateral: if date == input.through {
                path.closing_collateral.clone()
            } else {
                Vec::new()
            },
        })?;
        let charge = result.total.amount;
        accrued += charge;
        unpaid += charge - pay - capitalize;
        money(unpaid).checked(currency, "остаток неоплаченных процентов")?;
        principal += capitalize;
        money(principal).checked(currency, "остаток маржи")?;
        cash += delta;
        days.push(MarginScenarioDay {
            date,
            charged: money(charge),
            principal: money(principal),
            unpaid_fees: money(unpaid),
            broker_cash_delta: money(delta),
        });
        if date == input.through {
            // The tariff calculator measured coverage before capitalization.
            // Deduct capitalized and still-unpaid fees exactly once.
            break (
                result
                    .coverage
                    .map(|value| money(value.amount - capitalize - unpaid)),
                result
                    .stressed_coverage
                    .map(|value| money(value.amount - capitalize - unpaid)),
            );
        }
        date = date
            .succ_opt()
            .ok_or(CalculationError::InvalidDate("день начисления маржи"))?;
    };
    Ok(MarginScenarioProjection {
        days,
        closing_principal: money(principal),
        closing_unpaid_fees: money(unpaid),
        accrued_fees: money(accrued),
        broker_cash_delta: money(cash),
        coverage_after_fees: coverage,
        stressed_coverage_after_fees: stressed,
    })
}

pub fn compare_margin_scenarios(
    input: &MarginScenarioInput,
) -> Result<MarginScenarioComparison, CalculationError> {
    if !(1..=366).contains(&(input.through - input.as_of).num_days()) {
        return Err(CalculationError::InvalidDate("горизонт сценария маржи"));
    }
    let currency = input.opening_principal.currency;
    let money = |amount| Money::new(amount, currency);
    let start = input
        .as_of
        .succ_opt()
        .ok_or(CalculationError::InvalidDate("начало сценария маржи"))?;
    let baseline = project(input, &input.baseline, start, currency)?;
    let alternative = project(input, &input.alternative, start, currency)?;
    let debt = |row: &MarginScenarioProjection| {
        row.closing_principal.amount + row.closing_unpaid_fees.amount
    };
    let debt_delta = debt(&alternative) - debt(&baseline);
    let cash_delta = alternative.broker_cash_delta.amount - baseline.broker_cash_delta.amount;
    let fee_delta = alternative.accrued_fees.amount - baseline.accrued_fees.amount;
    Ok(MarginScenarioComparison {
        baseline,
        alternative,
        debt_delta: money(debt_delta),
        broker_cash_delta: money(cash_delta),
        accrued_fees_delta: money(fee_delta),
        funding_capital_delta: money(cash_delta - debt_delta),
    })
}
