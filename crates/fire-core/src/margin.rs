use std::collections::BTreeMap;

use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_rate, round_money};
use crate::{CalculationError, Currency, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "by", content = "value", rename_all = "snake_case")]
pub enum Charge {
    AnnualPercent(Decimal),
    FixedPerDay(Money),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Tier {
    pub from_debt: Money,
    pub charge: Charge,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginTariff {
    pub effective_from: NaiveDate,
    pub free_limit: Money,
    pub charge_on_excess: bool,
    pub day_basis: u32,
    pub charge_weekends: bool,
    pub tiers: Vec<Tier>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DebtAt {
    pub date: NaiveDate,
    pub debt: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Collateral {
    pub mark: Money,
    pub haircut_percent: Decimal,
    pub stress_drop_percent: Decimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginInput {
    pub start: NaiveDate,
    pub end: NaiveDate,
    pub currency: Currency,
    pub balances: Vec<DebtAt>,
    pub tariffs: Vec<MarginTariff>,
    #[serde(default)]
    pub collateral: Vec<Collateral>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginDay {
    pub date: NaiveDate,
    pub tariff_from: NaiveDate,
    pub debt: Money,
    pub charged: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MarginResult {
    pub total: Money,
    pub daily: Vec<MarginDay>,
    pub coverage: Option<Money>,
    pub stressed_coverage: Option<Money>,
    pub minimum_coverage: Option<Money>,
    pub minimum_stressed_coverage: Option<Money>,
    pub minimum_coverage_on: Option<NaiveDate>,
}

pub fn calculate_margin(input: &MarginInput) -> Result<MarginResult, CalculationError> {
    let c = input.currency;
    let days = (input.end - input.start).num_days();
    if !(0..=3_660).contains(&days) {
        return Err(CalculationError::InvalidDate("период маржи"));
    }
    if input.balances.is_empty()
        || input.balances.len() > 3661
        || input.tariffs.is_empty()
        || input.tariffs.len() > 3661
        || input.collateral.len() > 1000
    {
        return Err(CalculationError::InvalidTerms(
            "остатки, тарифы и обеспечение",
        ));
    }
    let mut balances = BTreeMap::new();
    for row in &input.balances {
        let amount = row.debt.checked(c, "долг по марже")?;
        if balances.insert(row.date, amount).is_some() {
            return Err(CalculationError::InvalidDate("две версии остатка на дату"));
        }
    }
    let mut tariffs = BTreeMap::new();
    for tariff in &input.tariffs {
        tariff.free_limit.checked(c, "безоплатный лимит")?;
        if !matches!(tariff.day_basis, 360 | 365 | 366) || !(1..=64).contains(&tariff.tiers.len()) {
            return Err(CalculationError::InvalidTerms(
                "календарная база или тарифные ступени",
            ));
        }
        let mut previous = None;
        for tier in &tariff.tiers {
            let from = tier.from_debt.checked(c, "нижняя граница тарифа")?;
            if previous.map_or(!from.is_zero(), |value| from <= value) {
                return Err(CalculationError::InvalidTerms("границы ступеней тарифа"));
            }
            previous = Some(from);
            match tier.charge {
                Charge::AnnualPercent(rate) => check_rate(rate, 200, "ставка маржи")?,
                Charge::FixedPerDay(value) => {
                    value.checked(c, "фиксированная плата")?;
                }
            }
        }
        if tariffs.insert(tariff.effective_from, tariff).is_some() {
            return Err(CalculationError::InvalidDate("две версии тарифа на дату"));
        }
    }
    let mut daily = Vec::new();
    let mut total = Decimal::ZERO;
    for offset in 0..=days {
        let date = input
            .start
            .checked_add_signed(chrono::Duration::days(offset))
            .ok_or(CalculationError::InvalidDate("дата начисления маржи"))?;
        let (_, &debt) =
            balances
                .range(..=date)
                .next_back()
                .ok_or(CalculationError::InvalidDate(
                    "остаток на первый день расчёта",
                ))?;
        let (&tariff_from, &tariff) =
            tariffs
                .range(..=date)
                .next_back()
                .ok_or(CalculationError::InvalidDate(
                    "тариф на первый день расчёта",
                ))?;
        let charged = if debt <= tariff.free_limit.amount
            || (!tariff.charge_weekends && date.weekday().number_from_monday() > 5)
        {
            Decimal::ZERO
        } else {
            let tier = tariff
                .tiers
                .iter()
                .rev()
                .find(|tier| tier.from_debt.amount <= debt)
                .ok_or(CalculationError::InvalidTerms("ступень для суммы долга"))?;
            let base = if tariff.charge_on_excess {
                debt - tariff.free_limit.amount
            } else {
                debt
            };
            match tier.charge {
                Charge::AnnualPercent(rate) => round_money(
                    base * rate / (Decimal::from(tariff.day_basis) * Decimal::ONE_HUNDRED),
                ),
                Charge::FixedPerDay(fee) => fee.amount,
            }
        };
        total += charged;
        daily.push(MarginDay {
            date,
            tariff_from,
            debt: Money::new(debt, c),
            charged: Money::new(charged, c),
        });
    }

    let mut value = Decimal::ZERO;
    let mut stressed = Decimal::ZERO;
    for collateral in &input.collateral {
        let mark = collateral.mark.checked(c, "стоимость обеспечения")?;
        check_rate(collateral.haircut_percent, 100, "дисконт обеспечения")?;
        check_rate(
            collateral.stress_drop_percent,
            100,
            "снижение стоимости обеспечения",
        )?;
        let factor = Decimal::ONE - collateral.haircut_percent / Decimal::ONE_HUNDRED;
        value += mark * factor;
        stressed +=
            mark * factor * (Decimal::ONE - collateral.stress_drop_percent / Decimal::ONE_HUNDRED);
    }
    let outstanding = daily.last().map(|day| day.debt.amount).unwrap_or_default();
    let worst = daily
        .iter()
        .rev()
        .max_by_key(|day| day.debt.amount)
        .filter(|_| !input.collateral.is_empty());
    let amount = |value, debt| {
        (!input.collateral.is_empty()).then_some(Money::new(round_money(value - debt), c))
    };
    Ok(MarginResult {
        total: Money::new(total, c),
        coverage: amount(value, outstanding),
        stressed_coverage: amount(stressed, outstanding),
        minimum_coverage: worst.and_then(|day| amount(value, day.debt.amount)),
        minimum_stressed_coverage: worst.and_then(|day| amount(stressed, day.debt.amount)),
        minimum_coverage_on: worst.map(|day| day.date),
        daily,
    })
}
