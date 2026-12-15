use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{MarginScenarioMovement, PortfolioScenarioProjection};
use rust_decimal::Decimal;
use uuid::Uuid;

use super::{ApiError, Change, Context, Plan, Source, invalid};

pub(super) type Legs = BTreeMap<(NaiveDate, bool), Decimal>;

fn add(legs: &mut Legs, date: NaiveDate, amount: Decimal) {
    if !amount.is_zero() {
        *legs.entry((date, amount.is_sign_positive())).or_default() += amount.abs();
    }
}

pub(super) fn portfolio_legs(path: &PortfolioScenarioProjection) -> Legs {
    let mut legs = Legs::new();
    for row in &path.cash_events {
        add(&mut legs, row.date, row.amount.amount);
    }
    legs
}

pub(super) fn add_margin(legs: &mut Legs, movements: &[MarginScenarioMovement]) {
    for row in movements {
        add(legs, row.date, row.draw.amount);
        add(legs, row.date, -row.repay_principal.amount);
        add(legs, row.date, -row.pay_fees.amount);
        // Capitalizing a fee is a liability change, not a cash leg.
    }
}

pub(super) fn signed(legs: &Legs) -> Decimal {
    legs.iter()
        .map(
            |((_, incoming), amount)| {
                if *incoming { *amount } else { -*amount }
            },
        )
        .sum()
}

pub(super) fn replace(
    source: &Source,
    baseline: &Legs,
    alternative: &Legs,
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<BTreeSet<Uuid>, ApiError> {
    let currency = source.currency()?;
    let mut expected = Legs::new();
    let mut ids = BTreeSet::new();
    for plan in context
        .plans
        .iter()
        .filter(|row| row.account_id == source.account_id)
    {
        if plan.due_on <= context.date
            || plan.due_on > context.through
            || plan.remaining != plan.amount.abs()
            || plan.currency != currency
        {
            return Err(invalid(
                "Брокерский план должен быть будущим и полностью неисполненным.",
            ));
        }
        ids.insert(plan.id);
        add(&mut expected, plan.due_on, plan.amount);
    }
    if expected != *baseline {
        return Err(invalid(
            "Базовые сделки и платежи должны точно покрывать планы брокерского счёта.",
        ));
    }
    if changes.iter().any(|change| match change {
        Change::ReplacePlan { plan_id, .. } | Change::OmitPlan { plan_id } => ids.contains(plan_id),
        _ => false,
    }) || ids
        .iter()
        .any(|id| !plans.iter().any(|plan| plan.id == *id))
    {
        return Err(invalid(
            "Планы брокерского счёта уже изменены другим способом.",
        ));
    }
    plans.retain(|row| !ids.contains(&row.id));
    for (&(date, incoming), &amount) in alternative {
        let id = Uuid::new_v5(&source.id, format!("market:{date}:{incoming}").as_bytes());
        if !used.insert(id) {
            return Err(invalid("Конфликт расчётных планов портфеля."));
        }
        plans.push(Plan {
            id,
            account_id: source.account_id,
            label: format!(
                "{} · {}",
                source.label,
                if incoming {
                    "поступление"
                } else {
                    "расход"
                }
            ),
            due_on: date,
            currency,
            amount: if incoming { amount } else { -amount },
            remaining: amount,
        });
    }
    Ok(ids)
}
