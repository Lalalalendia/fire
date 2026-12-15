use std::collections::{BTreeMap, BTreeSet};

use chrono::{Days, NaiveDate};
use fire_core::{CashEvent, Currency, Flow, Money, forecast};
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, data::Plan};

#[derive(Serialize)]
pub(super) struct Account {
    pub id: Uuid,
    pub label: String,
    pub opening: Money,
}

#[derive(Serialize)]
pub(super) struct Transfer {
    pub id: Uuid,
    pub from_account_id: Uuid,
    pub to_account_id: Uuid,
    pub date: NaiveDate,
    pub amount: Money,
    pub label: String,
}

#[derive(Serialize)]
struct Position {
    opening: Money,
    closing: Money,
    minimum: Money,
    reserve: Money,
    first_shortfall: Option<NaiveDate>,
    first_below_reserve: Option<NaiveDate>,
}

#[derive(Serialize)]
struct Pair {
    expected: Position,
    without_inflows: Position,
}

#[derive(Serialize)]
struct AccountResult {
    id: Uuid,
    label: String,
    result: Pair,
}

#[derive(Serialize)]
struct Day {
    date: NaiveDate,
    currency: Currency,
    outflows: Money,
    expected_inflows: Money,
    expected_closing: Money,
    without_inflows_closing: Money,
    expected_lowest: Money,
    without_inflows_lowest: Money,
}

#[derive(Serialize)]
pub(super) struct Projection {
    accounts: Vec<AccountResult>,
    currencies: Vec<Pair>,
    days: Vec<Day>,
}

fn event(date: NaiveDate, value: Money, label: String) -> CashEvent {
    CashEvent {
        date,
        direction: if value.amount.is_sign_negative() {
            Flow::Out
        } else {
            Flow::In
        },
        amount: Money::new(value.amount.abs(), value.currency),
        label,
    }
}

fn position(opening: Money, reserve: Money, result: &fire_core::Forecast) -> Position {
    let currency = opening.currency;
    Position {
        opening,
        closing: result.closing[&currency],
        minimum: result.minimum[&currency],
        reserve,
        first_shortfall: result.first_shortfall.get(&currency).copied(),
        first_below_reserve: result.first_below_reserve.get(&currency).copied(),
    }
}

fn calculate(
    opening: &[Money],
    reserves: &[Money],
    events: &[CashEvent],
    transfers: &[CashEvent],
    date: NaiveDate,
) -> Result<(fire_core::Forecast, fire_core::Forecast), ApiError> {
    let mut expected = events.to_vec();
    let mut downside: Vec<_> = events
        .iter()
        .filter(|event| event.direction == Flow::Out)
        .cloned()
        .collect();
    expected.extend_from_slice(transfers);
    downside.extend_from_slice(transfers);
    // Seed every opening currency, including a zero balance, to detect an
    // opening deficit even on a day without scheduled movements.
    for value in opening {
        let seed = event(
            date,
            Money::new(Decimal::ZERO, value.currency),
            "Начальный остаток".into(),
        );
        expected.push(seed.clone());
        downside.push(seed);
    }
    let calculate = |events: &[CashEvent]| {
        forecast(opening, reserves, events).map_err(|error| ApiError::Bad(error.to_string()))
    };
    // Do not change the order within a day: the core checks outflows before
    // inflows. Both scenarios must share exactly the same obligations.
    Ok((calculate(&expected)?, calculate(&downside)?))
}

pub(super) fn project(
    accounts: &[Account],
    plans: &[Plan],
    reserves: &BTreeMap<Currency, Decimal>,
    date: NaiveDate,
) -> Result<Projection, ApiError> {
    project_with_transfers(accounts, plans, reserves, date, &[])
}

pub(super) fn project_with_transfers(
    accounts: &[Account],
    plans: &[Plan],
    reserves: &BTreeMap<Currency, Decimal>,
    date: NaiveDate,
    transfers: &[Transfer],
) -> Result<Projection, ApiError> {
    let mut transfer_events = BTreeMap::<Uuid, Vec<CashEvent>>::new();
    for transfer in transfers {
        transfer_events
            .entry(transfer.from_account_id)
            .or_default()
            .push(event(
                transfer.date,
                Money::new(-transfer.amount.amount, transfer.amount.currency),
                transfer.label.clone(),
            ));
        transfer_events
            .entry(transfer.to_account_id)
            .or_default()
            .push(event(
                transfer.date,
                transfer.amount,
                transfer.label.clone(),
            ));
    }
    let mut events = BTreeMap::<Uuid, Vec<CashEvent>>::new();
    for plan in plans {
        // Delinquent receipts are not assumed collected. Due/overdue
        // obligations are payable at the opening date.
        if plan.remaining.is_zero() || (plan.due_on < date && plan.amount.is_sign_positive()) {
            continue;
        }
        let signed = if plan.amount.is_sign_negative() {
            -plan.remaining
        } else {
            plan.remaining
        };
        events.entry(plan.account_id).or_default().push(event(
            plan.due_on.max(date),
            Money::new(signed, plan.currency),
            plan.label.clone(),
        ));
    }
    let mut opening = BTreeMap::<Currency, Decimal>::new();
    let mut all_events = Vec::new();
    let mut rows = Vec::new();
    for account in accounts {
        let currency = account.opening.currency;
        let movements = events.remove(&account.id).unwrap_or_default();
        let internal = transfer_events.remove(&account.id).unwrap_or_default();
        if movements
            .iter()
            .chain(&internal)
            .any(|movement| movement.amount.currency != currency)
        {
            return Err(ApiError::Internal);
        }
        *opening.entry(currency).or_default() += account.opening.amount;
        all_events.extend(movements.iter().cloned());
        let (expected, downside) = calculate(&[account.opening], &[], &movements, &internal, date)?;
        let zero = Money::new(Decimal::ZERO, currency);
        rows.push(AccountResult {
            id: account.id,
            label: account.label.clone(),
            result: Pair {
                expected: position(account.opening, zero, &expected),
                without_inflows: position(account.opening, zero, &downside),
            },
        });
    }
    if !events.is_empty() || !transfer_events.is_empty() {
        return Err(ApiError::Internal);
    }
    for currency in reserves.keys() {
        opening.entry(*currency).or_default();
    }
    let opening: Vec<_> = opening
        .into_iter()
        .map(|(currency, amount)| Money::new(amount, currency))
        .collect();
    let reserves: Vec<_> = reserves
        .iter()
        .map(|(&currency, &amount)| Money::new(amount, currency))
        .collect();
    let (expected, downside) = calculate(&opening, &reserves, &all_events, &[], date)?;
    let currencies = opening
        .iter()
        .map(|&value| {
            let reserve = reserves
                .iter()
                .find(|reserve| reserve.currency == value.currency)
                .copied()
                .unwrap_or(Money::new(Decimal::ZERO, value.currency));
            Pair {
                expected: position(value, reserve, &expected),
                without_inflows: position(value, reserve, &downside),
            }
        })
        .collect();
    let mut downside_days = BTreeMap::new();
    for day in downside.days {
        downside_days.insert((day.date, day.currency), day);
    }
    let mut previous: BTreeMap<_, _> = opening
        .iter()
        .map(|value| (value.currency, *value))
        .collect();
    let mut days = Vec::new();
    for day in expected.days {
        let currency = day.currency;
        let prior = previous.get_mut(&currency).ok_or(ApiError::Internal)?;
        let (low, close) = if let Some(other) = downside_days.remove(&(day.date, currency)) {
            (other.lowest, other.closing)
        } else {
            (*prior, *prior)
        };
        *prior = close;
        let sum = |direction| {
            Money::new(
                day.events
                    .iter()
                    .filter(|event| event.direction == direction)
                    .map(|event| event.amount.amount)
                    .sum(),
                currency,
            )
        };
        days.push(Day {
            date: day.date,
            currency,
            outflows: sum(Flow::Out),
            expected_inflows: sum(Flow::In),
            expected_closing: day.closing,
            without_inflows_closing: close,
            expected_lowest: day.lowest,
            without_inflows_lowest: low,
        });
    }
    Ok(Projection {
        accounts: rows,
        currencies,
        days,
    })
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StressCase {
    label: String,
    #[serde(default)]
    receipt_plan_ids: Vec<Uuid>,
    #[serde(default)]
    expense_plan_ids: Vec<Uuid>,
    #[serde(default)]
    receipt_cut_bps: u32,
    #[serde(default)]
    receipt_delay_days: u64,
    #[serde(default)]
    expense_increase_bps: u32,
}

#[derive(Default)]
struct StressEffect {
    lost_receipts: Decimal,
    deferred_receipts: Decimal,
    extra_expenses: Decimal,
}

fn stress_amount(amount: Decimal, bps: u32) -> Decimal {
    (amount * Decimal::from(bps) / Decimal::from(10_000))
        .round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero)
}

fn stress_case(
    case: &StressCase,
    accounts: &[Account],
    plans: &[Plan],
    reserves: &BTreeMap<Currency, Decimal>,
    date: NaiveDate,
    through: NaiveDate,
    transfers: &[Transfer],
) -> Result<Value, ApiError> {
    let bad = |message: &str| ApiError::Bad(message.into());
    let mut ids = BTreeSet::new();
    if case.label.trim().is_empty()
        || case.label.chars().count() > 120
        || case.receipt_cut_bps > 10_000
        || case.expense_increase_bps > 10_000
        || case.receipt_delay_days > 366
        || case.receipt_plan_ids.len() + case.expense_plan_ids.len() > 400
        || case
            .receipt_plan_ids
            .iter()
            .chain(&case.expense_plan_ids)
            .any(|id| !ids.insert(*id))
        || (case.receipt_plan_ids.is_empty() && case.expense_plan_ids.is_empty())
    {
        return Err(bad("Проверьте параметры стресс-теста и выбранные планы."));
    }
    let receipts: BTreeSet<_> = case.receipt_plan_ids.iter().copied().collect();
    let expenses: BTreeSet<_> = case.expense_plan_ids.iter().copied().collect();
    let mut seen = BTreeSet::new();
    let mut effects = BTreeMap::<Currency, StressEffect>::new();
    let mut stressed = Vec::new();
    for original in plans {
        let mut plan = original.clone();
        if receipts.contains(&plan.id) {
            if !plan.amount.is_sign_positive() || plan.due_on < date || plan.remaining.is_zero() {
                return Err(bad(
                    "Выберите неполученные поступления в пределах прогноза.",
                ));
            }
            seen.insert(plan.id);
            let effect = effects.entry(plan.currency).or_default();
            let lost = stress_amount(plan.remaining, case.receipt_cut_bps);
            plan.remaining -= lost;
            effect.lost_receipts += lost;
            plan.due_on = plan
                .due_on
                .checked_add_days(Days::new(case.receipt_delay_days))
                .ok_or_else(|| bad("Дата переноса поступления недопустима."))?;
            plan.amount = plan.remaining;
            if plan.due_on > through {
                effect.deferred_receipts += plan.remaining;
                continue;
            }
        } else if expenses.contains(&plan.id) {
            if !plan.amount.is_sign_negative() || plan.remaining.is_zero() {
                return Err(bad("Выберите неисполненные расходные планы."));
            }
            seen.insert(plan.id);
            let extra = stress_amount(plan.remaining, case.expense_increase_bps);
            effects.entry(plan.currency).or_default().extra_expenses += extra;
            plan.remaining += extra;
            plan.amount = -plan.remaining;
        }
        stressed.push(plan);
    }
    if seen != ids {
        return Err(bad(
            "План отсутствует в выбранном варианте или уже заменён.",
        ));
    }
    let projection = project_with_transfers(accounts, &stressed, reserves, date, transfers)?;
    let effects: Vec<_> = effects.into_iter().map(|(currency, row)| {
        let money = |value| Money::new(value, currency);
        json!({"currency":currency,"lost_receipts":money(row.lost_receipts),
            "deferred_receipts":money(row.deferred_receipts),"extra_expenses":money(row.extra_expenses),
            "closing_cash_delta":money(-row.lost_receipts-row.deferred_receipts-row.extra_expenses)})
    }).collect();
    Ok(
        json!({"assumptions":case,"projection":projection,"cash_effects":effects,
        "basis":"cash_sensitivity_only","contract_effects":false}),
    )
}

pub(super) fn stress(
    cases: &[StressCase],
    accounts: &[Account],
    plans: &[Plan],
    reserves: &BTreeMap<Currency, Decimal>,
    date: NaiveDate,
    through: NaiveDate,
    transfers: &[Transfer],
) -> Result<Vec<Value>, ApiError> {
    if cases.len() > 5 {
        return Err(ApiError::Bad("Не более пяти стресс-вариантов.".into()));
    }
    cases
        .iter()
        .map(|case| stress_case(case, accounts, plans, reserves, date, through, transfers))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_day_payment_precedes_receipt_and_accounts_do_not_cover_each_other() {
        let date = NaiveDate::from_ymd_opt(2026, 1, 10).unwrap();
        let money = |amount| Money::new(Decimal::from(amount), Currency::Rub);
        let id = Uuid::from_u128(1);
        let accounts = [
            Account {
                id,
                label: "A".into(),
                opening: money(100),
            },
            Account {
                id: Uuid::from_u128(2),
                label: "B".into(),
                opening: money(1000),
            },
        ];
        let plan = |amount: i64| Plan {
            id: Uuid::new_v4(),
            account_id: id,
            label: "Payment".into(),
            due_on: date,
            currency: Currency::Rub,
            amount: Decimal::from(amount),
            remaining: Decimal::from(amount.abs()),
        };
        let report = project(&accounts, &[plan(200), plan(-150)], &BTreeMap::new(), date).unwrap();
        let first = &report.accounts[0].result;
        assert_eq!(first.expected.minimum, money(-50));
        assert_eq!(first.expected.closing, money(150));
        assert_eq!(first.expected.first_shortfall, Some(date));
        assert_eq!(first.without_inflows.closing, money(-50));
        assert_eq!(report.currencies[0].expected.first_shortfall, None);
        assert_eq!(report.currencies[0].expected.closing, money(1150));
    }
}
