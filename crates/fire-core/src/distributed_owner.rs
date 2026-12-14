use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::distributed_loan::{
    DistributedLoanResult, DistributedLoanTerms, calculate_distributed_loan,
};
use crate::loan_balance::MAX_LOAN_PAYMENTS;
use crate::money::check_amount;
use crate::{CalculationError, Money};

/// The owner funds part of another participant's confirmed bank allocation.
/// The remainder of that allocation is funded by the participant.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedOwnerAdvance {
    pub bank_payment_index: usize,
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
}

/// Direct reimbursement to the owner, never a bank payment.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedOwnerReimbursement {
    pub date: NaiveDate,
    pub participant_id: String,
    pub principal: Money,
    pub interest: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedOwnerTerms {
    pub loan: DistributedLoanTerms,
    pub owner_id: String,
    #[serde(default)]
    pub advances: Vec<DistributedOwnerAdvance>,
    #[serde(default)]
    pub reimbursements: Vec<DistributedOwnerReimbursement>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedOwnerClaim {
    pub participant_id: String,
    pub principal: Money,
    /// Reimbursement of paid bank interest, not newly accrued private interest.
    pub interest: Money,
    pub total_obligation: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedOwnerResult {
    pub loan: DistributedLoanResult,
    pub claims: Vec<DistributedOwnerClaim>,
    pub owner_paid_bank: Money,
    pub owner_advanced: Money,
    pub owner_bank_principal_paid_for_others: Money,
    pub owner_reimbursed: Money,
    pub owner_claims_total: Money,
    pub owner_net_cash_outflow: Money,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_refinance_fees: Option<Money>,
}

#[derive(Clone, Copy, Default)]
struct Split {
    principal: Decimal,
    interest: Decimal,
}

impl Split {
    fn total(self) -> Decimal {
        self.principal + self.interest
    }

    fn add(&mut self, other: Self) {
        self.principal += other.principal;
        self.interest += other.interest;
    }
}

/// Interest-free reimbursement model. On the same date, all bank payments
/// are applied before direct reimbursements. No implicit debt forgiveness.
pub fn calculate_distributed_owner(
    terms: &DistributedOwnerTerms,
) -> Result<DistributedOwnerResult, CalculationError> {
    let owner = terms.owner_id.as_str();
    if owner.is_empty() || owner.len() > 128 || owner.trim() != owner {
        return Err(CalculationError::InvalidTerms("идентификатор заёмщика"));
    }
    let loan = calculate_distributed_loan(&terms.loan)?;
    if terms.advances.len() > MAX_LOAN_PAYMENTS * 100
        || terms.reimbursements.len() > MAX_LOAN_PAYMENTS
    {
        return Err(CalculationError::TooManyEvents);
    }
    let grouped = validate_advances(terms)?;
    validate_reimbursements(terms)?;
    let currency = terms.loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let mut claims = BTreeMap::new();
    let mut advanced = Split::default();
    let mut paid_bank = Split::default();
    let mut reimbursed = Split::default();
    let mut repayments = terms.reimbursements.iter().peekable();

    for (index, payment) in terms.loan.payments.iter().enumerate() {
        while repayments
            .peek()
            .is_some_and(|repayment| repayment.date < payment.date)
        {
            reimburse(&mut claims, &mut reimbursed, repayments.next().unwrap())?;
        }
        for allocation in &payment.allocations {
            if allocation.participant_id == owner {
                paid_bank.add(Split {
                    principal: allocation.principal.amount,
                    interest: allocation.interest.amount,
                });
            }
        }
        for advance in &grouped[index] {
            let split = Split {
                principal: advance.principal.amount,
                interest: advance.interest.amount,
            };
            claims
                .entry(advance.participant_id.clone())
                .or_insert_with(Split::default)
                .add(split);
            advanced.add(split);
            paid_bank.add(split);
        }
    }
    for repayment in repayments {
        reimburse(&mut claims, &mut reimbursed, repayment)?;
    }

    let outstanding: Decimal = claims.values().map(|split| split.total()).sum();
    if outstanding != advanced.total() - reimbursed.total() {
        return Err(CalculationError::InvalidTerms("остаток взаиморасчётов"));
    }
    let claims = loan
        .participants
        .iter()
        .filter(|balance| balance.participant_id != owner)
        .map(|balance| {
            let claim = claims
                .get(&balance.participant_id)
                .copied()
                .unwrap_or_default();
            DistributedOwnerClaim {
                participant_id: balance.participant_id.clone(),
                principal: money(claim.principal),
                interest: money(claim.interest),
                total_obligation: money(
                    balance.principal.amount + balance.interest.amount + claim.total(),
                ),
            }
        })
        .collect();

    let fees: Decimal = terms
        .loan
        .refinancings
        .iter()
        .map(|event| event.owner_cash_fee.amount)
        .sum();
    check_amount(fees, "комиссии рефинансирования")?;
    Ok(DistributedOwnerResult {
        loan,
        claims,
        owner_paid_bank: money(paid_bank.total()),
        owner_advanced: money(advanced.total()),
        owner_bank_principal_paid_for_others: money(advanced.principal),
        owner_reimbursed: money(reimbursed.total()),
        owner_claims_total: money(outstanding),
        owner_net_cash_outflow: money(paid_bank.total() - reimbursed.total() + fees),
        owner_refinance_fees: (!fees.is_zero()).then(|| money(fees)),
    })
}

fn validate_advances(
    terms: &DistributedOwnerTerms,
) -> Result<Vec<Vec<&DistributedOwnerAdvance>>, CalculationError> {
    let currency = terms.loan.principal.currency;
    let mut grouped = vec![Vec::new(); terms.loan.payments.len()];
    let mut seen = BTreeSet::new();
    for advance in &terms.advances {
        let payment = terms
            .loan
            .payments
            .get(advance.bank_payment_index)
            .ok_or(CalculationError::InvalidTerms("индекс банковского платежа"))?;
        let allocation = payment
            .allocations
            .iter()
            .find(|allocation| allocation.participant_id == advance.participant_id)
            .ok_or(CalculationError::InvalidTerms(
                "участник банковского платежа",
            ))?;
        let principal = advance.principal.checked(currency, "аванс тела долга")?;
        let interest = advance.interest.checked(currency, "аванс процентов")?;
        if advance.participant_id == terms.owner_id
            || !seen.insert((advance.bank_payment_index, advance.participant_id.as_str()))
            || principal > allocation.principal.amount
            || interest > allocation.interest.amount
            || (principal + interest).is_zero()
        {
            return Err(CalculationError::InvalidTerms("аванс за участника"));
        }
        grouped[advance.bank_payment_index].push(advance);
    }
    Ok(grouped)
}

fn validate_reimbursements(terms: &DistributedOwnerTerms) -> Result<(), CalculationError> {
    let currency = terms.loan.principal.currency;
    let mut preceding = terms.loan.balance_on;
    for repayment in &terms.reimbursements {
        if !(preceding..=terms.loan.as_of).contains(&repayment.date) {
            return Err(CalculationError::InvalidDate("даты возврата авансов"));
        }
        let principal = repayment.principal.checked(currency, "возврат тела")?;
        let interest = repayment.interest.checked(currency, "возврат процентов")?;
        if (principal + interest).is_zero() || repayment.participant_id == terms.owner_id {
            return Err(CalculationError::InvalidTerms("возврат аванса"));
        }
        preceding = repayment.date;
    }
    Ok(())
}

fn reimburse(
    claims: &mut BTreeMap<String, Split>,
    reimbursed: &mut Split,
    repayment: &DistributedOwnerReimbursement,
) -> Result<(), CalculationError> {
    let claim = claims
        .get_mut(&repayment.participant_id)
        .ok_or(CalculationError::InvalidTerms("нет аванса для возврата"))?;
    let split = Split {
        principal: repayment.principal.amount,
        interest: repayment.interest.amount,
    };
    if split.principal > claim.principal || split.interest > claim.interest {
        return Err(CalculationError::InvalidTerms("возврат сверх аванса"));
    }
    claim.principal -= split.principal;
    claim.interest -= split.interest;
    reimbursed.add(split);
    Ok(())
}
