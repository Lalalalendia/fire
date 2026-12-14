use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedBankCheckStatus, DistributedBankExpected, DistributedBankNextPayment,
    DistributedBankObservation, Money, reconcile_distributed_bank,
};
use rust_decimal::Decimal;

fn rub(cents: i64) -> Money {
    Money::new(Decimal::new(cents, 2), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn expected() -> DistributedBankExpected {
    DistributedBankExpected {
        as_of: date(11),
        principal: rub(170_000_000),
        accrued_interest: rub(978_082),
    }
}

fn observed() -> DistributedBankObservation {
    DistributedBankObservation {
        as_of: date(11),
        principal: rub(170_000_000),
        accrued_interest: Some(rub(978_082)),
        next_payment: Some(DistributedBankNextPayment {
            date: date(25),
            amount: rub(6_000_000),
        }),
    }
}

#[test]
fn exact_bank_statement_matches_both_components() {
    let result = reconcile_distributed_bank(expected(), observed()).unwrap();
    assert_eq!(result.status, DistributedBankCheckStatus::Match);
    assert_eq!(result.principal_delta, rub(0));
    assert_eq!(result.interest_delta, Some(rub(0)));
    assert_eq!(result.observed.next_payment, observed().next_payment);
}

#[test]
fn interest_missing_is_not_zero_and_does_not_confirm_full_balance() {
    let mut observation = observed();
    observation.accrued_interest = None;
    let result = reconcile_distributed_bank(expected(), observation).unwrap();
    assert_eq!(result.status, DistributedBankCheckStatus::PrincipalOnly);
    assert_eq!(result.interest_delta, None);
    observation.principal = rub(169_999_999);
    let result = reconcile_distributed_bank(expected(), observation).unwrap();
    assert_eq!(result.status, DistributedBankCheckStatus::Mismatch);
    assert_eq!(result.principal_delta, rub(-1));
}

#[test]
fn offsetting_differences_are_not_a_match() {
    let mut observation = observed();
    observation.principal = rub(169_999_977);
    observation.accrued_interest = Some(rub(978_105));
    let result = reconcile_distributed_bank(expected(), observation).unwrap();
    assert_eq!(result.status, DistributedBankCheckStatus::Mismatch);
    assert_eq!(result.principal_delta, rub(-23));
    assert_eq!(result.interest_delta, Some(rub(23)));
}

#[test]
fn one_kopeck_interest_difference_is_visible() {
    let mut observation = observed();
    observation.accrued_interest = Some(rub(978_083));
    let result = reconcile_distributed_bank(expected(), observation).unwrap();
    assert_eq!(result.status, DistributedBankCheckStatus::Mismatch);
    assert_eq!(result.principal_delta, rub(0));
    assert_eq!(result.interest_delta, Some(rub(1)));
}

#[test]
fn rejects_mismatched_dates_currency_negative_and_subkopeck_amounts() {
    let mut observation = observed();
    observation.as_of = date(12);
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
    let mut observation = observed();
    observation.principal.currency = Currency::Usd;
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
    let mut observation = observed();
    observation.accrued_interest = Some(rub(-1));
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
    let mut observation = observed();
    observation.principal.amount = Decimal::new(1, 3);
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
}

#[test]
fn next_payment_is_independent_and_requires_valid_date_and_amount() {
    let mut observation = observed();
    observation.next_payment.as_mut().unwrap().date = date(10);
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
    let mut observation = observed();
    observation.next_payment.as_mut().unwrap().amount = rub(0);
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
    let mut observation = observed();
    observation.next_payment.as_mut().unwrap().amount.currency = Currency::Usd;
    assert!(reconcile_distributed_bank(expected(), observation).is_err());
}
