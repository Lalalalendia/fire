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
fn declines_invalid_calendar_and_invalid_rate() {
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
            annual_percent: "201".parse().unwrap(),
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

#[test]
fn long_high_rate_annuity_preserves_principal_and_carries_interest() {
    // Independent integer-minor-unit oracle:
    // accrue round(P * APR * sum(1 / days_in_year)) over (from, through],
    // allocate interest first, and bisect the least cent payment clearing
    // both balances over 360 dates. No interest is charged on unpaid interest.
    let terms = DatedLoanTerms {
        principal: rub("1500000"),
        annual_percent: "21".parse().unwrap(),
        issued_on: "2026-12-18".parse().unwrap(),
        first_payment: "2027-01-18".parse().unwrap(),
        months: 360,
        as_of: Some("2027-01-18".parse().unwrap()),
        ..terms()
    };
    for (basis, due, first_carry, second_carry, third_balance, final_due, total_interest) in [
        (
            InterestDayCount::ActualByCalendarYear,
            "26293.75",
            "459.67",
            "919.34",
            "1498789.97",
            "26101.72",
            "7965557.97",
        ),
        (
            InterestDayCount::Actual365Fixed,
            "26312.89",
            "440.53",
            "881.06",
            "1498732.55",
            "26074.44",
            "7972401.95",
        ),
    ] {
        let result = dated_loan_schedule(DatedLoanTerms {
            day_count: basis,
            ..terms.clone()
        })
        .unwrap();
        assert_eq!(result.calculation_version, "dated-loan-v5");
        assert_eq!(result.payments.len(), 360);
        let first = &result.payments[0];
        let second = &result.payments[1];
        assert_eq!(first.payment.payment, rub(due));
        assert_eq!(first.payment.principal, rub("0"));
        assert_eq!(first.payment.remaining, terms.principal);
        assert_eq!(first.remaining_interest, Some(rub(first_carry)));
        assert_eq!(second.remaining_interest, Some(rub(second_carry)));
        assert_eq!(result.payments[2].payment.remaining, rub(third_balance));
        assert_eq!(result.payments[2].remaining_interest, None);
        assert_eq!(result.outstanding_principal, terms.principal);
        assert_eq!(result.accrued_interest, rub(first_carry));
        let last = result.payments.last().unwrap();
        assert_eq!(last.payment.payment, rub(final_due));
        assert_eq!(last.payment.remaining, rub("0"));
        assert_eq!(last.remaining_interest, None);
        assert_eq!(result.total_interest, rub(total_interest));
        let mut principal = terms.principal.amount;
        let mut interest = rust_decimal::Decimal::ZERO;
        for row in &result.payments {
            assert_eq!(row.opening_principal.amount, principal);
            assert_eq!(
                row.payment.payment.amount,
                row.payment.principal.amount + row.payment.interest.amount
            );
            principal -= row.payment.principal.amount;
            assert_eq!(row.payment.remaining.amount, principal);
            interest += row.payment.interest.amount;
        }
        assert!(principal.is_zero());
        assert_eq!(interest, result.total_interest.amount);
    }
}

#[test]
fn deferred_interest_cannot_grow_principal_even_with_long_first_period() {
    let terms = DatedLoanTerms {
        annual_percent: "200".parse().unwrap(),
        first_payment: "2026-01-31".parse().unwrap(),
        months: 36,
        as_of: Some("2026-01-31".parse().unwrap()),
        ..terms()
    };
    let result = dated_loan_schedule(terms.clone()).unwrap();
    assert_eq!(result.calculation_version, "dated-loan-v5");
    assert_eq!(result.payments[0].payment.principal, rub("0"));
    assert!(result.payments[0].remaining_interest.unwrap().amount > rust_decimal::Decimal::ZERO);
    let last = result.payments.last().unwrap();
    assert_eq!(last.payment.remaining, rub("0"));
    assert_eq!(last.remaining_interest, None);
    assert!(result.payments.len() <= terms.months as usize);
}
