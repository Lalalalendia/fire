use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{DistributedCashTerms, Money, calculate_distributed_cash};
use rust_decimal::Decimal;
use serde::Deserialize;
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use crate::cabinet::objects::distributed_loans::reconciliation;

use super::{ApiError, Component, Line, Report, Source};

#[derive(Deserialize)]
struct Contract {
    bank_object_id: Uuid,
    starts_on: NaiveDate,
}

#[derive(sqlx::FromRow)]
struct Loan {
    id: Uuid,
    label: String,
    revision: i64,
    borrower_id: Uuid,
    terms: Json<DistributedCashTerms>,
    contracts: Json<Vec<Contract>>,
}

pub(super) struct Coverage {
    pub(super) loan_id: Uuid,
    pub(super) date: NaiveDate,
    pub(super) principal: Money,
    pub(super) interest: Money,
}

// The current terms are authoritative for recorded events. A past report
// replays their prefix; after the saved date we do not invent repayments
// or accrual and explicitly mark the saved balance stale.
fn at(mut terms: DistributedCashTerms, on: NaiveDate) -> DistributedCashTerms {
    let loan = &mut terms.owner.loan;
    loan.as_of = loan.as_of.min(on);
    let date = loan.as_of;
    loan.payments.retain(|payment| payment.date <= date);
    loan.refinancings.retain(|event| event.date <= date);
    loan.rate_changes.retain(|event| event.effective_on <= date);
    let count = loan.payments.len();
    terms
        .owner
        .advances
        .retain(|advance| advance.bank_payment_index < count);
    terms
        .owner
        .reimbursements
        .retain(|event| event.date <= date);
    terms.movements.retain(|event| event.date <= date);
    if let Some(private) = &mut terms.private_terms {
        private
            .agreements
            .retain(|event| event.bank_payment_index < count);
        private.interest_payments.retain(|event| event.date <= date);
    }
    terms
}

pub(super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    report: &mut Report,
    accounts: &BTreeSet<Uuid>,
) -> Result<BTreeMap<Uuid, Coverage>, ApiError> {
    let scope = report.scope;
    let rows: Vec<Loan> = sqlx::query_as(
        "SELECT d.id,d.label,d.revision,d.borrower_id,r.terms,
            (SELECT coalesce(jsonb_agg(jsonb_build_object('bank_object_id',c.bank_object_id,
                'starts_on',c.starts_on) ORDER BY c.contract_index),'[]'::jsonb)
             FROM distributed_loan_contracts c WHERE c.profile_id=d.profile_id
               AND c.loan_id=d.id) AS contracts
         FROM financial_situation_members m
         JOIN distributed_loans d ON d.profile_id=m.profile_id AND d.id=m.distributed_loan_id
         JOIN distributed_loan_revisions r ON r.profile_id=d.profile_id AND r.loan_id=d.id
           AND r.revision=d.revision
         WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.revision=$3
           AND m.valid_from<=$4 AND (m.valid_until IS NULL OR $4<m.valid_until)
         ORDER BY d.id",
    )
    .bind(scope.profile)
    .bind(scope.situation)
    .bind(scope.revision)
    .bind(scope.date)
    .fetch_all(&mut **tx)
    .await?;
    let mut coverage = BTreeMap::new();
    for row in rows {
        let source = Source {
            kind: "distributed_loan",
            id: row.id,
            label: row.label,
            revision: Some(row.revision),
        };
        if scope.date < row.terms.0.owner.loan.balance_on {
            report.warn(&source, "before_opening");
            continue;
        }
        let terms = at(row.terms.0, scope.date);
        let date = terms.owner.loan.as_of;
        let result = calculate_distributed_cash(&terms).map_err(|_| ApiError::Internal)?;
        let bank = &result.owner.loan;
        let currency = bank.bank_principal.currency;
        let money = |amount| Money::new(amount, currency);
        let borrower = scope.person == row.borrower_id;
        let person = scope.person.to_string();
        let gross = bank.bank_principal.amount + bank.bank_interest.amount;
        let economic = bank
            .participants
            .iter()
            .find(|balance| balance.participant_id == person)
            .map_or(Decimal::ZERO, |balance| {
                balance.principal.amount + balance.interest.amount
            });
        if date < scope.date {
            report.warn(&source, "stale_distributed_balance");
        }
        let events = reconciliation::events(&terms);
        let mut reconciled = events.is_empty();
        if !events.is_empty() && borrower {
            let matched =
                reconciliation::coverage(&mut **tx, scope.profile, row.id, row.revision, date)
                    .await?;
            let valid = events
                .iter()
                .filter(|event| matched.contains_key(&event.key))
                .count();
            let in_scope = events
                .iter()
                .filter(|event| {
                    matched
                        .get(&event.key)
                        .is_some_and(|id| accounts.contains(id))
                })
                .count();
            report.reconciliation.push(serde_json::json!({
                "loan_id":row.id,"label":source.label,"revision":row.revision,"through":date,
                "events":events.len(),"matched":valid,"in_scope":in_scope
            }));
            if valid != events.len() {
                report.warn(&source, "distributed_cash_unreconciled");
            }
            if in_scope != valid {
                report.warn(&source, "distributed_cash_outside_scope");
            }
            reconciled = in_scope == events.len();
        } else if !events.is_empty() {
            report.warn(&source, "participant_cash_not_reconciled");
        }
        report.push(Line {
            source: source.clone(),
            component: Component::BankDebt,
            valued_on: date,
            basis: "distributed_replay",
            gross: money(gross),
            included: money(if borrower { gross } else { Decimal::ZERO }),
            economic_bank_debt: Some(money(economic)),
            counterparty_id: Some(row.borrower_id),
        })?;
        let active: Vec<_> = row
            .contracts
            .0
            .into_iter()
            .filter(|contract| contract.starts_on <= date)
            .collect();
        let (last, closed) = active.split_last().ok_or(ApiError::Internal)?;
        for contract in closed.iter().chain(std::iter::once(last)) {
            let current = contract.bank_object_id == last.bank_object_id;
            let item = Coverage {
                loan_id: row.id,
                date,
                principal: if current {
                    bank.bank_principal
                } else {
                    money(Decimal::ZERO)
                },
                interest: if current {
                    bank.bank_interest
                } else {
                    money(Decimal::ZERO)
                },
            };
            if coverage.insert(contract.bank_object_id, item).is_some() {
                return Err(ApiError::Internal);
            }
        }
        for claim in &result.owner.claims {
            if !borrower && claim.participant_id != person {
                continue;
            }
            let counterparty = if borrower {
                claim
                    .participant_id
                    .parse()
                    .map_err(|_| ApiError::Internal)?
            } else {
                row.borrower_id
            };
            // total_obligation already contains bank-backed debt and personal
            // advances. Add private interest only via the private result.
            let value = result
                .private
                .as_ref()
                .and_then(|private| {
                    private
                        .participants
                        .iter()
                        .find(|item| item.participant_id == claim.participant_id)
                })
                .map_or(claim.total_obligation, |item| item.total_obligation);
            report.push(Line {
                source: source.clone(),
                component: if borrower {
                    Component::Receivable
                } else {
                    Component::PersonalDebt
                },
                valued_on: date,
                basis: "nominal_claim",
                gross: value,
                included: value,
                economic_bank_debt: None,
                counterparty_id: Some(counterparty),
            })?;
        }
        if borrower && !result.cash_held.amount.is_zero() {
            report.push(Line {
                source: source.clone(),
                component: Component::HeldLiability,
                valued_on: date,
                basis: "participant_funds_held",
                gross: result.cash_held,
                included: result.cash_held,
                economic_bank_debt: None,
                counterparty_id: None,
            })?;
            // A confirmed receipt remains in the journal, never a new asset.
            if !reconciled {
                report.warn(&source, "held_cash_unreconciled");
            }
        } else if !borrower
            && let Some(position) = result
                .participants
                .iter()
                .find(|row| row.participant_id == person)
            && !position.unapplied.amount.is_zero()
        {
            report.push(Line {
                source,
                component: Component::Receivable,
                valued_on: date,
                basis: "participant_funds_held",
                gross: position.unapplied,
                included: position.unapplied,
                economic_bank_debt: None,
                counterparty_id: Some(row.borrower_id),
            })?;
        }
    }
    Ok(coverage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn replay_prefix_never_projects_beyond_saved_date() {
        let terms: DistributedCashTerms = serde_json::from_value(json!({
            "owner":{"owner_id":"owner","loan":{"principal":{"amount":"1000","currency":"RUB"},
                "shares":[{"participant_id":"a","principal":{"amount":"1000","currency":"RUB"}}],
                "annual_percent":"0","balance_on":"2026-01-01","as_of":"2026-01-10",
                "day_count":"actual_365_fixed","payments":[{"date":"2026-01-10",
                    "bank_principal":{"amount":"100","currency":"RUB"},"bank_interest":{"amount":"0","currency":"RUB"},
                    "allocations":[{"participant_id":"a","principal":{"amount":"100","currency":"RUB"},
                    "interest":{"amount":"0","currency":"RUB"}}]}]},
                "advances":[{"bank_payment_index":0,"participant_id":"a","principal":{"amount":"100","currency":"RUB"},
                    "interest":{"amount":"0","currency":"RUB"}}]},
            "movements":[]
        }))
        .unwrap();
        let date = |day| NaiveDate::from_ymd_opt(2026, 1, day).unwrap();
        let past = at(terms.clone(), date(9));
        assert!(past.owner.loan.payments.is_empty());
        assert!(past.owner.advances.is_empty());
        let past = calculate_distributed_cash(&past).unwrap();
        assert_eq!(past.owner.loan.bank_principal.amount, Decimal::from(1000));
        let later = at(terms, date(20));
        assert_eq!(later.owner.loan.as_of, date(10));
        let later = calculate_distributed_cash(&later).unwrap();
        assert_eq!(later.owner.loan.bank_principal.amount, Decimal::from(900));
    }
}
