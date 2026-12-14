use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedLoanPayment, DistributedLoanTerms, DistributedStatementPayment,
    InterestDayCount, Money, statement_payment_candidates, validate_statement_payments,
};
use rust_decimal::Decimal;

fn rub(value: i64) -> Money {
    Money::new(Decimal::from(value), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn loan() -> DistributedLoanTerms {
    let payment = |day, principal, interest| DistributedLoanPayment {
        date: date(day),
        bank_principal: rub(principal),
        bank_interest: rub(interest),
        allocations: vec![],
    };
    DistributedLoanTerms {
        principal: rub(2_000_000),
        shares: vec![],
        annual_percent: Decimal::from(21),
        rate_changes: vec![],
        balance_on: date(1),
        as_of: date(11),
        day_count: InterestDayCount::Actual365Fixed,
        refinancings: vec![],
        payments: vec![
            payment(1, 150_000, 0),
            payment(1, 150_000, 0),
            payment(11, 140_000, 10_000),
        ],
    }
}

fn row(id: &str, day: u32, principal: i64, interest: i64) -> DistributedStatementPayment {
    DistributedStatementPayment {
        external_id: id.into(),
        date: date(day),
        principal: rub(principal),
        interest: rub(interest),
    }
}

#[test]
fn identical_components_can_have_multiple_candidates() {
    let terms = loan();
    let statement = row("bank-a", 1, 150_000, 0);
    assert!(validate_statement_payments(&terms, std::slice::from_ref(&statement)).is_ok());
    assert_eq!(statement_payment_candidates(&terms, &statement), vec![0, 1]);
}

#[test]
fn total_alone_and_wrong_date_are_not_matches() {
    let terms = loan();
    assert!(statement_payment_candidates(&terms, &row("a", 11, 150_000, 0)).is_empty());
    assert_eq!(
        statement_payment_candidates(&terms, &row("b", 11, 140_000, 10_000)),
        vec![2]
    );
    assert!(statement_payment_candidates(&terms, &row("c", 2, 150_000, 0)).is_empty());
}

#[test]
fn distinct_ids_with_identical_amounts_are_not_deduplicated() {
    let terms = loan();
    let a = row("bank-a", 1, 150_000, 0);
    let b = row("bank-b", 1, 150_000, 0);
    assert!(validate_statement_payments(&terms, &[a.clone(), b]).is_ok());
    assert!(validate_statement_payments(&terms, &[a.clone(), a]).is_err());
}

#[test]
fn rejects_empty_negative_zero_wrong_currency_and_fractional_minor_units() {
    let terms = loan();
    assert!(validate_statement_payments(&terms, &[]).is_err());
    assert!(validate_statement_payments(&terms, &[row("a", 1, -1, 10)]).is_err());
    assert!(validate_statement_payments(&terms, &[row("a", 1, 0, 0)]).is_err());
    let mut statement = row("a", 1, 150_000, 0);
    statement.principal.currency = Currency::Usd;
    assert!(validate_statement_payments(&terms, &[statement]).is_err());
    let mut statement = row("a", 1, 150_000, 0);
    statement.principal.amount = Decimal::new(1, 3);
    assert!(validate_statement_payments(&terms, &[statement]).is_err());
}

#[test]
fn accepts_newer_bank_date_but_refuses_date_before_opening() {
    let terms = loan();
    let future = row("new", 15, 20_000, 1_000);
    assert!(validate_statement_payments(&terms, std::slice::from_ref(&future)).is_ok());
    assert!(statement_payment_candidates(&terms, &future).is_empty());
    let mut before = future;
    before.date = NaiveDate::from_ymd_opt(2025, 12, 31).unwrap();
    assert!(validate_statement_payments(&terms, &[before]).is_err());
}

#[test]
fn rejects_bad_ids_and_oversized_batches() {
    let terms = loan();
    for id in ["", " padded", "bank\nrow"] {
        assert!(validate_statement_payments(&terms, &[row(id, 1, 150_000, 0)]).is_err());
    }
    assert!(validate_statement_payments(&terms, &[row(&"a".repeat(129), 1, 150_000, 0)]).is_err());
    let rows = (0..201)
        .map(|index| row(&format!("row-{index}"), 1, 150_000, 0))
        .collect::<Vec<_>>();
    assert!(validate_statement_payments(&terms, &rows).is_err());
}
