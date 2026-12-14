use chrono::{NaiveDate, Utc};
use fire_core::{DistributedBankCheck, DistributedCashResult, Money};
use rust_decimal::Decimal;
use serde_json::{Value, json};

use super::ApiError;

pub(super) fn reference_date(
    as_of: NaiveDate,
    requested: Option<NaiveDate>,
) -> Result<NaiveDate, ApiError> {
    let date = requested.unwrap_or_else(|| as_of.max(Utc::now().date_naive()));
    if !(0..=18_300).contains(&(date - as_of).num_days()) {
        return Err(ApiError::Bad(
            "Дата календаря вне горизонта расчёта.".into(),
        ));
    }
    Ok(date)
}

fn deadline_status(due: NaiveDate, on: NaiveDate) -> &'static str {
    match (due - on).num_days() {
        ..=-1 => "deadline_passed_unverified",
        0 => "due_today",
        1..=7 => "due_soon",
        _ => "scheduled",
    }
}

pub(super) fn private_calendar(
    result: &DistributedCashResult,
    as_of: NaiveDate,
    on: NaiveDate,
    person: Option<&str>,
) -> Value {
    let currency = result.owner.loan.bank_principal.currency;
    let money = |amount| Money::new(amount, currency);
    let include = |id: &str| person.is_none_or(|selected| selected == id);
    let mut overdue = Decimal::ZERO;
    let mut undated = Decimal::ZERO;
    let mut rows = Vec::new();
    if let Some(private) = &result.private {
        for lot in private
            .lots
            .iter()
            .filter(|lot| include(&lot.participant_id))
        {
            let remaining = lot.principal.amount
                + lot.bank_interest_advanced.amount
                + lot.private_interest_due.amount;
            if remaining.is_zero() {
                continue;
            }
            overdue += lot.overdue.amount;
            let Some(due) = lot.due_on else {
                undated += remaining;
                continue;
            };
            let status = if due < as_of {
                "overdue_at_snapshot"
            } else {
                deadline_status(due, on)
            };
            let mut row = json!({
                "opened_on":lot.opened_on,"due_on":due,
                "remaining_at_snapshot":money(remaining),
                "days_until":(due-on).num_days(),"status":status
            });
            if person.is_none() {
                row["participant_id"] = json!(lot.participant_id);
            }
            rows.push((due, row));
        }
    } else {
        for claim in result
            .owner
            .claims
            .iter()
            .filter(|claim| include(&claim.participant_id))
        {
            undated += claim.principal.amount + claim.interest.amount;
        }
    }
    rows.sort_by_key(|row| row.0);
    let deadlines: Vec<_> = rows.into_iter().map(|(_, row)| row).collect();
    json!({
        "as_of":as_of,"reference_date":on,"snapshot_stale":on>as_of,
        "private_overdue_at_snapshot":money(overdue),"private_undated":money(undated),
        "private_deadlines":deadlines
    })
}

pub(super) fn bank_calendar(
    result: &DistributedCashResult,
    on: NaiveDate,
    check: Option<&DistributedBankCheck>,
    source: Option<&str>,
) -> Value {
    let Some(check) = check else {
        return json!({"evidence":"missing","next_payment":null});
    };
    let next = check.observed.next_payment.map(|payment| {
        let cash = result.cash_held;
        let gap = (payment.amount.amount - cash.amount).max(Decimal::ZERO);
        json!({
            "due_on":payment.date,"amount":payment.amount,
            "days_until":(payment.date-on).num_days(),"status":deadline_status(payment.date,on),
            "participant_cash_held":cash,
            "minimum_unfunded":Money::new(gap,payment.amount.currency)
        })
    });
    json!({
        "evidence":"recorded","source_ref":source,"observed_on":check.observed.as_of,
        "check_status":check.status,"next_payment":next
    })
}
