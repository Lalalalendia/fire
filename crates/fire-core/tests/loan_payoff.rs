use fire_core::{
    CalculationError, Currency, InterestDayCount, LoanDatedPayment, LoanPayoffTerms, Money,
    calculate_loan_payoff,
};
use serde_json::json;

fn rub(amount: &str) -> Money {
    Money::new(amount.parse().unwrap(), Currency::Rub)
}

fn terms() -> LoanPayoffTerms {
    serde_json::from_value(json!({
        "principal": rub("100000.00"),
        "annual_percent": "12",
        "balance_on": "2024-02-20",
        "payoff_on": "2024-02-29",
        "day_count": "actual_by_calendar_year"
    }))
    .unwrap()
}

#[test]
fn payoff_includes_return_day_and_uses_the_selected_basis() {
    for (day_count, interest, total) in [
        (
            InterestDayCount::ActualByCalendarYear,
            "295.08",
            "100295.08",
        ),
        (InterestDayCount::Actual365Fixed, "295.89", "100295.89"),
    ] {
        let terms = LoanPayoffTerms {
            day_count,
            ..terms()
        };
        let result = calculate_loan_payoff(&terms).unwrap();
        assert_eq!(result.accrued_days, 9);
        assert_eq!(result.principal, terms.principal);
        assert_eq!(result.interest, rub(interest));
        assert_eq!(result.total, rub(total));
    }

    let terms = LoanPayoffTerms {
        balance_on: "2023-12-30".parse().unwrap(),
        payoff_on: "2024-01-01".parse().unwrap(),
        ..terms()
    };
    let result = calculate_loan_payoff(&terms).unwrap();
    assert_eq!(result.accrued_days, 2);
    // Two days across New Year. Round the sum, not each day.
    assert_eq!(result.interest, rub("65.66"));
    assert_eq!(result.total, rub("100065.66"));
}

#[test]
fn dated_payments_cover_interest_and_carry_unpaid_interest_without_capitalizing() {
    let terms = dated_terms();
    let result = calculate_loan_payoff(&terms).unwrap();
    let [december, january, later_same_date] = &result.payments[..] else {
        panic!("expected three dated payments");
    };
    assert_eq!(december.paid_interest, rub("2.00"));
    assert_eq!(december.paid_principal, rub("0"));
    assert_eq!(december.remaining_interest, rub("1.50"));
    assert_eq!(january.paid_interest, rub("2.50"));
    assert_eq!(january.paid_principal, rub("100"));
    assert_eq!(later_same_date.paid_interest, rub("0"));
    assert_eq!(later_same_date.paid_principal, rub("50"));
    assert_eq!(result.principal, rub("850"));
    assert_eq!(result.interest, rub("0.85"));
    assert_eq!(result.total, rub("850.85"));
    assert_eq!(result.accrued_days, 3);
    for payment in result.payments {
        assert_eq!(
            payment.amount.amount,
            payment.paid_interest.amount + payment.paid_principal.amount + payment.excess.amount
        );
    }
}

#[test]
fn overpayment_is_reported_and_accrual_stops_after_principal_is_repaid() {
    let mut terms = dated_terms();
    terms.payoff_on = "2024-02-29".parse().unwrap();
    terms.payments.push(LoanDatedPayment {
        date: "2024-01-02".parse().unwrap(),
        amount: rub("1000"),
    });
    let result = calculate_loan_payoff(&terms).unwrap();
    let last = result.payments.last().unwrap();
    assert_eq!(last.paid_interest, rub("0.85"));
    assert_eq!(last.paid_principal, rub("850"));
    assert_eq!(last.excess, rub("149.15"));
    assert_eq!(result.total, rub("0"));
    assert_eq!(result.accrued_days, 3);
}

#[test]
fn rejects_invalid_payment_order_dates_and_currency() {
    let mut terms = dated_terms();
    terms.payments.swap(0, 1);
    assert!(matches!(
        calculate_loan_payoff(&terms),
        Err(CalculationError::InvalidDate(_))
    ));
    terms.payments.swap(0, 1);
    terms.payments[0].amount.currency = Currency::Usd;
    assert_eq!(
        calculate_loan_payoff(&terms),
        Err(CalculationError::CurrencyMismatch)
    );
    terms.payments.clear();
    terms.payoff_on = terms.balance_on;
    let result = calculate_loan_payoff(&terms).unwrap();
    assert_eq!(result.accrued_days, 0);
    assert_eq!(result.total, rub("1002.50"));
}

fn dated_terms() -> LoanPayoffTerms {
    serde_json::from_value(json!({
        "principal": rub("1000"),
        "outstanding_interest": rub("2.50"),
        "annual_percent": "36.5",
        "balance_on": "2023-12-30",
        "payoff_on": "2024-01-02",
        "day_count": "actual_by_calendar_year",
        "payments": [
            {"date": "2023-12-31", "amount": rub("2")},
            {"date": "2024-01-01", "amount": rub("102.50")},
            {"date": "2024-01-01", "amount": rub("50")}
        ]
    }))
    .unwrap()
}
