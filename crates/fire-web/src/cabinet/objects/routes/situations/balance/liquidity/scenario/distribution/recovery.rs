use std::collections::{BTreeMap, BTreeSet};

use fire_core::Money;
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{ApiError, invalid, replay::Position};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Assumption {
    participant_id: String,
    recovery_bps: u32,
}

#[derive(Serialize)]
struct Claim {
    nominal: Money,
    recoverable: Money,
    impairment: Money,
    recovery_bps: u32,
}

#[derive(Serialize)]
struct Assessment {
    nominal: Money,
    recoverable: Money,
    impairment: Money,
    participants: BTreeMap<String, Claim>,
}

fn assess(position: &Position, assumptions: &BTreeMap<&str, u32>) -> Result<Assessment, ApiError> {
    let money = |value| Money::new(value, position.receivables.currency);
    let mut participants = BTreeMap::new();
    let mut loss = Decimal::ZERO;
    let mut nominal_total = Decimal::ZERO;
    for (id, nominal) in &position.claims_by_participant {
        let bps = assumptions.get(id.as_str()).copied().unwrap_or(10_000);
        if nominal.currency != position.receivables.currency || nominal.amount < Decimal::ZERO {
            return Err(ApiError::Internal);
        }
        let recoverable = (nominal.amount * Decimal::from(bps) / Decimal::from(10_000))
            .round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero);
        let impairment = nominal.amount - recoverable;
        loss += impairment;
        nominal_total += nominal.amount;
        participants.insert(
            id.clone(),
            Claim {
                nominal: *nominal,
                recoverable: money(recoverable),
                impairment: money(impairment),
                recovery_bps: bps,
            },
        );
    }
    if nominal_total != position.receivables.amount {
        return Err(ApiError::Internal);
    }
    Ok(Assessment {
        nominal: position.receivables,
        recoverable: money(nominal_total - loss),
        impairment: money(loss),
        participants,
    })
}

pub(super) fn compare(
    assumptions: &[Assumption],
    baseline: &Position,
    alternative: &Position,
    nominal_capital_delta: Decimal,
) -> Result<Option<Value>, ApiError> {
    if assumptions.is_empty() {
        return Ok(None);
    }
    let ids: BTreeSet<_> = baseline
        .claims_by_participant
        .keys()
        .chain(alternative.claims_by_participant.keys())
        .map(String::as_str)
        .collect();
    if assumptions.len() > ids.len() {
        return Err(invalid("Слишком много допущений о возврате требований."));
    }
    let mut recovery = BTreeMap::new();
    for row in assumptions {
        if row.recovery_bps > 10_000
            || !ids.contains(row.participant_id.as_str())
            || recovery
                .insert(row.participant_id.as_str(), row.recovery_bps)
                .is_some()
        {
            return Err(invalid(
                "Укажите уникального участника и долю возврата от 0 до 100%.",
            ));
        }
    }
    let a = assess(baseline, &recovery)?;
    let b = assess(alternative, &recovery)?;
    let money = |value| Money::new(value, baseline.receivables.currency);
    let delta = nominal_capital_delta + a.impairment.amount - b.impairment.amount;
    Ok(Some(json!({
        "basis":"conditional_recovery_at_horizon",
        "baseline":a,"alternative":b,
        "alternative_capital_adjustment":money(-b.impairment.amount),
        "capital_delta_under_same_assumptions":money(delta),
        "bank_debt_unchanged":true,"cash_unchanged":true,"legal_claims_unchanged":true
    })))
}
