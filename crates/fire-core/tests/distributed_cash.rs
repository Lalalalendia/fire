use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashTerms,
    DistributedLoanAllocation, DistributedLoanPayment, DistributedLoanShare, DistributedLoanTerms,
    DistributedOwnerAdvance, DistributedOwnerReimbursement, DistributedOwnerTerms,
    InterestDayCount, Money, calculate_distributed_cash,
};
use rust_decimal::Decimal;

fn rub(value: i64) -> Money {
    Money::new(Decimal::from(value), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn movement(
    id: &str,
    participant: &str,
    day: u32,
    amount: i64,
    kind: DistributedCashKind,
) -> DistributedCashMovement {
    DistributedCashMovement {
        id: id.into(),
        participant_id: participant.into(),
        date: date(day),
        amount: rub(amount),
        kind,
    }
}

fn terms() -> DistributedCashTerms {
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
                annual_percent: Decimal::ZERO,
                rate_changes: vec![],
                balance_on: date(1),
                as_of: date(5),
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

fn allocate(id: &str, amount: i64) -> DistributedLoanAllocation {
    DistributedLoanAllocation {
        participant_id: id.into(),
        principal: rub(amount),
        interest: rub(0),
    }
}

fn advance(id: &str, amount: i64) -> DistributedOwnerAdvance {
    DistributedOwnerAdvance {
        bank_payment_index: 0,
        participant_id: id.into(),
        principal: rub(amount),
        interest: rub(0),
    }
}

fn mixed_payment() -> DistributedCashTerms {
    let mut input = terms();
    input.owner.loan.payments.push(DistributedLoanPayment {
        date: date(3),
        bank_principal: rub(200_000),
        bank_interest: rub(0),
        allocations: vec![allocate("A", 200_000)],
    });
    input.owner.advances.push(advance("A", 100_000));
    input.movements.push(movement(
        "receipt",
        "A",
        2,
        100_000,
        DistributedCashKind::Receipt,
    ));
    input
}

#[test]
fn receipt_alone_does_not_reduce_bank_debt_or_interest() {
    let mut input = terms();
    input.owner.loan.annual_percent = Decimal::from(21);
    input.movements.push(movement(
        "receipt",
        "A",
        1,
        200_000,
        DistributedCashKind::Receipt,
    ));
    let result = calculate_distributed_cash(&input).unwrap();
    assert_eq!(result.owner.loan.bank_principal, rub(2_000_000));
    assert_eq!(
        result.owner.loan.bank_interest.amount,
        Decimal::new(460_274, 2)
    );
    assert_eq!(result.cash_held, rub(200_000));
    assert_eq!(result.net_account_outflow, rub(-200_000));
    assert_eq!(result.owner.owner_claims_total, rub(0));
}

#[test]
fn reimbursement_remains_possible_after_the_bank_loan_is_closed() {
    let mut input = terms();
    input.owner.loan.annual_percent = Decimal::from(21);
    input.owner.loan.payments.push(DistributedLoanPayment {
        date: date(1),
        bank_principal: rub(2_000_000),
        bank_interest: rub(0),
        allocations: vec![allocate("A", 1_000_000), allocate("B", 1_000_000)],
    });
    input.owner.advances = vec![advance("A", 1_000_000), advance("B", 1_000_000)];
    input.movements = vec![
        movement("receipt", "A", 2, 400_000, DistributedCashKind::Receipt),
        movement("refund", "A", 4, 50_000, DistributedCashKind::Refund),
    ];
    input
        .owner
        .reimbursements
        .push(DistributedOwnerReimbursement {
            date: date(3),
            participant_id: "A".into(),
            principal: rub(300_000),
            interest: rub(0),
        });

    let result = calculate_distributed_cash(&input).unwrap();
    assert_eq!(result.owner.loan.bank_principal, rub(0));
    assert_eq!(result.owner.loan.bank_interest, rub(0));
    assert_eq!(result.owner.owner_claims_total, rub(1_700_000));
    assert_eq!(result.owner.claims[0].principal, rub(700_000));
    assert_eq!(result.owner.claims[1].principal, rub(1_000_000));
    assert_eq!(result.owner.owner_net_cash_outflow, rub(1_700_000));
    assert_eq!(result.cash_held, rub(50_000));
    assert_eq!(result.net_account_outflow, rub(1_650_000));
}

#[test]
fn mixed_payment_spends_only_participants_documented_cash() {
    let result = calculate_distributed_cash(&mixed_payment()).unwrap();
    assert_eq!(result.owner.loan.bank_principal, rub(1_800_000));
    assert_eq!(result.owner.claims[0].principal, rub(100_000));
    assert_eq!(result.participants[0].applied_to_bank, rub(100_000));
    assert_eq!(result.owner.owner_paid_bank, rub(100_000));
    assert_eq!(result.cash_held, rub(0));
    assert_eq!(result.net_account_outflow, rub(100_000));
}

#[test]
fn late_or_other_participants_cash_cannot_fund_payment() {
    let mut input = mixed_payment();
    input.movements[0].date = date(4);
    assert!(calculate_distributed_cash(&input).is_err());
    let mut input = mixed_payment();
    input.movements[0].participant_id = "B".into();
    assert!(calculate_distributed_cash(&input).is_err());
}

#[test]
fn duplicate_receipt_and_refund_above_cash_are_rejected() {
    let mut input = mixed_payment();
    input.movements.push(input.movements[0].clone());
    assert!(calculate_distributed_cash(&input).is_err());
    let mut input = mixed_payment();
    input
        .movements
        .push(movement("refund", "A", 4, 1, DistributedCashKind::Refund));
    assert!(calculate_distributed_cash(&input).is_err());
}

#[test]
fn cash_cannot_be_used_twice_on_same_day() {
    let mut input = mixed_payment();
    input.movements[0].date = date(3);
    input
        .owner
        .reimbursements
        .push(DistributedOwnerReimbursement {
            date: date(3),
            participant_id: "A".into(),
            principal: rub(1),
            interest: rub(0),
        });
    assert!(calculate_distributed_cash(&input).is_err());
    input.movements[0].amount = rub(100_001);
    let result = calculate_distributed_cash(&input).unwrap();
    assert_eq!(result.cash_held, rub(0));
    assert_eq!(result.owner.claims[0].principal, rub(99_999));
}
