use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashTerms,
    DistributedLoanShare, DistributedLoanTerms, DistributedOwnerTerms,
    DistributedParticipantFunding, DistributedPaymentRequest, InterestDayCount, Money,
    preview_distributed_payment,
};
use rust_decimal::Decimal;

fn rub(value: i64) -> Money {
    Money::new(Decimal::from(value), Currency::Rub)
}

fn cents(value: i64) -> Money {
    Money::new(Decimal::new(value, 2), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn base() -> DistributedCashTerms {
    DistributedCashTerms {
        owner: DistributedOwnerTerms {
            owner_id: "owner".into(),
            loan: DistributedLoanTerms {
                principal: rub(2_000_000),
                shares: ["A", "B"]
                    .into_iter()
                    .map(|id| DistributedLoanShare {
                        participant_id: id.into(),
                        principal: rub(1_000_000),
                    })
                    .collect(),
                annual_percent: Decimal::from(21),
                rate_changes: vec![],
                balance_on: date(1),
                as_of: date(1),
                day_count: InterestDayCount::Actual365Fixed,
                refinancings: vec![],
                payments: vec![],
            },
            advances: vec![],
            reimbursements: vec![],
        },
        movements: vec![],
        private_terms: None,
    }
}

fn request(day: u32, owner_funding: Money) -> DistributedPaymentRequest {
    DistributedPaymentRequest {
        date: date(day),
        participant_funding: vec![],
        owner_funding,
        owner_principal_target: None,
    }
}

fn receipt(terms: &mut DistributedCashTerms, id: &str, amount: Money) {
    terms.movements.push(DistributedCashMovement {
        id: format!("receipt-{id}"),
        participant_id: id.into(),
        date: date(1),
        amount,
        kind: DistributedCashKind::Receipt,
    });
}

fn funding(id: &str, amount: Money) -> DistributedParticipantFunding {
    DistributedParticipantFunding {
        participant_id: id.into(),
        amount,
    }
}

#[test]
fn proportional_owner_payment_preserves_claims_and_rounds_exactly() {
    let terms = base();
    let result = preview_distributed_payment(&terms, &request(11, rub(300_000))).unwrap();
    // Independent ACT/365 fixture: 2,000,000 * .21 * 10 / 365.
    assert_eq!(result.payment.bank_interest, cents(1_150_685));
    assert_eq!(result.payment.bank_principal, cents(28_849_315));
    assert_eq!(result.payment.allocations[0].principal, cents(14_424_658));
    assert_eq!(result.payment.allocations[1].principal, cents(14_424_657));
    assert_eq!(result.result.owner.loan.bank_principal, cents(171_150_685));
    assert_eq!(result.result.owner.owner_claims_total, rub(300_000));
    assert_eq!(result.result.owner.owner_paid_bank, rub(300_000));
    assert!(terms.owner.loan.payments.is_empty());
    assert_eq!(result.terms.owner.loan.payments.len(), 1);
}

#[test]
fn target_applies_only_to_owner_principal() {
    let mut req = request(11, rub(300_000));
    req.owner_principal_target = Some("B".into());
    let result = preview_distributed_payment(&base(), &req).unwrap();
    assert_eq!(result.payment.allocations[0].principal, rub(0));
    assert_eq!(result.payment.allocations[0].interest, cents(575_343));
    assert_eq!(result.payment.allocations[1].principal, cents(28_849_315));
    assert_eq!(result.payment.allocations[1].interest, cents(575_342));
    assert_eq!(result.result.owner.owner_claims_total, rub(300_000));
}

#[test]
fn participant_uses_own_cash_and_owner_covers_other_interest() {
    let mut terms = base();
    receipt(&mut terms, "A", rub(200_000));
    let mut req = request(11, cents(575_342));
    req.participant_funding.push(funding("A", rub(200_000)));
    let result = preview_distributed_payment(&terms, &req).unwrap();
    assert_eq!(result.payment.bank_interest, cents(1_150_685));
    assert_eq!(result.payment.bank_principal, cents(19_424_657));
    assert_eq!(result.payment.allocations[0].principal, cents(19_424_657));
    assert_eq!(result.payment.allocations[1].principal, rub(0));
    assert_eq!(result.advances.len(), 1);
    assert_eq!(result.advances[0].participant_id, "B");
    assert_eq!(result.advances[0].interest, cents(575_342));
    assert_eq!(result.result.cash_held, rub(0));
    assert_eq!(result.result.owner.owner_claims_total, cents(575_342));
}

#[test]
fn partial_interest_payment_does_not_reduce_principal() {
    let mut terms = base();
    receipt(&mut terms, "A", rub(1_000));
    let mut req = request(11, rub(0));
    req.participant_funding.push(funding("A", rub(1_000)));
    let result = preview_distributed_payment(&terms, &req).unwrap();
    assert_eq!(result.payment.bank_interest, rub(1_000));
    assert_eq!(result.payment.bank_principal, rub(0));
    assert_eq!(result.result.owner.loan.bank_interest, cents(1_050_685));
    assert_eq!(result.result.owner.loan.bank_principal, rub(2_000_000));
}

#[test]
fn refuses_to_use_participant_money_for_another_participants_interest() {
    let mut terms = base();
    receipt(&mut terms, "A", rub(200_000));
    let mut req = request(11, rub(0));
    req.participant_funding.push(funding("A", rub(200_000)));
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req.owner_funding = cents(575_341);
    assert!(preview_distributed_payment(&terms, &req).is_err());
}

#[test]
fn borrower_can_pay_own_share_without_creating_a_claim_against_self() {
    let mut terms = base();
    terms.owner.loan.shares[0].participant_id = "owner".into();
    let mut req = request(1, rub(200_000));
    req.owner_principal_target = Some("owner".into());
    let result = preview_distributed_payment(&terms, &req).unwrap();
    assert_eq!(result.result.owner.owner_paid_bank, rub(200_000));
    assert_eq!(result.result.owner.owner_claims_total, rub(0));
    assert!(result.advances.is_empty());
    assert_eq!(result.result.owner.loan.bank_principal, rub(1_800_000));
}

#[test]
fn invalid_inputs_cannot_create_a_payment() {
    let mut terms = base();
    receipt(&mut terms, "A", rub(100));
    let mut req = request(1, rub(0));
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req.participant_funding.push(funding("A", rub(101)));
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req.participant_funding = vec![funding("A", rub(50)), funding("A", rub(50))];
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req.participant_funding = vec![funding("B", rub(50))];
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req = request(1, rub(2_000_001));
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req = request(1, rub(1_000_001));
    req.owner_principal_target = Some("A".into());
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req.owner_principal_target = Some("unknown".into());
    assert!(preview_distributed_payment(&terms, &req).is_err());
    req = request(1, rub(100));
    req.owner_funding.currency = Currency::Usd;
    assert!(preview_distributed_payment(&terms, &req).is_err());
    terms.owner.loan.as_of = date(2);
    assert!(preview_distributed_payment(&terms, &request(1, rub(100))).is_err());
}

#[test]
fn same_day_repeated_preview_revalidates_remaining_funds() {
    let mut terms = base();
    receipt(&mut terms, "A", rub(200));
    let mut req = request(1, rub(0));
    req.participant_funding.push(funding("A", rub(100)));
    let first = preview_distributed_payment(&terms, &req).unwrap();
    let second = preview_distributed_payment(&first.terms, &req).unwrap();
    assert_eq!(second.result.owner.loan.bank_principal, rub(1_999_800));
    assert_eq!(second.result.cash_held, rub(0));
    assert!(preview_distributed_payment(&second.terms, &req).is_err());
}
