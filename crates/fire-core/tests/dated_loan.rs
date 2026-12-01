use fire_core::{
    CalculationError, Currency, DatedLoanTerms, InterestDayCount, LoanKind, Money,
    dated_loan_schedule,
};
use serde_json::json;

fn rub(amount: &str) -> Money {
    Money::new(amount.parse().unwrap(), Currency::Rub)
}

fn terms() -> DatedLoanTerms {
    serde_json::from_value(json!({
        "principal": rub("120000"),
        "annual_percent": "12",
        "issued_on": "2023-12-30",
        "first_payment": "2024-01-31",
        "months": 4,
        "day_count": "actual_by_calendar_year",
        "as_of": "2024-02-15"
    }))
    .unwrap()
}

#[test]
fn annuity_matches_fraction_oracle_for_unequal_periods() {
    let result = dated_loan_schedule(terms()).unwrap();
    // Independent rational discount factors and interest for periods
    // 1/365 + 31/366, 29/366, 31/366 and 30/366.
    let reference = [
        (
            "2023-12-30",
            "2024-01-31",
            "30758.79",
            "29499.67",
            "1259.12",
            "90500.33",
        ),
        (
            "2024-01-31",
            "2024-02-29",
            "30758.79",
            "29898.30",
            "860.49",
            "60602.03",
        ),
        (
            "2024-02-29",
            "2024-03-31",
            "30758.79",
            "30142.83",
            "615.96",
            "30459.20",
        ),
        (
            "2024-03-31",
            "2024-04-30",
            "30758.80",
            "30459.20",
            "299.60",
            "0",
        ),
    ];
    assert_eq!(result.payments.len(), reference.len());
    let mut before = terms().principal;
    for (row, (from, date, pay, principal, interest, remaining)) in
        result.payments.iter().zip(reference)
    {
        assert_eq!(row.accrual_start.to_string(), from);
        assert_eq!(row.payment.date.to_string(), date);
        assert_eq!(row.opening_principal, before);
        assert_eq!(row.payment.payment, rub(pay));
        assert_eq!(row.payment.principal, rub(principal));
        assert_eq!(row.payment.interest, rub(interest));
        assert_eq!(row.payment.remaining, rub(remaining));
        before = row.payment.remaining;
    }
    assert_eq!(result.total_interest, rub("3035.17"));
    assert_eq!(result.outstanding_principal, rub("90500.33"));
    assert_eq!(result.accrued_interest, rub("445.08"));
}

#[test]
fn equal_principal_bookings_and_snapshot_use_calendar_year_bases() {
    let terms = DatedLoanTerms {
        principal: rub("36500"),
        annual_percent: "10".parse().unwrap(),
        first_payment: "2024-01-01".parse().unwrap(),
        months: 2,
        kind: LoanKind::EqualPrincipal,
        ..terms()
    };
    for (as_of, principal, accrued) in [
        ("2023-12-30", "36500", "0"),
        ("2023-12-31", "36500", "10.00"),
        ("2024-01-01", "18250", "0"),
        ("2024-01-02", "18250", "4.99"),
        ("2024-02-01", "0", "0"),
        ("2024-02-29", "0", "0"),
    ] {
        let result = dated_loan_schedule(DatedLoanTerms {
            as_of: Some(as_of.parse().unwrap()),
            ..terms.clone()
        })
        .unwrap();
        assert_eq!(result.outstanding_principal, rub(principal));
        assert_eq!(result.accrued_interest, rub(accrued));
        assert_eq!(result.payments[0].payment.interest, rub("19.97"));
        assert_eq!(result.payments[0].payment.principal, rub("18250"));
        assert_eq!(result.payments[1].payment.interest, rub("154.58"));
        assert_eq!(result.payments[1].payment.principal, rub("18250"));
        assert_eq!(result.total_interest, rub("174.55"));
    }
    let fixed = dated_loan_schedule(DatedLoanTerms {
        day_count: InterestDayCount::Actual365Fixed,
        ..terms
    })
    .unwrap();
    assert_eq!(fixed.payments[0].payment.interest, rub("20"));
}

#[test]
fn recurring_day_remains_anchored_after_short_months() {
    for (year, february) in [(2000, 29), (2024, 29), (2100, 28), (2400, 29)] {
        let result = dated_loan_schedule(DatedLoanTerms {
            issued_on: format!("{year}-01-01").parse().unwrap(),
            first_payment: format!("{year}-01-30").parse().unwrap(),
            payment_day: Some(31),
            annual_percent: "0".parse().unwrap(),
            as_of: None,
            ..terms()
        })
        .unwrap();
        let dates: Vec<_> = result
            .payments
            .iter()
            .map(|row| row.payment.date.to_string())
            .collect();
        assert_eq!(
            dates,
            [
                format!("{year}-01-30"),
                format!("{year}-02-{february}"),
                format!("{year}-03-31"),
                format!("{year}-04-30"),
            ],
        );
        assert_eq!(result.outstanding_principal, terms().principal);
        assert_eq!(result.total_interest, rub("0"));
    }
}

#[test]
fn declines_invalid_calendar_and_unsupported_negative_amortization() {
    let terms = terms();
    for invalid in [
        DatedLoanTerms {
            payment_day: Some(32),
            ..terms.clone()
        },
        DatedLoanTerms {
            months: 0,
            ..terms.clone()
        },
        DatedLoanTerms {
            annual_percent: "200".parse().unwrap(),
            first_payment: "2026-01-31".parse().unwrap(),
            months: 36,
            ..terms.clone()
        },
    ] {
        assert!(matches!(
            dated_loan_schedule(invalid),
            Err(CalculationError::InvalidTerms(_))
        ));
    }
    assert!(matches!(
        dated_loan_schedule(DatedLoanTerms {
            first_payment: terms.issued_on,
            ..terms
        }),
        Err(CalculationError::InvalidDate(_))
    ));
}
