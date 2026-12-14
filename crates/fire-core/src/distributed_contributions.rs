use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_cash::{
    DistributedCashKind, DistributedCashTerms, calculate_distributed_cash,
};
use crate::money::check_horizon;
use crate::{CalculationError, Money};

const MAX_CONTRIBUTIONS: usize = 512;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedContribution {
    pub participant_id: String,
    pub due_on: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedContributionPlan {
    pub starts_on: NaiveDate,
    pub entries: Vec<DistributedContribution>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContributionStatus {
    Covered,
    OverdueAtSnapshot,
    DeadlinePassedUnverified,
    DueToday,
    DueSoon,
    Scheduled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedContributionRow {
    pub due_on: NaiveDate,
    pub planned: Money,
    pub covered_at_snapshot: Money,
    pub remaining_at_snapshot: Money,
    pub status: ContributionStatus,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedContributionPerson {
    pub participant_id: String,
    pub net_received: Money,
    pub due_through_snapshot: Money,
    pub remaining_due_at_snapshot: Money,
    pub overdue_at_snapshot: Money,
    pub excess_after_plan: Money,
    pub refund_deficit: Money,
    pub rows: Vec<DistributedContributionRow>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedContributionReport {
    pub as_of: NaiveDate,
    pub reference_date: NaiveDate,
    pub snapshot_stale: bool,
    pub starts_on: NaiveDate,
    pub participants: Vec<DistributedContributionPerson>,
}

fn status(
    due: NaiveDate,
    as_of: NaiveDate,
    on: NaiveDate,
    remaining: Decimal,
) -> ContributionStatus {
    if remaining.is_zero() {
        ContributionStatus::Covered
    } else if due < as_of {
        ContributionStatus::OverdueAtSnapshot
    } else {
        match (due - on).num_days() {
            ..=-1 => ContributionStatus::DeadlinePassedUnverified,
            0 => ContributionStatus::DueToday,
            1..=7 => ContributionStatus::DueSoon,
            _ => ContributionStatus::Scheduled,
        }
    }
}

/// Compare promised cash contributions with actual net receipts after starts_on.
/// This is not a bank-payment allocation or evidence of on-time payment.
/// Net receipts cover the oldest due entries first, including future entries.
pub fn calculate_contribution_plan(
    terms: &DistributedCashTerms,
    plan: &DistributedContributionPlan,
    on: NaiveDate,
) -> Result<DistributedContributionReport, CalculationError> {
    let result = calculate_distributed_cash(terms)?;
    let loan = &terms.owner.loan;
    check_horizon(loan.balance_on, plan.starts_on)?;
    check_horizon(loan.as_of, on)?;
    if plan.entries.len() > MAX_CONTRIBUTIONS {
        return Err(CalculationError::TooManyEvents);
    }
    let currency = loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let allowed: BTreeSet<_> = result
        .participants
        .iter()
        .map(|row| row.participant_id.as_str())
        .collect();
    let mut entries = BTreeMap::<&str, BTreeMap<NaiveDate, Decimal>>::new();
    for entry in &plan.entries {
        if !allowed.contains(entry.participant_id.as_str()) {
            return Err(CalculationError::InvalidTerms("участник графика"));
        }
        check_horizon(plan.starts_on, entry.due_on)?;
        check_horizon(loan.balance_on, entry.due_on)?;
        let amount = entry.amount.checked(currency, "плановый взнос")?;
        if amount.is_zero()
            || entries
                .entry(&entry.participant_id)
                .or_default()
                .insert(entry.due_on, amount)
                .is_some()
        {
            return Err(CalculationError::InvalidTerms("плановый взнос"));
        }
    }

    let mut received = BTreeMap::<&str, Decimal>::new();
    for movement in &terms.movements {
        if movement.date >= plan.starts_on {
            let net = received.entry(&movement.participant_id).or_default();
            match movement.kind {
                DistributedCashKind::Receipt => *net += movement.amount.amount,
                DistributedCashKind::Refund => *net -= movement.amount.amount,
            }
        }
    }
    let mut participants = Vec::with_capacity(entries.len());
    for (person, schedule) in entries {
        let net = received.get(person).copied().unwrap_or_default();
        let mut available = net.max(Decimal::ZERO);
        let mut due_total = Decimal::ZERO;
        let mut due_remaining = Decimal::ZERO;
        let mut overdue = Decimal::ZERO;
        let mut rows = Vec::with_capacity(schedule.len());
        for (due, amount) in schedule {
            let covered = available.min(amount);
            available -= covered;
            let remaining = amount - covered;
            if due <= loan.as_of {
                due_total += amount;
                due_remaining += remaining;
            }
            if due < loan.as_of {
                overdue += remaining;
            }
            rows.push(DistributedContributionRow {
                due_on: due,
                planned: money(amount),
                covered_at_snapshot: money(covered),
                remaining_at_snapshot: money(remaining),
                status: status(due, loan.as_of, on, remaining),
            });
        }
        participants.push(DistributedContributionPerson {
            participant_id: person.to_owned(),
            net_received: money(net),
            due_through_snapshot: money(due_total),
            remaining_due_at_snapshot: money(due_remaining),
            overdue_at_snapshot: money(overdue),
            excess_after_plan: money(available),
            refund_deficit: money((-net).max(Decimal::ZERO)),
            rows,
        });
    }
    Ok(DistributedContributionReport {
        as_of: loan.as_of,
        reference_date: on,
        snapshot_stale: on > loan.as_of,
        starts_on: plan.starts_on,
        participants,
    })
}
