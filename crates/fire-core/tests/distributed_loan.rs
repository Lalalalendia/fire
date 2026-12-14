use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedLoanAllocation, DistributedLoanPayment, DistributedLoanShare,
    DistributedLoanTerms, InterestDayCount, Money, calculate_distributed_loan,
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

fn terms() -> DistributedLoanTerms {
    DistributedLoanTerms {
        principal: rub(2_000_000),
        shares: vec![
            DistributedLoanShare {
                participant_id: "A".into(),
                principal: rub(1_000_000),
            },
            DistributedLoanShare {
                participant_id: "B".into(),
                principal: rub(1_000_000),
            },
        ],
        annual_percent: Decimal::from(21),
        rate_changes: vec![],
        balance_on: date(1),
        as_of: date(21),
        day_count: InterestDayCount::Actual365Fixed,
        refinancings: vec![],
        payments: vec![DistributedLoanPayment {
            date: date(11),
            bank_principal: rub(200_000),
            bank_interest: cents(1_150_685),
            allocations: vec![
                DistributedLoanAllocation {
                    participant_id: "A".into(),
                    principal: rub(200_000),
                    interest: cents(575_343),
                },
                DistributedLoanAllocation {
                    participant_id: "B".into(),
                    principal: rub(0),
                    interest: cents(575_342),
                },
            ],
        }],
    }
}

#[test]
fn early_principal_reduces_only_one_participants_future_interest() {
    let result = calculate_distributed_loan(&terms()).unwrap();
    assert_eq!(result.bank_principal, rub(1_800_000));
    assert_eq!(result.participants[0].principal, rub(800_000));
    assert_eq!(result.participants[1].principal, rub(1_000_000));
    assert_eq!(result.participants[0].interest, cents(460_274));
    assert_eq!(result.participants[1].interest, cents(575_342));
    assert_eq!(result.bank_interest, cents(1_035_616));
}

#[test]
fn rounding_does_not_depend_on_input_order() {
    let mut reversed = terms();
    reversed.shares.reverse();
    reversed.payments[0].allocations.reverse();
    assert_eq!(
        calculate_distributed_loan(&terms()).unwrap(),
        calculate_distributed_loan(&reversed).unwrap()
    );
}

#[test]
fn rejects_bank_mismatch_and_duplicate_allocation() {
    let mut input = terms();
    input.payments[0].bank_principal = rub(200_001);
    assert!(calculate_distributed_loan(&input).is_err());
    let mut input = terms();
    input.payments[0].allocations[1].participant_id = "A".into();
    assert!(calculate_distributed_loan(&input).is_err());
}

#[test]
fn rejects_unpaid_bank_interest_before_principal() {
    let mut input = terms();
    input.payments[0].bank_interest = cents(1_150_684);
    input.payments[0].allocations[0].interest = cents(575_342);
    assert!(calculate_distributed_loan(&input).is_err());
}

#[test]
fn rejects_wrong_opening_shares_and_backdated_payment() {
    let mut input = terms();
    input.shares[0].principal = rub(999_999);
    assert!(calculate_distributed_loan(&input).is_err());
    let mut input = terms();
    input.balance_on = date(12);
    assert!(calculate_distributed_loan(&input).is_err());
}
