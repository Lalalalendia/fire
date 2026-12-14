use std::cmp::Reverse;
use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_cash::{
    DistributedCashResult, DistributedCashTerms, calculate_distributed_cash,
};
use crate::distributed_loan::{DistributedLoanAllocation, DistributedLoanPayment};
use crate::distributed_owner::DistributedOwnerAdvance;
use crate::money::{check_amount, check_horizon};
use crate::{CalculationError, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedParticipantFunding {
    pub participant_id: String,
    /// Previously received, unapplied cash belonging to this participant.
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedPaymentRequest {
    pub date: NaiveDate,
    #[serde(default)]
    pub participant_funding: Vec<DistributedParticipantFunding>,
    /// Personal funds of the legal bank borrower.
    pub owner_funding: Money,
    /// Optional recipient of the owner's principal funding. Interest is
    /// allocated to outstanding interest first, irrespective of this target.
    #[serde(default)]
    pub owner_principal_target: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedPaymentPreview {
    pub payment: DistributedLoanPayment,
    pub advances: Vec<DistributedOwnerAdvance>,
    pub terms: DistributedCashTerms,
    pub result: DistributedCashResult,
}

struct Row {
    id: String,
    principal: Decimal,
    interest: Decimal,
    cash: Decimal,
    paid_principal: Decimal,
    paid_interest: Decimal,
    owner_principal: Decimal,
    owner_interest: Decimal,
}

impl Row {
    fn remaining_interest(&self) -> Decimal {
        self.interest - self.paid_interest
    }

    fn remaining_principal(&self) -> Decimal {
        self.principal - self.paid_principal
    }
}

/// Propose one new bank payment. This is a calculation, not confirmation
/// that a bank accepted the payment or applied the same components.
pub fn preview_distributed_payment(
    base: &DistributedCashTerms,
    request: &DistributedPaymentRequest,
) -> Result<DistributedPaymentPreview, CalculationError> {
    let owner = base.owner.owner_id.as_str();
    let currency = base.owner.loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let owner_funding = request.owner_funding.checked(currency, "взнос заёмщика")?;
    check_horizon(base.owner.loan.as_of, request.date)?;
    // Reject malformed original history before extending its evaluation date.
    calculate_distributed_cash(base)?;
    let mut terms = base.clone();
    terms.owner.loan.as_of = request.date;
    let before = calculate_distributed_cash(&terms)?;
    let bank = &before.owner.loan;
    let mut funding = BTreeMap::new();
    if request.participant_funding.len() > bank.participants.len() {
        return Err(CalculationError::TooManyEvents);
    }
    let mut total = owner_funding;
    for entry in &request.participant_funding {
        let amount = entry.amount.checked(currency, "взнос участника")?;
        let available = before
            .participants
            .iter()
            .find(|position| position.participant_id == entry.participant_id)
            .map(|position| position.unapplied.amount)
            .ok_or(CalculationError::InvalidTerms("участник платежа"))?;
        if amount.is_zero()
            || amount > available
            || funding
                .insert(entry.participant_id.as_str(), amount)
                .is_some()
        {
            return Err(CalculationError::InvalidTerms("взнос участника"));
        }
        total += amount;
    }
    check_amount(total, "общий платёж")?;
    if total.is_zero() || total > bank.bank_principal.amount + bank.bank_interest.amount {
        return Err(CalculationError::InvalidAmount("общий платёж"));
    }
    let bank_interest = total.min(bank.bank_interest.amount);
    let bank_principal = total - bank_interest;
    let mut rows: Vec<_> = bank
        .participants
        .iter()
        .map(|balance| {
            let cash = funding
                .get(balance.participant_id.as_str())
                .copied()
                .unwrap_or_default();
            Row {
                id: balance.participant_id.clone(),
                principal: balance.principal.amount,
                interest: balance.interest.amount,
                cash,
                paid_principal: Decimal::ZERO,
                paid_interest: Decimal::ZERO,
                owner_principal: Decimal::ZERO,
                owner_interest: Decimal::ZERO,
            }
        })
        .collect();
    allocate(&mut rows, request, bank_interest, owner_funding)?;

    let index = terms.owner.loan.payments.len();
    let mut advances = Vec::new();
    let mut allocations = Vec::new();
    for row in rows {
        if row.paid_principal + row.paid_interest > Decimal::ZERO {
            allocations.push(DistributedLoanAllocation {
                participant_id: row.id.clone(),
                principal: money(row.paid_principal),
                interest: money(row.paid_interest),
            });
        }
        if row.id != owner && row.owner_principal + row.owner_interest > Decimal::ZERO {
            advances.push(DistributedOwnerAdvance {
                bank_payment_index: index,
                participant_id: row.id,
                principal: money(row.owner_principal),
                interest: money(row.owner_interest),
            });
        }
    }
    let payment = DistributedLoanPayment {
        date: request.date,
        bank_principal: money(bank_principal),
        bank_interest: money(bank_interest),
        allocations,
    };
    terms.owner.loan.payments.push(payment.clone());
    terms.owner.advances.extend(advances.iter().cloned());
    let result = calculate_distributed_cash(&terms)?;
    if result.owner.owner_paid_bank.amount - before.owner.owner_paid_bank.amount != owner_funding {
        return Err(CalculationError::InvalidTerms(
            "источник банковского платежа",
        ));
    }

    Ok(DistributedPaymentPreview {
        payment,
        advances,
        terms,
        result,
    })
}

fn allocate(
    rows: &mut [Row],
    request: &DistributedPaymentRequest,
    bank_interest: Decimal,
    owner_funding: Decimal,
) -> Result<(), CalculationError> {
    for row in rows.iter_mut() {
        row.paid_interest = row.cash.min(row.interest);
        row.cash -= row.paid_interest;
    }
    let paid: Decimal = rows.iter().map(|row| row.paid_interest).sum();
    let owner_interest = bank_interest - paid;
    // Cash earmarked for one participant cannot pay another's interest.
    // If the bank needs more interest than the owner can fund, reject.
    if owner_interest > owner_funding {
        return Err(CalculationError::InvalidTerms(
            "не хватает средств на проценты других участников",
        ));
    }
    let weights: Vec<_> = rows.iter().map(Row::remaining_interest).collect();
    let parts = proportional(owner_interest, &weights)?;
    for (row, amount) in rows.iter_mut().zip(parts) {
        row.owner_interest = amount;
        row.paid_interest += amount;
        if row.cash > row.principal {
            return Err(CalculationError::InvalidAmount(
                "взнос сверх долга участника",
            ));
        }
        row.paid_principal = row.cash;
    }
    let owner_principal = owner_funding - owner_interest;
    let weights: Vec<_> = rows.iter().map(Row::remaining_principal).collect();
    let parts = match &request.owner_principal_target {
        Some(id) => {
            let index = rows
                .iter()
                .position(|row| &row.id == id)
                .ok_or(CalculationError::InvalidTerms("получатель взноса заёмщика"))?;
            if owner_principal > weights[index] {
                return Err(CalculationError::InvalidAmount("взнос заёмщика сверх доли"));
            }
            let mut parts = vec![Decimal::ZERO; rows.len()];
            parts[index] = owner_principal;
            parts
        }
        None => proportional(owner_principal, &weights)?,
    };
    for (row, amount) in rows.iter_mut().zip(parts) {
        row.owner_principal = amount;
        row.paid_principal += amount;
    }
    Ok(())
}

fn minor_units(mut amount: Decimal) -> i128 {
    amount.rescale(2);
    amount.mantissa()
}

/// Largest-remainder allocation by exact outstanding minor units.
/// Input order is the stable participant-ID order of the validated loan.
fn proportional(amount: Decimal, weights: &[Decimal]) -> Result<Vec<Decimal>, CalculationError> {
    let amount = minor_units(amount);
    let total: i128 = weights.iter().copied().map(minor_units).sum();
    if amount < 0 || amount > total {
        return Err(CalculationError::InvalidAmount("распределяемая сумма"));
    }
    if amount == 0 {
        return Ok(vec![Decimal::ZERO; weights.len()]);
    }
    let mut parts: Vec<_> = weights
        .iter()
        .enumerate()
        .map(|(index, weight)| {
            let numerator = amount * minor_units(*weight);
            (index, numerator / total, numerator % total)
        })
        .collect();
    let floors: i128 = parts.iter().map(|part| part.1).sum();
    let leftover = usize::try_from(amount - floors)
        .map_err(|_| CalculationError::InvalidTerms("округление платежа"))?;
    parts.sort_unstable_by_key(|&(index, _, remainder)| (Reverse(remainder), index));
    for part in parts.iter_mut().take(leftover) {
        part.1 += 1;
    }
    parts.sort_unstable_by_key(|part| part.0);
    Ok(parts
        .into_iter()
        .map(|(_, cents, _)| Decimal::from_i128_with_scale(cents, 2))
        .collect())
}
