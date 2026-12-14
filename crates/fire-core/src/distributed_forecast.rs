use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_cash::{
    DistributedCashKind, DistributedCashMovement, DistributedCashResult, DistributedCashTerms,
    calculate_distributed_cash,
};
use crate::distributed_payment::{DistributedPaymentRequest, preview_distributed_payment};
use crate::money::check_horizon;
use crate::{CalculationError, Money};

const MAX_FORECAST_STEPS: usize = 60;
const MAX_STEP_RECEIPTS: usize = 100;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedForecastStep {
    pub payment: DistributedPaymentRequest,
    /// Hypothetical receipts on this payment date, never actual transfers.
    #[serde(default)]
    pub receipts: Vec<DistributedCashMovement>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DistributedForecastPlan {
    #[serde(default)]
    pub steps: Vec<DistributedForecastStep>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedForecastRequest {
    pub horizon: NaiveDate,
    pub baseline: DistributedForecastPlan,
    pub alternative: DistributedForecastPlan,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedForecastParticipant {
    pub participant_id: String,
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub personal_claim: Money,
    pub bank_principal_paid_total: Money,
    pub bank_interest_paid_total: Money,
    pub participant_funded_bank_total: Money,
    pub total_obligation: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedForecastPoint {
    pub date: NaiveDate,
    pub bank_payment: Money,
    pub owner_funding: Money,
    pub bank_principal: Money,
    pub bank_interest_unpaid: Money,
    /// Paid plus unpaid bank interest generated after the starting snapshot.
    pub bank_interest_in_period: Money,
    pub personal_claims: Money,
    pub owner_net_cash_outflow: Money,
    pub participants: Vec<DistributedForecastParticipant>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedForecastScenario {
    pub points: Vec<DistributedForecastPoint>,
    pub closing: DistributedForecastPoint,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedForecastComparison {
    pub as_of: NaiveDate,
    pub horizon: NaiveDate,
    pub baseline: DistributedForecastScenario,
    pub alternative: DistributedForecastScenario,
    /// Baseline minus alternative; can be negative.
    pub bank_interest_saved: Money,
    pub bank_principal_reduced: Money,
    /// Alternative minus baseline; can be negative.
    pub additional_owner_outflow: Money,
    pub additional_personal_claims: Money,
}

fn bank_interest_total(result: &DistributedCashResult) -> Decimal {
    let bank = &result.owner.loan;
    bank.bank_interest.amount
        + bank
            .participants
            .iter()
            .map(|person| {
                person.paid_interest.amount
                    + person
                        .refinanced_interest
                        .map_or(Decimal::ZERO, |value| value.amount)
            })
            .sum::<Decimal>()
}

fn point(
    result: &DistributedCashResult,
    date: NaiveDate,
    payment: Decimal,
    funding: Decimal,
    opening_interest: Decimal,
) -> DistributedForecastPoint {
    let owner = &result.owner;
    let bank = &owner.loan;
    let currency = bank.bank_principal.currency;
    let money = |amount| Money::new(amount, currency);
    let private = result.private.as_ref();
    let participants = bank
        .participants
        .iter()
        .map(|person| {
            let claim = owner
                .claims
                .iter()
                .find(|claim| claim.participant_id == person.participant_id);
            let private_claim = private.and_then(|private| {
                private
                    .participants
                    .iter()
                    .find(|claim| claim.participant_id == person.participant_id)
            });
            let personal = private_claim.map_or_else(
                || {
                    claim.map_or(Decimal::ZERO, |claim| {
                        claim.principal.amount + claim.interest.amount
                    })
                },
                |claim| claim.remaining_claims.amount,
            );
            DistributedForecastParticipant {
                participant_id: person.participant_id.clone(),
                bank_principal: person.principal,
                bank_interest: person.interest,
                personal_claim: money(personal),
                bank_principal_paid_total: person.paid_principal,
                bank_interest_paid_total: person.paid_interest,
                participant_funded_bank_total: result
                    .participants
                    .iter()
                    .find(|cash| cash.participant_id == person.participant_id)
                    .map_or_else(
                        || money(person.paid_principal.amount + person.paid_interest.amount),
                        |cash| cash.applied_to_bank,
                    ),
                total_obligation: money(
                    person.principal.amount + person.interest.amount + personal,
                ),
            }
        })
        .collect();
    DistributedForecastPoint {
        date,
        bank_payment: money(payment),
        owner_funding: money(funding),
        bank_principal: bank.bank_principal,
        bank_interest_unpaid: bank.bank_interest,
        bank_interest_in_period: money(bank_interest_total(result) - opening_interest),
        personal_claims: private.map_or(owner.owner_claims_total, |value| value.remaining_claims),
        owner_net_cash_outflow: private.map_or(owner.owner_net_cash_outflow, |value| {
            value.owner_net_cash_outflow_after_interest
        }),
        participants,
    }
}

fn scenario(
    base: &DistributedCashTerms,
    initial: &DistributedCashResult,
    horizon: NaiveDate,
    plan: &DistributedForecastPlan,
) -> Result<DistributedForecastScenario, CalculationError> {
    if plan.steps.len() > MAX_FORECAST_STEPS {
        return Err(CalculationError::TooManyEvents);
    }
    let mut terms = base.clone();
    let opening_interest = bank_interest_total(initial);
    let zero = Decimal::ZERO;
    let mut points = vec![point(
        initial,
        terms.owner.loan.as_of,
        zero,
        zero,
        opening_interest,
    )];
    for step in &plan.steps {
        let date = step.payment.date;
        if date <= terms.owner.loan.as_of || date > horizon {
            return Err(CalculationError::InvalidDate("даты прогнозных платежей"));
        }
        if step.receipts.len() > MAX_STEP_RECEIPTS {
            return Err(CalculationError::TooManyEvents);
        }
        if step.receipts.iter().any(|receipt| {
            receipt.date != date || !matches!(receipt.kind, DistributedCashKind::Receipt)
        }) {
            return Err(CalculationError::InvalidTerms("прогнозные поступления"));
        }
        terms.owner.loan.as_of = date;
        terms.movements.extend(step.receipts.iter().cloned());
        let preview = preview_distributed_payment(&terms, &step.payment)?;
        points.push(point(
            &preview.result,
            date,
            preview.payment.bank_principal.amount + preview.payment.bank_interest.amount,
            step.payment.owner_funding.amount,
            opening_interest,
        ));
        terms = preview.terms;
    }
    if terms.owner.loan.as_of < horizon {
        terms.owner.loan.as_of = horizon;
        let result = calculate_distributed_cash(&terms)?;
        points.push(point(&result, horizon, zero, zero, opening_interest));
    }
    let closing = points
        .last()
        .ok_or(CalculationError::InvalidTerms("пустой прогноз"))?
        .clone();
    Ok(DistributedForecastScenario { points, closing })
}

/// Compare two explicit future plans without modifying the source snapshot.
/// Both plans use the same start, horizon and confirmed allocation policy.
pub fn compare_distributed_forecasts(
    base: &DistributedCashTerms,
    request: &DistributedForecastRequest,
) -> Result<DistributedForecastComparison, CalculationError> {
    let as_of = base.owner.loan.as_of;
    check_horizon(as_of, request.horizon)?;
    check_horizon(base.owner.loan.balance_on, request.horizon)?;
    let initial = calculate_distributed_cash(base)?;
    let baseline = scenario(base, &initial, request.horizon, &request.baseline)?;
    let alternative = scenario(base, &initial, request.horizon, &request.alternative)?;
    let a = &baseline.closing;
    let b = &alternative.closing;
    let money = |amount| Money::new(amount, a.bank_principal.currency);
    Ok(DistributedForecastComparison {
        as_of,
        horizon: request.horizon,
        bank_interest_saved: money(
            a.bank_interest_in_period.amount - b.bank_interest_in_period.amount,
        ),
        bank_principal_reduced: money(a.bank_principal.amount - b.bank_principal.amount),
        additional_owner_outflow: money(
            b.owner_net_cash_outflow.amount - a.owner_net_cash_outflow.amount,
        ),
        additional_personal_claims: money(b.personal_claims.amount - a.personal_claims.amount),
        baseline,
        alternative,
    })
}
