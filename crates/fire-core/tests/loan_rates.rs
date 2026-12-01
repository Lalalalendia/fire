use fire_core::{
    AccrualCutoff, BusinessDayConvention, CalculationError, Currency, DatedLoanTerms, LoanKind,
    LoanPaymentCalendar, LoanPayoffTerms, LoanRateChange, Money, calculate_loan_payoff,
    dated_loan_schedule,
};
use serde_json::json;

fn rub(amount: &str) -> Money {
    Money::new(amount.parse().unwrap(), Currency::Rub)
}

fn rate(effective_on: &str, annual_percent: &str) -> LoanRateChange {
    LoanRateChange {
        effective_on: effective_on.parse().unwrap(),
        annual_percent: annual_percent.parse().unwrap(),
    }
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
fn annuity_recasts_at_first_affected_installment_without_looking_ahead() {
    let variable = DatedLoanTerms {
        rate_changes: vec![
            rate("2024-03-15", "15"),
            rate("2024-02-29", "6"),
            rate("2024-04-15", "4"),
            rate("2024-02-10", "18"),
        ],
        ..terms()
    };
    let baseline = dated_loan_schedule(terms()).unwrap();
    let first_reset_only = dated_loan_schedule(DatedLoanTerms {
        rate_changes: vec![rate("2024-02-10", "18"), rate("2024-02-29", "6")],
        ..terms()
    })
    .unwrap();
    let result = dated_loan_schedule(variable).unwrap();
    assert_eq!(result.payments[0], baseline.payments[0]);
    assert_eq!(result.payments[..2], first_reset_only.payments[..2]);
    // Independent per-day fractions and the present value of the remaining term.
    for (row, (payment, interest, principal, remaining, annual_percent)) in
        result.payments.iter().zip([
            ("30758.79", "1259.12", "29499.67", "90500.33", "12"),
            ("30695.92", "1127.55", "29568.37", "60931.96", "6"),
            ("30936.04", "564.37", "30371.67", "30560.29", "15"),
            ("30789.07", "228.78", "30560.29", "0", "4"),
        ])
    {
        assert_eq!(row.payment.payment, rub(payment));
        assert_eq!(row.payment.interest, rub(interest));
        assert_eq!(row.payment.principal, rub(principal));
        assert_eq!(row.payment.remaining, rub(remaining));
        assert_eq!(
            row.annual_percent_at_cutoff,
            annual_percent.parse().unwrap()
        );
    }
    assert_eq!(result.outstanding_principal, rub("90500.33"));
    assert_eq!(result.accrued_interest, rub("534.10"));
    assert_eq!(result.total_interest, rub("3179.82"));
}

#[test]
fn rate_switch_on_scheduled_cutoff_precedes_shifted_debit() {
    let terms = DatedLoanTerms {
        principal: rub("36500"),
        annual_percent: "10".parse().unwrap(),
        kind: LoanKind::EqualPrincipal,
        day_count: fire_core::InterestDayCount::Actual365Fixed,
        issued_on: "2024-03-29".parse().unwrap(),
        first_payment: "2024-03-31".parse().unwrap(),
        as_of: Some("2024-04-02".parse().unwrap()),
        months: 2,
        rate_changes: vec![rate("2024-03-31", "20"), rate("2024-04-01", "5")],
        calendar: serde_json::from_value(json!({
            "convention": BusinessDayConvention::Following,
            "accrual_cutoff": AccrualCutoff::ScheduledDate,
            "holidays": ["2024-04-01", "2024-04-02"]
        }))
        .unwrap(),
        ..terms()
    };
    let scheduled = dated_loan_schedule(terms.clone()).unwrap();
    assert_eq!(scheduled.payments[0].payment.date.to_string(), "2024-04-03");
    assert_eq!(scheduled.payments[0].payment.interest, rub("30"));
    assert_eq!(
        scheduled.payments[0].annual_percent_at_cutoff,
        "20".parse().unwrap()
    );
    assert_eq!(scheduled.accrued_interest, rub("35"));
    assert_eq!(scheduled.outstanding_principal, rub("36500"));

    let debit = dated_loan_schedule(DatedLoanTerms {
        calendar: LoanPaymentCalendar {
            accrual_cutoff: AccrualCutoff::DebitDate,
            ..terms.calendar
        },
        ..terms
    })
    .unwrap();
    assert_eq!(debit.payments[0].payment.interest, rub("45"));
    assert_eq!(
        debit.payments[0].annual_percent_at_cutoff,
        "5".parse().unwrap()
    );
    assert_eq!(debit.accrued_interest, rub("40"));
    assert_eq!(debit.payments[1].payment.principal, rub("18250"));
}

#[test]
fn mixed_rates_round_once_in_the_schedule_and_full_payoff() {
    // 100 × (1% / 366 + 1.1% / 365) = 0.00575… .
    // Rounding separately would incorrectly return zero for both days.
    let terms = DatedLoanTerms {
        principal: rub("100"),
        annual_percent: "1".parse().unwrap(),
        issued_on: "2024-12-30".parse().unwrap(),
        first_payment: "2025-01-01".parse().unwrap(),
        as_of: None,
        rate_changes: vec![rate("2025-01-01", "1.1")],
        months: 1,
        ..terms()
    };
    let payoff = calculate_loan_payoff(&LoanPayoffTerms {
        principal: terms.principal,
        annual_percent: terms.annual_percent,
        rate_changes: terms.rate_changes.clone(),
        balance_on: terms.issued_on,
        payoff_on: terms.first_payment,
        outstanding_interest: None,
        day_count: terms.day_count,
        payments: Vec::new(),
    })
    .unwrap();
    assert_eq!(payoff.total, rub("100.01"));
    let result = dated_loan_schedule(terms).unwrap();
    assert_eq!(result.payments[0].payment.payment, payoff.total);
    assert_eq!(result.total_interest, rub("0.01"));
}

#[test]
fn rejects_conflicting_history_and_ignores_noop_rate_changes() {
    for changes in [
        vec![rate("2024-01-01", "12"), rate("2024-01-01", "1")],
        vec![rate("2023-12-30", "1")],
    ] {
        assert!(matches!(
            dated_loan_schedule(DatedLoanTerms {
                rate_changes: changes,
                ..terms()
            }),
            Err(CalculationError::InvalidDate(_))
        ));
    }
    assert!(matches!(
        dated_loan_schedule(DatedLoanTerms {
            rate_changes: vec![rate("2024-01-01", "4.000000001")],
            ..terms()
        }),
        Err(CalculationError::InvalidTerms(_))
    ));
    let same_rate = dated_loan_schedule(DatedLoanTerms {
        rate_changes: vec![rate("2024-02-02", "12.00")],
        ..terms()
    })
    .unwrap();
    assert_eq!(same_rate, dated_loan_schedule(terms()).unwrap());
}
