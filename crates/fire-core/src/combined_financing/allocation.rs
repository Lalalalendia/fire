use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon};
use crate::{
    CalculationError, Currency, Money, PrepaymentMode, ScheduledLoanPrepayment, dated_loan_schedule,
};

use super::{FundingEventKind, FundingInput, FundingProjection, calculate_combined_financing};

const MAX_TARGETS: usize = 16;
const MAX_DATES: usize = 128;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingAllocationStrategy {
    HighestRate,
    SmallestPayoff,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingBudget {
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingAllocation {
    pub contract_ids: Vec<String>,
    pub strategy: FundingAllocationStrategy,
    pub mode: PrepaymentMode,
    pub budgets: Vec<FundingBudget>,
    /// Reuse only the positive difference between original and revised
    /// regular scheduled payments on the same calendar date and currency.
    pub recycle_through: Option<NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingAllocationPayment {
    pub contract_id: String,
    pub amount: Money,
    pub payoff_before: Money,
    pub annual_percent: Decimal,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingAllocationDay {
    pub date: NaiveDate,
    pub currency: Currency,
    pub explicit_budget: Money,
    pub recycled_budget: Money,
    pub used: Money,
    pub unused: Money,
    pub payments: Vec<FundingAllocationPayment>,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingAllocationResult {
    pub alternative: FundingProjection,
    pub days: Vec<FundingAllocationDay>,
}

struct Candidate {
    index: usize,
    id: String,
    payoff: Decimal,
    rate: Decimal,
}

fn day_candidates(
    input: &FundingInput,
    indexes: &[usize],
    date: NaiveDate,
    currency: Currency,
) -> Result<(Decimal, Vec<Candidate>), CalculationError> {
    let mut regular = Decimal::ZERO;
    let mut candidates = Vec::new();
    for &index in indexes {
        let contract = &input.contracts[index];
        if contract.terms.principal.currency != currency || date <= contract.terms.issued_on {
            continue;
        }
        check_horizon(contract.terms.issued_on, date)?;
        let mut terms = contract.terms.clone();
        terms.as_of = Some(date);
        let schedule = dated_loan_schedule(terms)?;
        regular += schedule
            .payments
            .iter()
            .filter(|row| row.payment.date == date)
            .map(|row| row.payment.payment.amount)
            .sum::<Decimal>();
        // After the ordinary payment on a common debit/accrual date, or
        // on a separate date. Never allocate inside an unsettled interval.
        if schedule.payments.iter().any(|row| {
            row.payment.date != row.accrual_through
                && (row.payment.date.min(row.accrual_through)
                    ..=row.payment.date.max(row.accrual_through))
                    .contains(&date)
        }) {
            continue;
        }
        let payoff = schedule.outstanding_principal.amount + schedule.accrued_interest.amount;
        if payoff.is_zero() {
            continue;
        }
        let rate = contract
            .terms
            .rate_changes
            .iter()
            .filter(|change| change.effective_on <= date)
            .max_by_key(|change| change.effective_on)
            .map_or(contract.terms.annual_percent, |change| {
                change.annual_percent
            });
        candidates.push(Candidate {
            index,
            id: contract.id.clone(),
            payoff,
            rate,
        });
    }
    Ok((regular, candidates))
}

/// Deterministic heuristic, not a proof of globally minimal interest.
/// All hypothetical extra payments must be funded by explicit cash
/// budgets or by an actually freed scheduled amount on the same date.
pub fn calculate_funding_allocation(
    input: &FundingInput,
    request: &FundingAllocation,
) -> Result<FundingAllocationResult, CalculationError> {
    let baseline = calculate_combined_financing(input)?;
    if request.contract_ids.is_empty()
        || request.contract_ids.len() > MAX_TARGETS
        || request.budgets.len() > MAX_DATES
        || (request.budgets.is_empty() && request.recycle_through.is_none())
    {
        return Err(CalculationError::InvalidTerms(
            "бюджет досрочного погашения",
        ));
    }
    let ids: BTreeSet<_> = request.contract_ids.iter().map(String::as_str).collect();
    if ids.len() != request.contract_ids.len() {
        return Err(CalculationError::InvalidTerms(
            "повтор договора распределения",
        ));
    }
    let indexes: Vec<_> = input
        .contracts
        .iter()
        .enumerate()
        .filter_map(|(index, contract)| ids.contains(contract.id.as_str()).then_some(index))
        .collect();
    if indexes.len() != ids.len()
        || indexes.iter().any(|&index| {
            input.contracts[index]
                .terms
                .prepayments
                .iter()
                .any(|event| event.date > input.as_of)
        })
    {
        return Err(CalculationError::InvalidTerms(
            "неизвестный договор или уже заданный будущий досрочный взнос",
        ));
    }
    let currencies: BTreeSet<_> = indexes
        .iter()
        .map(|&index| input.contracts[index].terms.principal.currency)
        .collect();
    let mut budgets = BTreeMap::<(NaiveDate, Currency), Decimal>::new();
    let mut original_regular = BTreeMap::<(NaiveDate, Currency), Decimal>::new();
    for row in &request.budgets {
        check_horizon(input.as_of, row.date)?;
        if row.date <= input.as_of
            || !currencies.contains(&row.amount.currency)
            || row.amount.checked(row.amount.currency, "бюджет")?.is_zero()
            || budgets
                .insert((row.date, row.amount.currency), row.amount.amount)
                .is_some()
        {
            return Err(CalculationError::InvalidTerms(
                "дата, валюта или повтор бюджета",
            ));
        }
    }
    if let Some(through) = request.recycle_through {
        if !(1..=366).contains(&(through - input.as_of).num_days()) {
            return Err(CalculationError::InvalidDate(
                "период перенаправления платежей до 366 дней",
            ));
        }
        for row in baseline.events.iter().filter(|row| {
            row.date > input.as_of
                && row.date <= through
                && row.kind == FundingEventKind::RegularPayment
                && ids.contains(row.contract_id.as_str())
        }) {
            let key = (row.date, row.cash.currency);
            *original_regular.entry(key).or_default() -= row.cash.amount;
            budgets.entry(key).or_default();
        }
    }
    if budgets.len() > MAX_DATES {
        return Err(CalculationError::TooManyEvents);
    }
    let mut next = input.clone();
    let mut days = Vec::new();
    for ((date, currency), explicit) in budgets {
        let money = |amount| Money::new(amount, currency);
        let (regular, mut candidates) = day_candidates(&next, &indexes, date, currency)?;
        let recycled = (original_regular
            .get(&(date, currency))
            .copied()
            .unwrap_or_default()
            - regular)
            .max(Decimal::ZERO);
        let available = explicit + recycled;
        check_amount(available, "общий бюджет досрочного погашения")?;
        if available.is_zero() {
            continue;
        }
        candidates.sort_by(|a, b| {
            let order = match request.strategy {
                FundingAllocationStrategy::HighestRate => {
                    b.rate.cmp(&a.rate).then(a.payoff.cmp(&b.payoff))
                }
                FundingAllocationStrategy::SmallestPayoff => {
                    a.payoff.cmp(&b.payoff).then(b.rate.cmp(&a.rate))
                }
            };
            order.then(a.id.cmp(&b.id))
        });
        let mut unused = available;
        let mut payments = Vec::new();
        for candidate in candidates {
            let amount = unused.min(candidate.payoff);
            if amount.is_zero() {
                break;
            }
            next.contracts[candidate.index]
                .terms
                .prepayments
                .push(ScheduledLoanPrepayment {
                    date,
                    amount: money(amount),
                    mode: request.mode,
                });
            payments.push(FundingAllocationPayment {
                contract_id: candidate.id,
                amount: money(amount),
                payoff_before: money(candidate.payoff),
                annual_percent: candidate.rate,
            });
            unused -= amount;
        }
        days.push(FundingAllocationDay {
            date,
            currency,
            explicit_budget: money(explicit),
            recycled_budget: money(recycled),
            used: money(available - unused),
            unused: money(unused),
            payments,
        });
    }
    let alternative = calculate_combined_financing(&next)?;
    if !baseline
        .events
        .iter()
        .filter(|row| row.date <= input.as_of)
        .eq(alternative
            .events
            .iter()
            .filter(|row| row.date <= input.as_of))
        || baseline
            .contracts
            .iter()
            .zip(&alternative.contracts)
            .any(|(a, b)| {
                a.principal != b.principal
                    || a.accrued_interest != b.accrued_interest
                    || a.annual_percent != b.annual_percent
            })
    {
        return Err(CalculationError::InvalidTerms(
            "изменение исходного состояния при распределении",
        ));
    }
    for day in &days {
        for payment in &day.payments {
            if !alternative.events.iter().any(|row| {
                row.date == day.date
                    && row.contract_id == payment.contract_id
                    && row.kind == FundingEventKind::Prepayment
                    && row.cash.amount == -payment.amount.amount
                    && row.cash.currency == day.currency
            }) {
                return Err(CalculationError::InvalidTerms(
                    "не исполнен расчётный досрочный платёж",
                ));
            }
        }
    }
    Ok(FundingAllocationResult { alternative, days })
}
