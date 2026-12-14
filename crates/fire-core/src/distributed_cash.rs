use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_owner::{
    DistributedOwnerResult, DistributedOwnerTerms, calculate_distributed_owner,
};
use crate::{CalculationError, Money};

const MAX_CASH_MOVEMENTS: usize = 4096;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DistributedCashKind {
    Receipt,
    Refund,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedCashMovement {
    pub id: String,
    pub participant_id: String,
    pub date: NaiveDate,
    pub amount: Money,
    pub kind: DistributedCashKind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedCashTerms {
    pub owner: DistributedOwnerTerms,
    #[serde(default)]
    pub movements: Vec<DistributedCashMovement>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedCashPosition {
    pub participant_id: String,
    pub received: Money,
    pub applied_to_bank: Money,
    pub reimbursed_owner: Money,
    pub refunded: Money,
    pub unapplied: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedCashResult {
    pub owner: DistributedOwnerResult,
    pub participants: Vec<DistributedCashPosition>,
    /// Participant funds still held by the owner; not the owner's own money.
    pub cash_held: Money,
    /// Signed change in the owner's account, excluding original loan issuance.
    pub net_account_outflow: Money,
}

#[derive(Default)]
struct CashPosition {
    received: Decimal,
    bank: Decimal,
    reimbursement: Decimal,
    refunded: Decimal,
    available: Decimal,
}

impl CashPosition {
    fn consume(&mut self, amount: Decimal) -> Result<(), CalculationError> {
        if amount > self.available {
            return Err(CalculationError::InvalidTerms(
                "недостаточно средств участника для операции",
            ));
        }
        self.available -= amount;
        Ok(())
    }
}

enum CashEvent<'a> {
    Movement(&'a DistributedCashMovement),
    Bank(usize),
    Reimbursement(usize),
}

/// All participant money passes through the borrower. Same-day receipts
/// precede bank payments, then reimbursements, then refunds.
/// A transfer alone does not reduce bank debt or an owner claim.
pub fn calculate_distributed_cash(
    terms: &DistributedCashTerms,
) -> Result<DistributedCashResult, CalculationError> {
    if terms.movements.len() > MAX_CASH_MOVEMENTS {
        return Err(CalculationError::TooManyEvents);
    }
    let owner = calculate_distributed_owner(&terms.owner)?;
    let loan = &terms.owner.loan;
    let owner_id = terms.owner.owner_id.as_str();
    let currency = loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let mut positions: BTreeMap<_, CashPosition> = loan
        .shares
        .iter()
        .filter(|share| share.participant_id != owner_id)
        .map(|share| (share.participant_id.as_str(), CashPosition::default()))
        .collect();
    let advances: BTreeMap<_, _> = terms
        .owner
        .advances
        .iter()
        .map(|advance| {
            (
                (advance.bank_payment_index, advance.participant_id.as_str()),
                advance.principal.amount + advance.interest.amount,
            )
        })
        .collect();
    let mut ids = BTreeSet::new();
    let mut events = Vec::new();
    for movement in &terms.movements {
        if movement.id.is_empty()
            || movement.id.len() > 128
            || movement.id.trim() != movement.id
            || !ids.insert(movement.id.as_str())
            || !positions.contains_key(movement.participant_id.as_str())
        {
            return Err(CalculationError::InvalidTerms(
                "денежное движение участника",
            ));
        }
        if !(loan.balance_on..=loan.as_of).contains(&movement.date) {
            return Err(CalculationError::InvalidDate("дата движения средств"));
        }
        if movement
            .amount
            .checked(currency, "движение средств участника")?
            .is_zero()
        {
            return Err(CalculationError::InvalidAmount(
                "движение средств участника",
            ));
        }
        let order = match movement.kind {
            DistributedCashKind::Receipt => 0,
            DistributedCashKind::Refund => 3,
        };
        events.push((movement.date, order, CashEvent::Movement(movement)));
    }
    for (index, payment) in loan.payments.iter().enumerate() {
        events.push((payment.date, 1, CashEvent::Bank(index)));
    }
    for (index, repayment) in terms.owner.reimbursements.iter().enumerate() {
        events.push((repayment.date, 2, CashEvent::Reimbursement(index)));
    }
    events.sort_by_key(|event| (event.0, event.1));

    for (_, _, event) in events {
        match event {
            CashEvent::Movement(movement) => {
                let position = position_for(&mut positions, &movement.participant_id)?;
                let amount = movement.amount.amount;
                match movement.kind {
                    DistributedCashKind::Receipt => {
                        position.received += amount;
                        position.available += amount;
                    }
                    DistributedCashKind::Refund => {
                        position.consume(amount)?;
                        position.refunded += amount;
                    }
                }
            }
            CashEvent::Bank(index) => {
                for allocation in &loan.payments[index].allocations {
                    if allocation.participant_id == owner_id {
                        continue;
                    }
                    let funded = advances
                        .get(&(index, allocation.participant_id.as_str()))
                        .copied()
                        .unwrap_or_default();
                    let amount = allocation.principal.amount + allocation.interest.amount - funded;
                    let position = position_for(&mut positions, &allocation.participant_id)?;
                    position.consume(amount)?;
                    position.bank += amount;
                }
            }
            CashEvent::Reimbursement(index) => {
                let repayment = &terms.owner.reimbursements[index];
                let position = position_for(&mut positions, &repayment.participant_id)?;
                let amount = repayment.principal.amount + repayment.interest.amount;
                position.consume(amount)?;
                position.reimbursement += amount;
            }
        }
    }

    let mut held = Decimal::ZERO;
    let mut participants = Vec::with_capacity(positions.len());
    for (id, position) in positions {
        if position.received
            != position.bank + position.reimbursement + position.refunded + position.available
        {
            return Err(CalculationError::InvalidTerms("остаток средств участника"));
        }
        held += position.available;
        participants.push(DistributedCashPosition {
            participant_id: id.to_owned(),
            received: money(position.received),
            applied_to_bank: money(position.bank),
            reimbursed_owner: money(position.reimbursement),
            refunded: money(position.refunded),
            unapplied: money(position.available),
        });
    }
    let outflow = owner.owner_net_cash_outflow.amount - held;
    Ok(DistributedCashResult {
        owner,
        participants,
        cash_held: money(held),
        net_account_outflow: money(outflow),
    })
}

fn position_for<'a>(
    positions: &'a mut BTreeMap<&str, CashPosition>,
    participant_id: &str,
) -> Result<&'a mut CashPosition, CalculationError> {
    positions
        .get_mut(participant_id)
        .ok_or(CalculationError::InvalidTerms("неизвестный плательщик"))
}
