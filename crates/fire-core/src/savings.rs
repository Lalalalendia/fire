//! Daily opening-balance savings projection, with calendar-month settlement.
//! This is a calculation only: it neither owns a ledger balance nor records payment.
use std::collections::BTreeSet;

use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon, check_rate};
use crate::{CalculationError, Flow, InterestDayCount, Money};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SavingsPayment {
    MonthlyPayout,
    #[default]
    MonthlyCapitalization,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct SavingsMovement {
    /// Movement during this day; the resulting closing balance earns from tomorrow.
    pub date: NaiveDate,
    pub direction: Flow,
    pub amount: Money,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct SavingsRateChange {
    /// The new rate applies to accrual on this date.
    pub effective_on: NaiveDate,
    pub annual_percent: Decimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SavingsInput {
    /// Opening balance at the end of balance_on, with no pending interest.
    pub balance_on: NaiveDate,
    /// Inclusive accrual / projection end.
    pub through: NaiveDate,
    pub opening: Money,
    pub annual_percent: Decimal,
    #[serde(default)]
    pub rate_changes: Vec<SavingsRateChange>,
    #[serde(default)]
    pub movements: Vec<SavingsMovement>,
    #[serde(default)]
    pub payment: SavingsPayment,
    #[serde(default)]
    pub day_count: InterestDayCount,
    /// A day below this balance earns zero interest.
    pub minimum_balance: Option<Money>,
    /// Interest accrues on at most this amount, if specified.
    pub maximum_eligible: Option<Money>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SavingsCredit {
    pub date: NaiveDate,
    pub interest: Money,
    pub capitalized: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SavingsValue {
    pub calculation_version: &'static str,
    pub through: NaiveDate,
    pub balance: Money,
    pub credited_interest: Money,
    pub pending_interest: Money,
    pub credits: Vec<SavingsCredit>,
}

/// The first accrual day is balance_on + 1. Interest is evaluated on the
/// previous close, rate and calendar basis of the accrual day. Movements
/// occur in input order within a day, before any month-end credit. Accrual
/// is rounded once per calendar month; a partial month's rounded amount is
/// informational only. No maturity, early closure or minimum-month model.
pub fn calculate_savings(input: &SavingsInput) -> Result<SavingsValue, CalculationError> {
    calculate(input, None, &BTreeSet::new())
}

/// Use recorded closing balances through actual_through. Interest expected
/// during that period is calculated but never posted or capitalized again.
/// Future month-end credits remain hypothetical; the unrounded current
/// month's accrual is carried over across the fact/projection boundary.
pub fn calculate_savings_from_ledger(
    input: &SavingsInput,
    actual_through: NaiveDate,
) -> Result<SavingsValue, CalculationError> {
    calculate_savings_with_plans(input, actual_through, &BTreeSet::new())
}

/// Plans are already included in movements. For payout dates covered by a
/// manual plan, keep the computed interest visible but do not add it again.
pub fn calculate_savings_with_plans(
    input: &SavingsInput,
    actual_through: NaiveDate,
    manual_payout_dates: &BTreeSet<NaiveDate>,
) -> Result<SavingsValue, CalculationError> {
    if actual_through < input.balance_on || actual_through > input.through {
        return Err(CalculationError::InvalidDate("граница факта и прогноза"));
    }
    calculate(input, Some(actual_through), manual_payout_dates)
}

fn calculate(
    input: &SavingsInput,
    actual_through: Option<NaiveDate>,
    manual_payout_dates: &BTreeSet<NaiveDate>,
) -> Result<SavingsValue, CalculationError> {
    let c = input.opening.currency;
    let money = |amount| Money::new(amount, c);
    let mut balance = input.opening.checked(c, "исходный остаток")?;
    check_horizon(input.balance_on, input.through)?;
    check_rate(input.annual_percent, 100, "ставка накопительного счёта")?;
    if input.movements.len() > 4096 || input.rate_changes.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }
    let minimum = input
        .minimum_balance
        .map(|value| value.checked(c, "минимальный остаток"))
        .transpose()?
        .unwrap_or_default();
    let maximum = input
        .maximum_eligible
        .map(|value| value.checked(c, "предел начисления"))
        .transpose()?;
    if maximum.is_some_and(|cap| cap < minimum || cap.is_zero()) {
        return Err(CalculationError::InvalidTerms("предел начисления"));
    }

    let mut changes = input.rate_changes.clone();
    changes.sort_unstable_by_key(|row| row.effective_on);
    let mut previous = input.balance_on;
    for change in &changes {
        if change.effective_on <= previous || change.effective_on > input.through {
            return Err(CalculationError::InvalidDate("даты изменения ставки"));
        }
        check_rate(change.annual_percent, 100, "ставка накопительного счёта")?;
        previous = change.effective_on;
    }
    let mut movements = input.movements.clone();
    movements.sort_by_key(|row| row.date);
    for movement in &movements {
        if movement.date <= input.balance_on || movement.date > input.through {
            return Err(CalculationError::InvalidDate("дата движения"));
        }
        movement.amount.checked(c, "сумма движения")?;
    }

    let zero = input
        .day_count
        .factor(Decimal::ZERO, input.balance_on, input.balance_on)
        .weighted(Decimal::ZERO);
    let mut accrued = zero;
    let mut credited = Decimal::ZERO;
    let mut rate = input.annual_percent;
    let mut day = input.balance_on;
    let mut changes = changes.into_iter().peekable();
    let mut movements = movements.into_iter().peekable();
    let mut credits = Vec::new();
    while day < input.through {
        let next = day
            .succ_opt()
            .ok_or(CalculationError::InvalidDate("день начисления"))?;
        if let Some(change) = changes.next_if(|change| change.effective_on == next) {
            rate = change.annual_percent;
        }
        let eligible = if balance < minimum {
            Decimal::ZERO
        } else {
            maximum.map_or(balance, |cap| balance.min(cap))
        };
        accrued = accrued.add(input.day_count.factor(rate, day, next).weighted(eligible));
        while let Some(movement) = movements.next_if(|row| row.date == next) {
            balance = match movement.direction {
                Flow::In => balance + movement.amount.amount,
                Flow::Out => balance - movement.amount.amount,
            };
            check_amount(balance, "остаток после движения")?;
        }
        day = next;
        if day
            .succ_opt()
            .is_none_or(|next| next.month() != day.month())
        {
            let interest = accrued.rounded();
            credited += interest;
            check_amount(credited, "выплаченные проценты")?;
            let capitalized = input.payment == SavingsPayment::MonthlyCapitalization
                && actual_through.is_none_or(|through| day > through)
                && !manual_payout_dates.contains(&day);
            if capitalized {
                balance += interest;
                check_amount(balance, "остаток после начисления")?;
            }
            credits.push(SavingsCredit {
                date: day,
                interest: money(interest),
                capitalized,
            });
            accrued = zero;
        }
    }
    let pending = accrued.rounded();
    check_amount(credited + pending, "накопленные проценты")?;
    Ok(SavingsValue {
        calculation_version: if actual_through.is_some() {
            "daily-savings-ledger-v1"
        } else {
            "daily-savings-v1"
        },
        through: input.through,
        balance: money(balance),
        credited_interest: money(credited),
        pending_interest: money(pending),
        credits,
    })
}
