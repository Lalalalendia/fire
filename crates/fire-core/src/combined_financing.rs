mod allocation;
mod rates;
mod refinance;
mod schedule;
mod strategy;
mod stress;

use std::collections::{BTreeMap, BTreeSet};

use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{CalculationError, Currency, DatedLoanTerms, Money};

pub use allocation::{
    FundingAllocation, FundingAllocationDay, FundingAllocationPayment, FundingAllocationResult,
    FundingAllocationStrategy, FundingBudget, calculate_funding_allocation,
};
pub use rates::{FundingRate, FundingRateStatus};
pub use refinance::{
    FundingPayoffQuote, FundingRefinance, FundingRefinanceChainResult, FundingRefinanceResult,
    FundingRefinanceStep, FundingRefinanceTarget, FundingSettledContract, FundingSettlement,
    calculate_combined_refinance, calculate_refinance_chain,
};

pub use strategy::{FundingStrategyResult, calculate_funding_strategy};
pub use stress::{
    FundingAssetStress, FundingRateShock, FundingRateStressCurrency,
    calculate_funding_asset_stress, calculate_funding_rate_stress,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingBasis {
    Origination,
    StatementBalance,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingFee {
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingContract {
    pub id: String,
    pub label: String,
    pub basis: FundingBasis,
    pub terms: DatedLoanTerms,
    #[serde(default)]
    pub fees: Vec<FundingFee>,
    /// True only when the caller supplied all relevant fees.
    #[serde(default)]
    pub fees_complete: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingInput {
    pub as_of: NaiveDate,
    pub contracts: Vec<FundingContract>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingEventKind {
    Draw,
    StatementOpening,
    RateChange,
    RegularPayment,
    Prepayment,
    Fee,
    RefinancePayoff,
    RefinanceOpening,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FundingEvent {
    pub date: NaiveDate,
    pub contract_id: String,
    pub kind: FundingEventKind,
    /// Positive to borrower, negative from borrower. Statement opening is not cash.
    pub cash: Money,
    pub principal_change: Money,
    pub interest_paid: Money,
    pub fee: Money,
    pub annual_percent: Option<Decimal>,
    pub scheduled_on: Option<NaiveDate>,
    pub accrual_through: Option<NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingPosition {
    pub id: String,
    pub label: String,
    pub basis: FundingBasis,
    pub start: NaiveDate,
    pub currency: Currency,
    pub starting_principal: Money,
    pub principal: Money,
    pub accrued_interest: Money,
    pub annual_percent: Option<Decimal>,
    pub last_payment: Option<NaiveDate>,
    pub fees_complete: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingDay {
    pub date: NaiveDate,
    pub currency: Currency,
    pub draws: Money,
    pub payments: Money,
    pub principal_paid: Money,
    pub interest_paid: Money,
    pub fees: Money,
    pub internal_principal_paid: Money,
    pub internal_interest_paid: Money,
    pub closing_principal: Money,
    pub weighted_annual_percent: Option<Decimal>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingMonth {
    pub year: i32,
    pub month: u32,
    pub currency: Currency,
    pub draws: Money,
    pub payments: Money,
    pub principal_paid: Money,
    pub interest_paid: Money,
    pub fees: Money,
    pub internal_principal_paid: Money,
    pub internal_interest_paid: Money,
    pub closing_principal: Money,
    pub weighted_annual_percent: Option<Decimal>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingPeriod {
    pub period: String,
    pub currency: Currency,
    pub draws: Money,
    pub payments: Money,
    pub principal_paid: Money,
    pub interest_paid: Money,
    pub fees: Money,
    pub internal_principal_paid: Money,
    pub internal_interest_paid: Money,
    pub closing_principal: Money,
    pub weighted_annual_percent: Option<Decimal>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingTotals {
    pub currency: Currency,
    pub original_draws: Money,
    pub statement_opening_principal: Money,
    pub principal: Money,
    pub accrued_interest: Money,
    pub debt: Money,
    pub weighted_annual_percent: Option<Decimal>,
    pub scheduled_payments: Money,
    pub scheduled_interest: Money,
    pub known_fees: Money,
    pub refinanced_principal: Money,
    pub refinanced_interest: Money,
    pub remaining_payments: Money,
    pub remaining_interest: Money,
    pub remaining_fees: Money,
    pub last_payment: Option<NaiveDate>,
    pub fees_complete: bool,
    pub full_schedule_rate: FundingRate,
    pub remaining_schedule_rate: FundingRate,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingProjection {
    pub calculation_version: &'static str,
    pub basis: &'static str,
    pub as_of: NaiveDate,
    pub contracts: Vec<FundingPosition>,
    pub totals: Vec<FundingTotals>,
    pub events: Vec<FundingEvent>,
    pub days: Vec<FundingDay>,
    pub months: Vec<FundingMonth>,
    pub weeks: Vec<FundingPeriod>,
    pub years: Vec<FundingPeriod>,
}

fn weighted(values: impl Iterator<Item = (Decimal, Decimal)>) -> Option<Decimal> {
    let (principal, numerator) = values
        .fold((Decimal::ZERO, Decimal::ZERO), |(sum, weight), (p, r)| {
            (sum + p, weight + p * r)
        });
    if principal.is_zero() {
        None
    } else {
        Some((numerator / principal).round_dp(8))
    }
}

fn totals(
    currency: Currency,
    as_of: NaiveDate,
    contracts: &[FundingPosition],
    events: &[FundingEvent],
) -> FundingTotals {
    let money = |value| Money::new(value, currency);
    let positions: Vec<_> = contracts
        .iter()
        .filter(|row| row.currency == currency)
        .collect();
    let principal: Decimal = positions.iter().map(|row| row.principal.amount).sum();
    let accrued: Decimal = positions
        .iter()
        .map(|row| row.accrued_interest.amount)
        .sum();
    let mut draws = Decimal::ZERO;
    let mut opening = Decimal::ZERO;
    let mut paid = Decimal::ZERO;
    let mut interest = Decimal::ZERO;
    let mut fees = Decimal::ZERO;
    let mut refinanced_principal = Decimal::ZERO;
    let mut refinanced_interest = Decimal::ZERO;
    let mut remaining = Decimal::ZERO;
    let mut remaining_interest = Decimal::ZERO;
    let mut remaining_fees = Decimal::ZERO;
    let mut flows = BTreeMap::<NaiveDate, Decimal>::new();
    let mut future = BTreeMap::<NaiveDate, Decimal>::new();
    future.insert(as_of, principal + accrued);
    for row in events.iter().filter(|row| row.cash.currency == currency) {
        match row.kind {
            FundingEventKind::Draw => draws += row.cash.amount,
            FundingEventKind::StatementOpening => opening += row.principal_change.amount,
            FundingEventKind::RefinancePayoff => {
                refinanced_principal -= row.principal_change.amount;
                refinanced_interest += row.interest_paid.amount;
            }
            _ => {}
        }
        let payment = (-row.cash.amount).max(Decimal::ZERO);
        paid += payment;
        interest += row.interest_paid.amount;
        fees += row.fee.amount;
        *flows.entry(row.date).or_default() += row.cash.amount;
        if row.date > as_of {
            remaining += payment;
            remaining_interest += row.interest_paid.amount;
            remaining_fees += row.fee.amount;
            *future.entry(row.date).or_default() += row.cash.amount;
        }
    }
    let full = if positions
        .iter()
        .any(|row| row.basis == FundingBasis::StatementBalance)
    {
        FundingRate::unavailable(FundingRateStatus::IncompleteHistory)
    } else {
        rates::effective_rate(&flows)
    };
    FundingTotals {
        currency,
        original_draws: money(draws),
        statement_opening_principal: money(opening),
        principal: money(principal),
        accrued_interest: money(accrued),
        debt: money(principal + accrued),
        weighted_annual_percent: weighted(
            positions
                .iter()
                .filter_map(|row| row.annual_percent.map(|rate| (row.principal.amount, rate))),
        ),
        scheduled_payments: money(paid),
        scheduled_interest: money(interest),
        known_fees: money(fees),
        refinanced_principal: money(refinanced_principal),
        refinanced_interest: money(refinanced_interest),
        remaining_payments: money(remaining),
        remaining_interest: money(remaining_interest),
        remaining_fees: money(remaining_fees),
        last_payment: positions.iter().filter_map(|row| row.last_payment).max(),
        fees_complete: positions.iter().all(|row| row.fees_complete),
        full_schedule_rate: full,
        remaining_schedule_rate: rates::effective_rate(&future),
    }
}

fn day_rows(
    events: &[FundingEvent],
    as_of: NaiveDate,
    currencies: &BTreeSet<Currency>,
) -> Vec<FundingDay> {
    let mut dates = BTreeMap::<(NaiveDate, Currency), Vec<&FundingEvent>>::new();
    for row in events {
        dates
            .entry((row.date, row.cash.currency))
            .or_default()
            .push(row);
    }
    for &currency in currencies {
        dates.entry((as_of, currency)).or_default();
    }
    let mut state = BTreeMap::<(Currency, &str), (Decimal, Decimal)>::new();
    let mut result = Vec::with_capacity(dates.len());
    for ((date, currency), rows) in dates {
        let money = |amount| Money::new(amount, currency);
        let mut draws = Decimal::ZERO;
        let mut payments = Decimal::ZERO;
        let mut principal_paid = Decimal::ZERO;
        let mut interest_paid = Decimal::ZERO;
        let mut fees = Decimal::ZERO;
        let mut internal_principal = Decimal::ZERO;
        let mut internal_interest = Decimal::ZERO;
        for row in rows {
            let position = state
                .entry((currency, row.contract_id.as_str()))
                .or_default();
            position.0 += row.principal_change.amount;
            if let Some(rate) = row.annual_percent {
                position.1 = rate;
            }
            draws += row.cash.amount.max(Decimal::ZERO);
            payments += (-row.cash.amount).max(Decimal::ZERO);
            if row.kind == FundingEventKind::RefinancePayoff {
                internal_principal -= row.principal_change.amount;
                internal_interest += row.interest_paid.amount;
            } else {
                principal_paid += (-row.principal_change.amount).max(Decimal::ZERO);
                interest_paid += row.interest_paid.amount;
            }
            fees += row.fee.amount;
        }
        let positions = || {
            state
                .iter()
                .filter(|((c, _), _)| *c == currency)
                .map(|(_, p)| *p)
        };
        result.push(FundingDay {
            date,
            currency,
            draws: money(draws),
            payments: money(payments),
            principal_paid: money(principal_paid),
            interest_paid: money(interest_paid),
            fees: money(fees),
            internal_principal_paid: money(internal_principal),
            internal_interest_paid: money(internal_interest),
            closing_principal: money(positions().map(|p| p.0).sum()),
            weighted_annual_percent: weighted(positions()),
        });
    }
    result
}

fn month_rows(days: &[FundingDay]) -> Vec<FundingMonth> {
    let mut months = BTreeMap::new();
    for day in days {
        let key = (day.date.year(), day.date.month(), day.currency);
        let zero = Money::new(Decimal::ZERO, day.currency);
        let row = months.entry(key).or_insert(FundingMonth {
            year: key.0,
            month: key.1,
            currency: key.2,
            draws: zero,
            payments: zero,
            principal_paid: zero,
            interest_paid: zero,
            fees: zero,
            internal_principal_paid: zero,
            internal_interest_paid: zero,
            closing_principal: zero,
            weighted_annual_percent: None,
        });
        row.draws.amount += day.draws.amount;
        row.payments.amount += day.payments.amount;
        row.principal_paid.amount += day.principal_paid.amount;
        row.interest_paid.amount += day.interest_paid.amount;
        row.fees.amount += day.fees.amount;
        row.internal_principal_paid.amount += day.internal_principal_paid.amount;
        row.internal_interest_paid.amount += day.internal_interest_paid.amount;
        row.closing_principal = day.closing_principal;
        row.weighted_annual_percent = day.weighted_annual_percent;
    }
    months.into_values().collect()
}

fn period_rows(days: &[FundingDay], weekly: bool) -> Vec<FundingPeriod> {
    let mut periods = BTreeMap::new();
    for day in days {
        let period = if weekly {
            let week = day.date.iso_week();
            format!("{:04}-W{:02}", week.year(), week.week())
        } else {
            format!("{:04}", day.date.year())
        };
        let zero = Money::new(Decimal::ZERO, day.currency);
        let row = periods
            .entry((period.clone(), day.currency))
            .or_insert(FundingPeriod {
                period,
                currency: day.currency,
                draws: zero,
                payments: zero,
                principal_paid: zero,
                interest_paid: zero,
                fees: zero,
                internal_principal_paid: zero,
                internal_interest_paid: zero,
                closing_principal: zero,
                weighted_annual_percent: None,
            });
        row.draws.amount += day.draws.amount;
        row.payments.amount += day.payments.amount;
        row.principal_paid.amount += day.principal_paid.amount;
        row.interest_paid.amount += day.interest_paid.amount;
        row.fees.amount += day.fees.amount;
        row.internal_principal_paid.amount += day.internal_principal_paid.amount;
        row.internal_interest_paid.amount += day.internal_interest_paid.amount;
        row.closing_principal = day.closing_principal;
        row.weighted_annual_percent = day.weighted_annual_percent;
    }
    periods.into_values().collect()
}

/// Combines contractual projections only. Does not create a new liability,
/// infer paid historical installments, or modify any source contract.
pub fn calculate_combined_financing(
    input: &FundingInput,
) -> Result<FundingProjection, CalculationError> {
    if input.contracts.is_empty() || input.contracts.len() > 32 {
        return Err(CalculationError::InvalidTerms(
            "число договоров финансирования",
        ));
    }
    let mut ids = BTreeSet::new();
    let mut contracts = Vec::new();
    let mut events = Vec::new();
    for contract in &input.contracts {
        if contract.id.trim().is_empty()
            || contract.id.len() > 128
            || contract.label.trim().is_empty()
            || contract.label.chars().count() > 120
            || !ids.insert(contract.id.as_str())
        {
            return Err(CalculationError::InvalidTerms(
                "идентификатор договора финансирования",
            ));
        }
        let (position, rows) = schedule::project(contract, input.as_of)?;
        contracts.push(position);
        events.extend(rows);
    }
    Ok(assemble(input.as_of, contracts, events))
}

fn assemble(
    as_of: NaiveDate,
    mut contracts: Vec<FundingPosition>,
    mut events: Vec<FundingEvent>,
) -> FundingProjection {
    let currencies: BTreeSet<_> = contracts.iter().map(|position| position.currency).collect();
    contracts.sort_by(|a, b| a.id.cmp(&b.id));
    events.sort_by(|a, b| (a.date, &a.contract_id, a.kind).cmp(&(b.date, &b.contract_id, b.kind)));
    let totals = currencies
        .iter()
        .map(|&currency| totals(currency, as_of, &contracts, &events))
        .collect();
    let days = day_rows(&events, as_of, &currencies);
    let months = month_rows(&days);
    let weeks = period_rows(&days, true);
    let years = period_rows(&days, false);
    FundingProjection {
        calculation_version: "cfin-dated-v2",
        basis: "contractual_projection_not_actual_payments",
        as_of,
        contracts,
        totals,
        events,
        days,
        months,
        weeks,
        years,
    }
}
