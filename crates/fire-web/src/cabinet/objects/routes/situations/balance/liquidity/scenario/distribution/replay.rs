use std::collections::BTreeMap;

use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashResult,
    DistributedCashTerms, DistributedOwnerReimbursement, DistributedPaymentRequest,
    DistributedRatePreviewRequest, DistributedRefinanceRequest, LoanRateChange, Money,
    apply_distributed_refinance, calculate_distributed_cash, preview_distributed_payment,
    preview_distributed_rate,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{ApiError, invalid};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Step {
    pub date: NaiveDate,
    #[serde(default)]
    pub receipts: Vec<DistributedCashMovement>,
    pub payment: Option<DistributedPaymentRequest>,
    #[serde(default)]
    pub reimbursements: Vec<DistributedOwnerReimbursement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate_change: Option<LoanRateChange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refinance: Option<DistributedRefinanceRequest>,
}

/// Positive and negative legs remain separate, even on the same day.
pub(super) type Legs = BTreeMap<(NaiveDate, bool), Decimal>;

pub(super) struct Replay {
    pub legs: Legs,
    pub opening_held: Decimal,
    pub peak_held: Decimal,
    pub closing: Position,
    pub points: Vec<Value>,
}

#[derive(Serialize)]
pub(super) struct Position {
    pub bank_principal: Money,
    pub bank_interest: Money,
    pub personal_claims: Money,
    pub receivables: Money,
    pub claims_by_participant: BTreeMap<String, Money>,
    pub held: Money,
    pub account_outflow: Money,
    pub participants: Value,
}

impl Position {
    pub fn from(result: &DistributedCashResult) -> Self {
        let bank = &result.owner.loan;
        let currency = bank.bank_principal.currency;
        let money = |amount| Money::new(amount, currency);
        let claims_by_participant: BTreeMap<_, _> = result
            .owner
            .claims
            .iter()
            .map(|claim| {
                let amount = result
                    .private
                    .as_ref()
                    .and_then(|private| {
                        private
                            .participants
                            .iter()
                            .find(|row| row.participant_id == claim.participant_id)
                    })
                    .map_or(claim.total_obligation, |row| row.total_obligation);
                (claim.participant_id.clone(), amount)
            })
            .collect();
        let claims = claims_by_participant
            .values()
            .map(|value| value.amount)
            .sum();
        let personal = result
            .private
            .as_ref()
            .map_or(result.owner.owner_claims_total, |private| {
                private.remaining_claims
            });
        let obligations = bank
            .participants
            .iter()
            .map(|person| {
                let claim = result
                    .owner
                    .claims
                    .iter()
                    .find(|row| row.participant_id == person.participant_id);
                let private = result.private.as_ref().and_then(|value| {
                    value
                        .participants
                        .iter()
                        .find(|row| row.participant_id == person.participant_id)
                });
                let personal = private.map_or_else(
                    || {
                        claim.map_or(Decimal::ZERO, |row| {
                            row.principal.amount + row.interest.amount
                        })
                    },
                    |row| row.remaining_claims.amount,
                );
                json!({"participant_id":person.participant_id,"personal_claim":money(personal),
                "total_obligation":money(person.principal.amount+person.interest.amount+personal)})
            })
            .collect::<Vec<_>>();
        Self {
            bank_principal: bank.bank_principal,
            bank_interest: bank.bank_interest,
            personal_claims: personal,
            receivables: money(claims),
            claims_by_participant,
            held: result.cash_held,
            account_outflow: result.net_account_outflow,
            participants: json!({"bank":bank.participants,"claims":result.owner.claims,
                "cash":result.participants,"private":result.private,"obligations":obligations}),
        }
    }

    pub fn debt(&self) -> Decimal {
        self.bank_principal.amount + self.bank_interest.amount
    }
}

fn calculate(terms: &DistributedCashTerms) -> Result<DistributedCashResult, ApiError> {
    calculate_distributed_cash(terms).map_err(|error| invalid(&error.to_string()))
}

fn check_step(step: &Step, previous: NaiveDate, horizon: NaiveDate) -> Result<(), ApiError> {
    let cash_step =
        !step.receipts.is_empty() || step.payment.is_some() || !step.reimbursements.is_empty();
    let kinds = usize::from(cash_step)
        + usize::from(step.rate_change.is_some())
        + usize::from(step.refinance.is_some());
    if kinds != 1
        || step.date <= previous
        || step.date > horizon
        || step.receipts.len() > 100
        || step.reimbursements.len() > 100
        || step
            .rate_change
            .is_some_and(|change| change.effective_on != step.date)
        || step
            .refinance
            .as_ref()
            .is_some_and(|request| request.refinance_on != step.date || request.horizon != horizon)
        || step
            .receipts
            .iter()
            .any(|row| row.date != step.date || !matches!(row.kind, DistributedCashKind::Receipt))
        || step.reimbursements.iter().any(|row| row.date != step.date)
        || step
            .payment
            .as_ref()
            .is_some_and(|payment| payment.date != step.date)
    {
        return Err(invalid(
            "Проверьте даты и состав прогнозных операций распределённого кредита.",
        ));
    }
    Ok(())
}

pub(super) fn run(
    terms: &DistributedCashTerms,
    steps: &[Step],
    horizon: NaiveDate,
) -> Result<Replay, ApiError> {
    if steps.len() > 60 {
        return Err(invalid("Не более 60 дат операций на вариант кредита."));
    }
    let mut terms = terms.clone();
    let initial = calculate(&terms)?;
    let mut peak = initial.cash_held.amount;
    let currency: Currency = initial.cash_held.currency;
    let mut legs = Legs::new();
    let mut points = Vec::new();
    for step in steps {
        check_step(step, terms.owner.loan.as_of, horizon)?;
        if let Some(change) = step.rate_change {
            let preview = preview_distributed_rate(
                &terms,
                &DistributedRatePreviewRequest { change, horizon },
            )
            .map_err(|error| invalid(&error.to_string()))?;
            terms = preview.terms;
        }
        let refinancing = if let Some(request) = &step.refinance {
            let transition = apply_distributed_refinance(&terms, request)
                .map_err(|error| invalid(&error.to_string()))?;
            terms = transition.terms;
            let fee = transition.comparison.owner_cash_fee.amount;
            if !fee.is_zero() {
                legs.insert((step.date, false), fee);
            }
            Some(transition.comparison)
        } else {
            None
        };
        terms.owner.loan.as_of = step.date;
        terms.movements.extend(step.receipts.iter().cloned());
        let received: Decimal = step.receipts.iter().map(|row| row.amount.amount).sum();
        let before = calculate(&terms)?;
        peak = peak.max(before.cash_held.amount);
        if !received.is_zero() {
            legs.insert((step.date, true), received);
        }
        let mut bank_payment = Decimal::ZERO;
        if let Some(request) = &step.payment {
            let preview = preview_distributed_payment(&terms, request)
                .map_err(|error| invalid(&error.to_string()))?;
            bank_payment =
                preview.payment.bank_principal.amount + preview.payment.bank_interest.amount;
            legs.insert((step.date, false), bank_payment);
            terms = preview.terms;
        }
        terms
            .owner
            .reimbursements
            .extend(step.reimbursements.iter().cloned());
        let result = calculate(&terms)?;
        peak = peak.max(result.cash_held.amount);
        points.push(
            json!({"date":step.date,"received":Money::new(received,currency),
            "bank_payment":Money::new(bank_payment,currency),"rate_change":step.rate_change,
            "refinance":refinancing,"refinance_rate":step.refinance.as_ref().map(|request|request.new_annual_percent),
            "position":Position::from(&result)}),
        );
    }
    terms.owner.loan.as_of = horizon;
    let result = calculate(&terms)?;
    let signed: Decimal = legs
        .iter()
        .map(
            |((_, incoming), amount)| {
                if *incoming { *amount } else { -*amount }
            },
        )
        .sum();
    if signed != initial.net_account_outflow.amount - result.net_account_outflow.amount {
        return Err(ApiError::Internal);
    }
    Ok(Replay {
        legs,
        opening_held: initial.cash_held.amount,
        peak_held: peak,
        closing: Position::from(&result),
        points,
    })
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
