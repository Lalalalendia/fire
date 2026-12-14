use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashTerms,
    DistributedLoanAllocation, DistributedLoanPayment, DistributedLoanShare, DistributedLoanTerms,
    DistributedOwnerAdvance, DistributedOwnerReimbursement, DistributedOwnerTerms,
    DistributedPrivateAgreement, DistributedPrivateInterestPayment, DistributedPrivateTerms,
    InterestDayCount, Money, calculate_distributed_cash,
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
                as_of: date(11),
                day_count: InterestDayCount::Actual365Fixed,
                refinancings: vec![],
                payments: vec![DistributedLoanPayment {
                    date: date(1),
                    bank_principal: rub(300_000),
                    bank_interest: rub(0),
                    allocations: ["A", "B"]
                        .into_iter()
                        .map(|id| DistributedLoanAllocation {
                            participant_id: id.into(),
                            principal: rub(150_000),
                            interest: rub(0),
                        })
                        .collect(),
                }],
            },
            advances: ["A", "B"]
                .into_iter()
                .map(|id| DistributedOwnerAdvance {
                    bank_payment_index: 0,
                    participant_id: id.into(),
                    principal: rub(150_000),
                    interest: rub(0),
                })
                .collect(),
            reimbursements: vec![],
        },
        movements: vec![],
        private_terms: Some(DistributedPrivateTerms {
            agreements: vec![DistributedPrivateAgreement {
                bank_payment_index: 0,
                participant_id: "A".into(),
                due_on: Some(date(8)),
                annual_percent: Decimal::from(21),
            }],
            interest_payments: vec![],
        }),
    }
}

fn receipt(id: &str, day: u32, amount: Money) -> DistributedCashMovement {
    DistributedCashMovement {
        id: id.into(),
        participant_id: "A".into(),
        date: date(day),
        amount,
        kind: DistributedCashKind::Receipt,
    }
}

fn interest_payment(amount: Money) -> DistributedPrivateInterestPayment {
    DistributedPrivateInterestPayment {
        id: "interest-1".into(),
        bank_payment_index: 0,
        participant_id: "A".into(),
        date: date(11),
        amount,
    }
}

#[test]
fn overdue_private_debt_is_distinct_from_bank_and_undated_claims() {
    let result = calculate_distributed_cash(&base()).unwrap();
    assert_eq!(result.owner.loan.bank_principal, rub(1_700_000));
    assert_eq!(result.owner.loan.bank_interest, cents(978_082));
    assert_eq!(result.owner.owner_claims_total, rub(300_000));
    let private = result.private.unwrap();
    assert_eq!(private.private_interest_due, cents(86_301));
    assert_eq!(private.remaining_claims, cents(30_086_301));
    assert_eq!(private.overdue, cents(15_086_301));
    assert_eq!(private.undated_claims, rub(150_000));
    assert_eq!(private.lots[0].overdue_days, Some(3));
    assert_eq!(private.lots[1].overdue_days, None);
    assert!(!private.lots[1].agreement_recorded);
    assert_eq!(private.participants[0].total_obligation, cents(100_575_342));
}

#[test]
fn principal_repayment_reduces_interest_and_private_payment_consumes_cash() {
    let mut terms = base();
    terms.movements = vec![
        receipt("principal", 6, rub(50_000)),
        receipt("interest", 11, rub(300)),
    ];
    terms
        .owner
        .reimbursements
        .push(DistributedOwnerReimbursement {
            date: date(6),
            participant_id: "A".into(),
            principal: rub(50_000),
            interest: rub(0),
        });
    terms
        .private_terms
        .as_mut()
        .unwrap()
        .interest_payments
        .push(interest_payment(rub(300)));
    let result = calculate_distributed_cash(&terms).unwrap();
    assert_eq!(result.owner.loan.bank_principal, rub(1_700_000));
    assert_eq!(result.owner.owner_claims_total, rub(250_000));
    assert_eq!(result.owner.owner_net_cash_outflow, rub(250_000));
    let private = result.private.unwrap();
    // (150000 * 5 + 100000 * 5) * .21 / 365 = 719.18.
    assert_eq!(private.private_interest_due, cents(41_918));
    assert_eq!(private.private_interest_paid, rub(300));
    assert_eq!(private.overdue, cents(10_041_918));
    assert_eq!(private.remaining_claims, cents(25_041_918));
    assert_eq!(private.owner_net_cash_outflow_after_interest, rub(249_700));
    assert_eq!(result.net_account_outflow, rub(249_700));
    assert_eq!(result.cash_held, rub(0));
    assert_eq!(result.participants[0].private_interest_paid, Some(rub(300)));
}

#[test]
fn unknown_deadline_is_not_overdue_and_due_date_is_inclusive() {
    let mut terms = base();
    terms.owner.loan.as_of = date(8);
    let result = calculate_distributed_cash(&terms).unwrap().private.unwrap();
    assert_eq!(result.overdue, rub(0));
    assert_eq!(result.lots[0].overdue_days, Some(0));
    terms.private_terms.as_mut().unwrap().agreements[0].due_on = None;
    let result = calculate_distributed_cash(&terms).unwrap().private.unwrap();
    assert_eq!(result.overdue, rub(0));
    assert_eq!(result.undated_claims, result.remaining_claims);
}

#[test]
fn rejects_private_payment_without_cash_or_above_accrued_interest() {
    let mut terms = base();
    terms
        .private_terms
        .as_mut()
        .unwrap()
        .interest_payments
        .push(interest_payment(rub(100)));
    assert!(calculate_distributed_cash(&terms).is_err());
    terms.movements.push(receipt("receipt", 11, rub(1_000)));
    assert!(calculate_distributed_cash(&terms).is_ok());
    terms.private_terms.as_mut().unwrap().interest_payments[0].amount = rub(864);
    assert!(calculate_distributed_cash(&terms).is_err());
    terms.private_terms.as_mut().unwrap().interest_payments[0].amount = rub(100);
    terms.private_terms.as_mut().unwrap().interest_payments[0].id = "receipt".into();
    assert!(calculate_distributed_cash(&terms).is_err());
}

#[test]
fn rejects_duplicate_or_unknown_agreements_and_invalid_deadlines() {
    let mut terms = base();
    let agreement = terms.private_terms.as_ref().unwrap().agreements[0].clone();
    terms
        .private_terms
        .as_mut()
        .unwrap()
        .agreements
        .push(agreement);
    assert!(calculate_distributed_cash(&terms).is_err());
    let mut terms = base();
    terms.private_terms.as_mut().unwrap().agreements[0].bank_payment_index = 99;
    assert!(calculate_distributed_cash(&terms).is_err());
    let mut terms = base();
    terms.private_terms.as_mut().unwrap().agreements[0].annual_percent = Decimal::from(-1);
    assert!(calculate_distributed_cash(&terms).is_err());
    let mut terms = base();
    terms.private_terms.as_mut().unwrap().agreements[0].due_on =
        Some(NaiveDate::from_ymd_opt(2025, 12, 31).unwrap());
    assert!(calculate_distributed_cash(&terms).is_err());
}

#[test]
fn earlier_advance_is_repaid_first_without_retroactive_accrual() {
    let mut terms = base();
    terms.owner.loan.annual_percent = Decimal::ZERO;
    terms.owner.loan.payments.push(DistributedLoanPayment {
        date: date(5),
        bank_principal: rub(100_000),
        bank_interest: rub(0),
        allocations: vec![DistributedLoanAllocation {
            participant_id: "A".into(),
            principal: rub(100_000),
            interest: rub(0),
        }],
    });
    terms.owner.advances.push(DistributedOwnerAdvance {
        bank_payment_index: 1,
        participant_id: "A".into(),
        principal: rub(100_000),
        interest: rub(0),
    });
    terms
        .private_terms
        .as_mut()
        .unwrap()
        .agreements
        .push(DistributedPrivateAgreement {
            bank_payment_index: 1,
            participant_id: "A".into(),
            due_on: Some(date(20)),
            annual_percent: Decimal::from(10),
        });
    terms.movements.push(receipt("receipt", 7, rub(180_000)));
    terms
        .owner
        .reimbursements
        .push(DistributedOwnerReimbursement {
            date: date(7),
            participant_id: "A".into(),
            principal: rub(180_000),
            interest: rub(0),
        });
    let result = calculate_distributed_cash(&terms).unwrap().private.unwrap();
    assert_eq!(result.lots[0].principal, rub(0));
    assert_eq!(result.lots[0].private_interest_due, cents(51_781));
    assert_eq!(result.lots[1].principal, rub(70_000));
    assert_eq!(result.lots[1].private_interest_due, cents(13_151));
    assert_eq!(result.overdue, cents(51_781));
    assert_eq!(result.remaining_claims, cents(22_064_932));
}

#[test]
fn old_json_without_private_terms_keeps_previous_model() {
    let mut terms = base();
    terms.private_terms = None;
    let mut json = serde_json::to_value(&terms).unwrap();
    json.as_object_mut().unwrap().remove("private_terms");
    let parsed: DistributedCashTerms = serde_json::from_value(json).unwrap();
    let result = calculate_distributed_cash(&parsed).unwrap();
    assert!(result.private.is_none());
    assert_eq!(result.owner.owner_claims_total, rub(300_000));
    let json = serde_json::to_value(&result).unwrap();
    assert!(json.get("private").is_none());
    assert!(
        json["participants"][0]
            .get("private_interest_paid")
            .is_none()
    );
}
