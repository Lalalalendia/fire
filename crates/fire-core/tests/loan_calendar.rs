use fire_core::{
    AccrualCutoff, BusinessDayConvention, CalculationError, Currency, DatedLoanTerms,
    LoanPaymentCalendar, Money, dated_loan_schedule,
};
use serde_json::json;

fn rub(amount: &str) -> Money {
    Money::new(amount.parse().unwrap(), Currency::Rub)
}

fn terms() -> DatedLoanTerms {
    serde_json::from_value(json!({
        "principal": rub("36500"),
        "annual_percent": "10",
        "issued_on": "2024-03-29",
        "first_payment": "2024-03-31",
        "months": 2,
        "kind": "equal_principal",
        "day_count": "actual_365_fixed"
    }))
    .unwrap()
}

#[test]
fn holidays_extra_workdays_and_month_guard_match_the_selected_convention() {
    // Strata's Following and Preceding conventions, including their month guards.
    let terms = DatedLoanTerms {
        issued_on: "2023-12-29".parse().unwrap(),
        first_payment: "2023-12-31".parse().unwrap(),
        calendar: serde_json::from_value(json!({
            "holidays": ["2024-01-01", "2024-01-02"],
            "extra_working_days": ["2023-12-30"]
        }))
        .unwrap(),
        ..terms()
    };
    for (convention, expected) in [
        (BusinessDayConvention::Unadjusted, "2023-12-31"),
        (BusinessDayConvention::Following, "2024-01-03"),
        (BusinessDayConvention::Preceding, "2023-12-30"),
        (BusinessDayConvention::ModifiedFollowing, "2023-12-30"),
    ] {
        let adjusted = dated_loan_schedule(DatedLoanTerms {
            calendar: LoanPaymentCalendar {
                convention,
                ..terms.calendar.clone()
            },
            ..terms.clone()
        })
        .unwrap();
        assert_eq!(adjusted.payments[0].scheduled_on.to_string(), "2023-12-31");
        assert_eq!(adjusted.payments[0].payment.date.to_string(), expected);
    }

    let adjusted = dated_loan_schedule(DatedLoanTerms {
        first_payment: "2024-01-01".parse().unwrap(),
        calendar: LoanPaymentCalendar {
            convention: BusinessDayConvention::ModifiedPreceding,
            ..terms.calendar.clone()
        },
        ..terms
    })
    .unwrap();
    assert_eq!(adjusted.payments[0].payment.date.to_string(), "2024-01-03");
}

#[test]
fn dated_anchor_changes_apply_without_backdating_a_payment() {
    let terms = DatedLoanTerms {
        issued_on: "2023-12-31".parse().unwrap(),
        first_payment: "2024-01-30".parse().unwrap(),
        months: 6,
        calendar: serde_json::from_value(json!({
            "monthly_anchor": "issue_date",
            "day_changes": [
                {"effective_on": "2024-06-10", "day": 25},
                {"effective_on": "2024-02-20", "day": 31},
                {"effective_on": "2024-04-20", "day": 10},
                {"effective_on": "2024-02-12", "day": 15}
            ]
        }))
        .unwrap(),
        ..terms()
    };
    let issued_anchor = dated_loan_schedule(DatedLoanTerms {
        calendar: LoanPaymentCalendar {
            day_changes: Vec::new(),
            ..terms.calendar.clone()
        },
        ..terms.clone()
    })
    .unwrap();
    assert_eq!(
        issued_anchor.payments[0].scheduled_on.to_string(),
        "2024-01-30"
    );
    assert_eq!(
        issued_anchor.payments[2].scheduled_on.to_string(),
        "2024-03-31"
    );

    let result = dated_loan_schedule(terms).unwrap();
    let dates: Vec<_> = result
        .payments
        .iter()
        .map(|row| row.scheduled_on.to_string())
        .collect();
    assert_eq!(
        dates,
        [
            "2024-01-30",
            "2024-02-15",
            "2024-03-31",
            "2024-04-30",
            "2024-05-10",
            "2024-06-25"
        ]
    );
    assert_eq!(result.payments.last().unwrap().payment.remaining, rub("0"));
}

#[test]
fn later_debit_and_accrual_cutoff_have_separate_accounting() {
    let terms = DatedLoanTerms {
        calendar: LoanPaymentCalendar {
            convention: BusinessDayConvention::Following,
            ..Default::default()
        },
        ..terms()
    };
    for (cutoff, assessment, expected_principal, expected_interest, first_interest, total) in [
        (
            AccrualCutoff::ScheduledDate,
            "2024-03-31",
            "36500",
            "20",
            "20",
            "170",
        ),
        (
            AccrualCutoff::ScheduledDate,
            "2024-04-01",
            "18250",
            "5",
            "20",
            "170",
        ),
        (
            AccrualCutoff::DebitDate,
            "2024-04-01",
            "18250",
            "0",
            "30",
            "175",
        ),
    ] {
        let result = dated_loan_schedule(DatedLoanTerms {
            as_of: Some(assessment.parse().unwrap()),
            calendar: LoanPaymentCalendar {
                accrual_cutoff: cutoff,
                ..terms.calendar.clone()
            },
            ..terms.clone()
        })
        .unwrap();
        assert_eq!(result.payments[0].scheduled_on.to_string(), "2024-03-31");
        assert_eq!(result.payments[0].payment.date.to_string(), "2024-04-01");
        assert_eq!(result.payments[0].payment.interest, rub(first_interest));
        assert_eq!(
            result.payments[1].accrual_start,
            result.payments[0].accrual_through
        );
        assert_eq!(result.outstanding_principal, rub(expected_principal));
        assert_eq!(result.accrued_interest, rub(expected_interest));
        assert_eq!(result.total_interest, rub(total));
    }
}

#[test]
fn early_debit_pays_interest_to_the_selected_contract_cutoff() {
    let terms = DatedLoanTerms {
        issued_on: "2024-03-28".parse().unwrap(),
        as_of: Some("2024-03-29".parse().unwrap()),
        calendar: LoanPaymentCalendar {
            convention: BusinessDayConvention::Preceding,
            accrual_cutoff: AccrualCutoff::ScheduledDate,
            ..Default::default()
        },
        ..terms()
    };
    let result = dated_loan_schedule(terms).unwrap();
    assert_eq!(result.payments[0].payment.date.to_string(), "2024-03-29");
    assert_eq!(result.payments[0].accrual_through.to_string(), "2024-03-31");
    assert_eq!(result.payments[0].payment.interest, rub("30"));
    assert_eq!(result.outstanding_principal, rub("18250"));
    assert_eq!(result.accrued_interest, rub("0"));
}

#[test]
fn rejects_conflicting_calendars_and_colliding_debit_dates() {
    let calendar: LoanPaymentCalendar = serde_json::from_value(json!({
        "holidays": ["2024-04-01"],
        "extra_working_days": ["2024-04-01"]
    }))
    .unwrap();
    assert!(matches!(
        dated_loan_schedule(DatedLoanTerms {
            calendar,
            ..terms()
        }),
        Err(CalculationError::InvalidTerms(_))
    ));
    let calendar: LoanPaymentCalendar = serde_json::from_value(json!({
        "day_changes": [
            {"effective_on": "2024-04-02", "day": 5},
            {"effective_on": "2024-04-02", "day": 15}
        ]
    }))
    .unwrap();
    assert!(matches!(
        dated_loan_schedule(DatedLoanTerms {
            calendar,
            ..terms()
        }),
        Err(CalculationError::InvalidTerms(_))
    ));

    let holidays = (31..=60)
        .map(|day| chrono::NaiveDate::from_yo_opt(2024, day).unwrap())
        .collect();
    let shifted = DatedLoanTerms {
        issued_on: "2024-01-01".parse().unwrap(),
        first_payment: "2024-01-31".parse().unwrap(),
        calendar: LoanPaymentCalendar {
            convention: BusinessDayConvention::Following,
            holidays,
            ..Default::default()
        },
        ..terms()
    };
    assert!(matches!(
        dated_loan_schedule(shifted),
        Err(CalculationError::InvalidDate(_))
    ));
}
