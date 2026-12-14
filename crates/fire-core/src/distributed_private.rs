use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::day_count::{InterestDayCount, WeightedInterest};
use crate::distributed_owner::{DistributedOwnerResult, DistributedOwnerTerms};
use crate::loan_balance::MAX_LOAN_PAYMENTS;
use crate::money::{check_amount, check_horizon, check_rate};
use crate::{CalculationError, Money};

/// Explicit terms for one personal advance, not a change to the bank APR.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedPrivateAgreement {
    pub bank_payment_index: usize,
    pub participant_id: String,
    pub due_on: Option<NaiveDate>,
    pub annual_percent: Decimal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DistributedPrivateInterestPayment {
    pub id: String,
    pub bank_payment_index: usize,
    pub participant_id: String,
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct DistributedPrivateTerms {
    #[serde(default)]
    pub agreements: Vec<DistributedPrivateAgreement>,
    #[serde(default)]
    pub interest_payments: Vec<DistributedPrivateInterestPayment>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedPrivateLot {
    pub bank_payment_index: usize,
    pub participant_id: String,
    pub opened_on: NaiveDate,
    pub due_on: Option<NaiveDate>,
    pub agreement_recorded: bool,
    pub annual_percent: Decimal,
    pub principal: Money,
    pub bank_interest_advanced: Money,
    pub private_interest_due: Money,
    pub private_interest_paid: Money,
    pub overdue: Money,
    pub overdue_days: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedPrivateParticipant {
    pub participant_id: String,
    pub remaining_claims: Money,
    pub private_interest_due: Money,
    pub private_interest_paid: Money,
    pub overdue: Money,
    pub undated_claims: Money,
    /// Bank-backed debt, unreimbursed advances and unpaid private interest.
    pub total_obligation: Money,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedPrivateResult {
    pub lots: Vec<DistributedPrivateLot>,
    pub participants: Vec<DistributedPrivateParticipant>,
    pub remaining_claims: Money,
    pub private_interest_due: Money,
    pub private_interest_paid: Money,
    pub overdue: Money,
    pub undated_claims: Money,
    pub owner_net_cash_outflow_after_interest: Money,
}

type Key<'a> = (&'a str, usize);

struct Lot<'a> {
    key: Key<'a>,
    opened: NaiveDate,
    due: Option<NaiveDate>,
    recorded: bool,
    rate: Decimal,
    principal: Decimal,
    bank_interest: Decimal,
    paid: Decimal,
    last: NaiveDate,
    accrual: WeightedInterest,
}

impl Lot<'_> {
    fn accrue(&mut self, date: NaiveDate, basis: InterestDayCount) {
        self.accrual = self.accrual.add(
            basis
                .factor(self.rate, self.last, date)
                .weighted(self.principal),
        );
        self.last = date;
    }

    fn unpaid_interest(&self) -> Result<Decimal, CalculationError> {
        let amount = self.accrual.rounded() - self.paid;
        check_amount(amount, "внутренние проценты")?;
        Ok(amount)
    }
}

#[derive(Default)]
struct PersonTotals {
    principal: Decimal,
    bank_interest: Decimal,
    private_interest: Decimal,
    paid: Decimal,
    overdue: Decimal,
    undated: Decimal,
}

enum Event {
    Reimburse(usize),
    Interest(usize),
}

/// Existing owner reimbursements reduce the oldest advance of the same
/// participant and component first. Private interest is not capitalized.
/// A missing agreement retains the previous interest-free model, but
/// a missing due date is not evidence that the debt is current.
pub(crate) fn calculate_private(
    terms: &DistributedOwnerTerms,
    owner: &DistributedOwnerResult,
    private: &DistributedPrivateTerms,
) -> Result<DistributedPrivateResult, CalculationError> {
    if private.agreements.len() > terms.advances.len()
        || private.interest_payments.len() > MAX_LOAN_PAYMENTS
    {
        return Err(CalculationError::TooManyEvents);
    }
    let loan = &terms.loan;
    let currency = loan.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let basis = loan.day_count;
    let mut agreements = BTreeMap::new();
    for agreement in &private.agreements {
        check_rate(agreement.annual_percent, 200, "внутренняя ставка")?;
        let key = (
            agreement.participant_id.as_str(),
            agreement.bank_payment_index,
        );
        if agreements.insert(key, agreement).is_some() {
            return Err(CalculationError::InvalidTerms("повтор соглашения"));
        }
    }

    let mut lots = BTreeMap::new();
    for advance in &terms.advances {
        let key = (advance.participant_id.as_str(), advance.bank_payment_index);
        let opened = loan.payments[advance.bank_payment_index].date;
        let agreement = agreements.remove(&key);
        let due = agreement.and_then(|value| value.due_on);
        if let Some(date) = due {
            check_horizon(opened, date)?;
        }
        let rate = agreement.map_or(Decimal::ZERO, |value| value.annual_percent);
        lots.insert(
            key,
            Lot {
                key,
                opened,
                due,
                recorded: agreement.is_some(),
                rate,
                principal: advance.principal.amount,
                bank_interest: advance.interest.amount,
                paid: Decimal::ZERO,
                last: opened,
                accrual: basis.factor(rate, opened, opened).weighted(Decimal::ZERO),
            },
        );
    }
    if !agreements.is_empty() {
        return Err(CalculationError::InvalidTerms("соглашение без аванса"));
    }

    let mut events = Vec::new();
    for (index, repayment) in terms.reimbursements.iter().enumerate() {
        events.push((repayment.date, 0, Event::Reimburse(index)));
    }
    let mut ids = BTreeSet::new();
    for (index, payment) in private.interest_payments.iter().enumerate() {
        let key = (payment.participant_id.as_str(), payment.bank_payment_index);
        let lot = lots
            .get(&key)
            .ok_or(CalculationError::InvalidTerms("проценты без аванса"))?;
        if payment.id.is_empty()
            || payment.id.len() > 128
            || payment.id.trim() != payment.id
            || !ids.insert(payment.id.as_str())
            || !lot.recorded
        {
            return Err(CalculationError::InvalidTerms(
                "платёж внутренних процентов",
            ));
        }
        if !(lot.opened..=loan.as_of).contains(&payment.date) {
            return Err(CalculationError::InvalidDate("платёж внутренних процентов"));
        }
        if payment
            .amount
            .checked(currency, "платёж внутренних процентов")?
            .is_zero()
        {
            return Err(CalculationError::InvalidAmount(
                "платёж внутренних процентов",
            ));
        }
        events.push((payment.date, 1, Event::Interest(index)));
    }
    events.sort_by_key(|event| (event.0, event.1));
    for (date, _, event) in events {
        match event {
            Event::Reimburse(index) => {
                let repayment = &terms.reimbursements[index];
                let participant = repayment.participant_id.as_str();
                let mut principal = repayment.principal.amount;
                let mut interest = repayment.interest.amount;
                for (_, lot) in lots.range_mut((participant, 0)..=(participant, usize::MAX)) {
                    if lot.opened > date {
                        break;
                    }
                    let amount = principal.min(lot.principal);
                    if !amount.is_zero() {
                        lot.accrue(date, basis);
                        lot.principal -= amount;
                        principal -= amount;
                    }
                    let amount = interest.min(lot.bank_interest);
                    lot.bank_interest -= amount;
                    interest -= amount;
                    if principal.is_zero() && interest.is_zero() {
                        break;
                    }
                }
                if !principal.is_zero() || !interest.is_zero() {
                    return Err(CalculationError::InvalidTerms("возврат сверх аванса"));
                }
            }
            Event::Interest(index) => {
                let payment = &private.interest_payments[index];
                let key = (payment.participant_id.as_str(), payment.bank_payment_index);
                let lot = lots
                    .get_mut(&key)
                    .ok_or(CalculationError::InvalidTerms("проценты без аванса"))?;
                lot.accrue(date, basis);
                if payment.amount.amount > lot.unpaid_interest()? {
                    return Err(CalculationError::InvalidAmount("возврат сверх процентов"));
                }
                lot.paid += payment.amount.amount;
            }
        }
    }

    let mut principal_total = Decimal::ZERO;
    let mut bank_interest_total = Decimal::ZERO;
    let mut interest_due = Decimal::ZERO;
    let mut interest_paid = Decimal::ZERO;
    let mut overdue_total = Decimal::ZERO;
    let mut undated = Decimal::ZERO;
    let mut results = Vec::with_capacity(lots.len());
    let mut people = BTreeMap::<_, PersonTotals>::new();
    for (_, mut lot) in lots {
        lot.accrue(loan.as_of, basis);
        let interest = lot.unpaid_interest()?;
        let remaining = lot.principal + lot.bank_interest + interest;
        let days = lot.due.map(|date| (loan.as_of - date).num_days().max(0));
        let overdue = if days.is_some_and(|days| days > 0) {
            remaining
        } else {
            Decimal::ZERO
        };
        let undated_amount = if lot.due.is_none() {
            remaining
        } else {
            Decimal::ZERO
        };
        undated += undated_amount;
        let person = people.entry(lot.key.0).or_default();
        person.principal += lot.principal;
        person.bank_interest += lot.bank_interest;
        person.private_interest += interest;
        person.paid += lot.paid;
        person.overdue += overdue;
        person.undated += undated_amount;
        principal_total += lot.principal;
        bank_interest_total += lot.bank_interest;
        interest_due += interest;
        interest_paid += lot.paid;
        overdue_total += overdue;
        results.push(DistributedPrivateLot {
            bank_payment_index: lot.key.1,
            participant_id: lot.key.0.to_owned(),
            opened_on: lot.opened,
            due_on: lot.due,
            agreement_recorded: lot.recorded,
            annual_percent: lot.rate,
            principal: money(lot.principal),
            bank_interest_advanced: money(lot.bank_interest),
            private_interest_due: money(interest),
            private_interest_paid: money(lot.paid),
            overdue: money(overdue),
            overdue_days: days.filter(|_| !remaining.is_zero()),
        });
    }

    let base_claims = principal_total + bank_interest_total;
    if base_claims != owner.owner_claims_total.amount {
        return Err(CalculationError::InvalidTerms("остаток личных авансов"));
    }
    let mut participants = Vec::with_capacity(owner.claims.len());
    for claim in &owner.claims {
        let totals = people
            .remove(claim.participant_id.as_str())
            .unwrap_or_default();
        if totals.principal != claim.principal.amount
            || totals.bank_interest != claim.interest.amount
        {
            return Err(CalculationError::InvalidTerms(
                "остаток личных авансов участника",
            ));
        }
        participants.push(DistributedPrivateParticipant {
            participant_id: claim.participant_id.clone(),
            remaining_claims: money(
                totals.principal + totals.bank_interest + totals.private_interest,
            ),
            private_interest_due: money(totals.private_interest),
            private_interest_paid: money(totals.paid),
            overdue: money(totals.overdue),
            undated_claims: money(totals.undated),
            total_obligation: money(claim.total_obligation.amount + totals.private_interest),
        });
    }
    if !people.is_empty() {
        return Err(CalculationError::InvalidTerms(
            "неизвестный участник аванса",
        ));
    }
    Ok(DistributedPrivateResult {
        lots: results,
        participants,
        remaining_claims: money(base_claims + interest_due),
        private_interest_due: money(interest_due),
        private_interest_paid: money(interest_paid),
        overdue: money(overdue_total),
        undated_claims: money(undated),
        owner_net_cash_outflow_after_interest: money(
            owner.owner_net_cash_outflow.amount - interest_paid,
        ),
    })
}
