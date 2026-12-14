use std::collections::BTreeMap;

use chrono::NaiveDate;
use fire_core::{DistributedCashKind, DistributedCashResult, DistributedCashTerms, Money};
use rust_decimal::Decimal;
use serde_json::{Value, json};

use super::ApiError;

type History = Vec<(NaiveDate, u8, Value)>;

// Construct an allowlisted participant projection; never return whole terms,
// raw result, another person's identifiers, or the bank's aggregate amounts.
pub(super) fn personal_view(
    terms: &DistributedCashTerms,
    result: &DistributedCashResult,
    person: &str,
) -> Result<Value, ApiError> {
    if terms.owner.owner_id == person {
        return Err(ApiError::NotFound);
    }
    let loan = &terms.owner.loan;
    let share = loan
        .shares
        .iter()
        .find(|row| row.participant_id == person)
        .ok_or(ApiError::NotFound)?;
    let balance = result
        .owner
        .loan
        .participants
        .iter()
        .find(|row| row.participant_id == person)
        .ok_or(ApiError::Internal)?;
    let claim = result
        .owner
        .claims
        .iter()
        .find(|row| row.participant_id == person)
        .ok_or(ApiError::Internal)?;
    let cash = result
        .participants
        .iter()
        .find(|row| row.participant_id == person)
        .ok_or(ApiError::Internal)?;
    let personal = result.private.as_ref().and_then(|private| {
        private
            .participants
            .iter()
            .find(|row| row.participant_id == person)
    });
    let money = |amount| Money::new(amount, loan.principal.currency);
    let lots: Vec<Value> = result
        .private
        .iter()
        .flat_map(|private| &private.lots)
        .filter(|row| row.participant_id == person)
        .map(|row| {
            json!({
                "opened_on":row.opened_on,"due_on":row.due_on,
                "agreement_recorded":row.agreement_recorded,"annual_percent":row.annual_percent,
                "principal":row.principal,"bank_interest_advanced":row.bank_interest_advanced,
                "private_interest_due":row.private_interest_due,
                "private_interest_paid":row.private_interest_paid,"overdue":row.overdue,
                "overdue_days":row.overdue_days
            })
        })
        .collect();
    let mut history = bank_history(terms, person);
    for row in terms
        .movements
        .iter()
        .filter(|row| row.participant_id == person)
    {
        let (kind, order) = match row.kind {
            DistributedCashKind::Receipt => ("receipt", 0),
            DistributedCashKind::Refund => ("refund", 4),
        };
        history.push((
            row.date,
            order,
            json!({"date":row.date,"kind":kind,"amount":row.amount}),
        ));
    }
    for row in terms
        .owner
        .reimbursements
        .iter()
        .filter(|row| row.participant_id == person)
    {
        history.push((row.date, 2, json!({
            "date":row.date,"kind":"reimbursement","principal":row.principal,"interest":row.interest
        })));
    }
    for row in terms
        .private_terms
        .iter()
        .flat_map(|private| &private.interest_payments)
        .filter(|row| row.participant_id == person)
    {
        history.push((
            row.date,
            3,
            json!({
                "date":row.date,"kind":"private_interest","amount":row.amount
            }),
        ));
    }
    history.sort_by_key(|row| (row.0, row.1));
    let history: Vec<Value> = history.into_iter().map(|(_, _, value)| value).collect();
    let mut view = json!({
        "as_of":loan.as_of,"opening_date":loan.balance_on,"initial_principal":share.principal,
        "bank_principal":balance.principal,"bank_interest":balance.interest,
        "bank_principal_paid":balance.paid_principal,"bank_interest_paid":balance.paid_interest,
        "advance_principal":claim.principal,"advance_bank_interest":claim.interest,
        "private_interest_due":personal.map_or(money(Decimal::ZERO),|row|row.private_interest_due),
        "private_interest_paid":cash.private_interest_paid.unwrap_or(money(Decimal::ZERO)),
        "total_obligation":personal.map_or(claim.total_obligation,|row|row.total_obligation),
        "overdue":personal.map(|row|row.overdue),
        "undated_claims":personal.map(|row|row.undated_claims),
        "received":cash.received,"applied_to_bank":cash.applied_to_bank,
        "reimbursed_owner":cash.reimbursed_owner,"refunded":cash.refunded,"unapplied":cash.unapplied,
        "private_agreements":lots,"history":history
    });
    if let Some(interest) = balance.refinanced_interest {
        view["refinanced_bank_interest"] = json!(interest);
    }
    Ok(view)
}

fn bank_history(terms: &DistributedCashTerms, person: &str) -> History {
    let loan = &terms.owner.loan;
    let money = |amount| Money::new(amount, loan.principal.currency);
    let advances: BTreeMap<_, _> = terms
        .owner
        .advances
        .iter()
        .filter(|row| row.participant_id == person)
        .map(|row| (row.bank_payment_index, row))
        .collect();
    let mut history = Vec::new();
    for (index, payment) in loan.payments.iter().enumerate() {
        for row in payment
            .allocations
            .iter()
            .filter(|row| row.participant_id == person)
        {
            let advance = advances.get(&index);
            let principal = advance.map_or(Decimal::ZERO, |row| row.principal.amount);
            let interest = advance.map_or(Decimal::ZERO, |row| row.interest.amount);
            history.push((
                payment.date,
                1,
                json!({
                    "date":payment.date,"kind":"bank_payment",
                    "principal":row.principal,"interest":row.interest,
                    "owner_principal":money(principal),"owner_interest":money(interest),
                    "own_principal":money(row.principal.amount-principal),
                    "own_interest":money(row.interest.amount-interest)
                }),
            ));
        }
    }
    history
}
