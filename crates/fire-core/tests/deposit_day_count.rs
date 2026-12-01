use fire_core::{DepositTerms, InterestDayCount, InterestPayment, value_deposit};
use serde_json::json;

fn terms(start: &str, maturity: &str, principal: &str, rate: &str) -> DepositTerms {
    serde_json::from_value(json!({
        "start": start, "maturity": maturity,
        "principal": {"amount": principal, "currency": "RUB"},
        "annual_percent": rate,
        "day_count": "actual_by_calendar_year"
    }))
    .unwrap()
}

#[test]
fn vtb_january_reference_matches_in_leap_and_regular_years() {
    // https://www.vtb.ru/personal/vklady-i-scheta/
    for (open, close, expected) in [
        ("2019-01-01", "2019-02-01", "339.73"),
        ("2020-01-01", "2020-02-01", "338.80"),
    ] {
        let terms = terms(open, close, "100000", "4");
        let value = value_deposit(terms, terms.maturity).unwrap();
        assert_eq!(value.interest_earned.amount, expected.parse().unwrap());
        assert_eq!(
            value.payouts[0].1.amount,
            terms.principal.amount + value.interest_earned.amount
        );
    }
}

#[test]
fn calendar_year_boundary_includes_the_last_day_at_its_own_basis() {
    let terms = terms("2023-12-30", "2024-01-01", "36500", "10");
    for (date, earned, released) in [
        ("2023-12-30", "0", false),
        ("2023-12-31", "10", false),
        ("2024-01-01", "19.97", true),
        ("2024-01-02", "19.97", true),
    ] {
        let value = value_deposit(terms, date.parse().unwrap()).unwrap();
        assert_eq!(value.interest_earned.amount, earned.parse().unwrap());
        assert_eq!(!value.payouts.is_empty(), released);
    }
    let terms = DepositTerms {
        start: "2024-12-31".parse().unwrap(),
        maturity: "2025-01-01".parse().unwrap(),
        ..terms
    };
    let value = value_deposit(terms, terms.maturity).unwrap();
    assert_eq!(value.interest_earned.amount, "10.00".parse().unwrap());
}

#[test]
fn interest_rounds_once_across_years_and_exactly_at_half_a_cent() {
    let across_years = terms("2023-12-30", "2024-01-01", "10", "12");
    // With a valid two-place principal, interest in the leap year is exactly 0.005.
    let midpoint = terms("2024-02-28", "2024-02-29", "18.30", "10");
    for terms in [across_years, midpoint] {
        let value = value_deposit(terms, terms.maturity).unwrap();
        assert_eq!(value.interest_earned.amount, "0.01".parse().unwrap());
    }
}

#[test]
fn monthly_payout_and_capitalization_use_the_same_first_credit() {
    let terms = terms("2023-12-31", "2024-02-29", "100000", "12");
    for (payment, total_interest, expected_payouts) in [
        (InterestPayment::MonthlyPayout, "1967.21", 3),
        (InterestPayment::MonthlyCapitalization, "1976.87", 1),
    ] {
        let result = value_deposit(DepositTerms { payment, ..terms }, terms.maturity).unwrap();
        assert_eq!(
            result.interest_earned.amount,
            total_interest.parse().unwrap()
        );
        assert_eq!(result.payouts.len(), expected_payouts);
        assert_eq!(
            result
                .payouts
                .iter()
                .map(|(_, cash)| cash.amount)
                .sum::<rust_decimal::Decimal>(),
            terms.principal.amount + result.interest_earned.amount
        );
    }
}

#[test]
fn old_deposit_json_preserves_fixed_365() {
    let mut legacy =
        serde_json::to_value(terms("2020-01-01", "2020-02-01", "100000", "4")).unwrap();
    legacy.as_object_mut().unwrap().remove("day_count");
    let terms: DepositTerms = serde_json::from_value(legacy).unwrap();
    assert_eq!(terms.day_count, InterestDayCount::Actual365Fixed);
    assert_eq!(
        serde_json::to_value(terms).unwrap()["day_count"],
        "actual_365_fixed"
    );
    let value = value_deposit(terms, terms.maturity).unwrap();
    assert_eq!(value.interest_earned.amount, "339.73".parse().unwrap());
}
