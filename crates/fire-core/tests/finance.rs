use chrono::NaiveDate;
use fire_core::{
    CalculationError, CashEvent, ComparisonInput, Currency, DepositTerms, Flow, InterestPayment,
    LoanKind, LoanTerms, Money, Prepayment, PrepaymentMode, Strategy, compare, forecast,
    loan_schedule, value_deposit,
};
use rust_decimal::Decimal;

fn d(value: &str) -> Decimal {
    value.parse().unwrap()
}

fn date(value: &str) -> NaiveDate {
    value.parse().unwrap()
}

fn rub(value: &str) -> Money {
    Money::new(d(value), Currency::Rub)
}

fn loan() -> LoanTerms {
    LoanTerms {
        principal: rub("120000"),
        annual_percent: d("12"),
        first_payment: date("2026-01-31"),
        months: 12,
        kind: LoanKind::Annuity,
    }
}

fn deposit(payment: InterestPayment) -> DepositTerms {
    DepositTerms {
        principal: rub("73000"),
        annual_percent: d("10"),
        start: date("2026-01-31"),
        maturity: date("2026-03-31"),
        payment,
        day_count: Default::default(),
    }
}

#[test]
fn monthly_annuity_matches_reference_and_closes() {
    let rows = loan_schedule(loan(), None).unwrap();
    // Independently calculated with 120000 * 0.01 / (1 - 1.01^-12).
    assert_eq!(rows[0].payment, rub("10661.85"));
    assert_eq!(rows[0].interest, rub("1200.00"));
    assert_eq!(rows[0].principal, rub("9461.85"));
    assert_eq!(rows[1].date, date("2026-02-28"));
    assert_eq!(rows[2].date, date("2026-03-31"));
    assert_eq!(rows.last().unwrap().remaining, rub("0"));
    assert_eq!(
        rows.iter().map(|row| row.principal.amount).sum::<Decimal>(),
        d("120000")
    );
}

#[test]
fn loan_interest_rounds_exact_half_cents_up() {
    for (annual_percent, principal_step, first_midpoint) in [(4, 300, 150), (17, 1200, 600)] {
        for cents in 0..64 {
            for offset in -1..=1 {
                let principal_cents = principal_step * cents + first_midpoint + offset;
                let terms = LoanTerms {
                    principal: Money::new(Decimal::new(principal_cents, 2), Currency::Rub),
                    annual_percent: Decimal::from(annual_percent),
                    months: 1,
                    ..loan()
                };
                let rows = loan_schedule(terms, None).unwrap();
                // Exact integer rate in cents with a half-denominator rounding offset.
                let expected_cents = (principal_cents * annual_percent + 600) / 1200;
                assert_eq!(
                    rows[0].interest.amount,
                    Decimal::new(expected_cents, 2),
                    "{principal_cents} cents at {annual_percent}% APR",
                );
            }
        }
    }
}

#[test]
fn prepayment_preserves_comparison_budget_and_changes_planned_payment_or_duration() {
    let baseline = loan_schedule(loan(), None).unwrap();
    let term = loan_schedule(
        loan(),
        Some(Prepayment {
            amount: rub("30000"),
            mode: PrepaymentMode::ReduceTerm,
        }),
    )
    .unwrap();
    let payment = loan_schedule(
        loan(),
        Some(Prepayment {
            amount: rub("30000"),
            mode: PrepaymentMode::ReducePayment,
        }),
    )
    .unwrap();
    assert_eq!(term[0].payment, baseline[0].payment);
    assert!(term.len() < baseline.len());
    assert_eq!(payment.len(), baseline.len());
    assert_eq!(payment[0].payment, rub("7996.39"));
    assert_eq!(
        term.iter().map(|row| row.principal.amount).sum::<Decimal>(),
        d("90000")
    );
    assert_eq!(
        payment
            .iter()
            .map(|row| row.principal.amount)
            .sum::<Decimal>(),
        d("90000")
    );
}

#[test]
fn zero_interest_and_differentiated_schedules_close_to_the_cent() {
    let terms = LoanTerms {
        principal: rub("100.01"),
        annual_percent: d("0"),
        months: 3,
        kind: LoanKind::EqualPrincipal,
        ..loan()
    };
    let schedule = loan_schedule(terms, None).unwrap();
    assert_eq!(
        schedule
            .iter()
            .map(|row| row.payment.amount)
            .collect::<Vec<_>>(),
        vec![d("33.34"), d("33.34"), d("33.33")]
    );
}

#[test]
fn deposit_distinguishes_accrual_payout_and_capitalization() {
    let midpoint = date("2026-02-28");
    let end = date("2026-03-31");
    let simple = value_deposit(deposit(InterestPayment::AtMaturity), midpoint).unwrap();
    assert_eq!(simple.interest_earned, rub("560"));
    assert_eq!(simple.locked_value, rub("73560"));
    assert!(simple.payouts.is_empty());
    let paid = value_deposit(deposit(InterestPayment::MonthlyPayout), end).unwrap();
    assert_eq!(paid.interest_earned, rub("1180"));
    assert_eq!(
        paid.payouts,
        vec![
            (midpoint, rub("560")),
            (end, rub("620")),
            (end, rub("73000"))
        ]
    );
    let capitalized = value_deposit(deposit(InterestPayment::MonthlyCapitalization), end).unwrap();
    assert_eq!(capitalized.payouts, vec![(end, rub("74184.76"))]);
}

#[test]
fn deposit_uses_actual_days_in_leap_year_under_fixed_365_convention() {
    let terms = DepositTerms {
        start: date("2028-02-28"),
        maturity: date("2028-03-01"),
        ..deposit(InterestPayment::AtMaturity)
    };
    assert_eq!(
        value_deposit(terms, terms.maturity)
            .unwrap()
            .interest_earned,
        rub("40")
    );
}

#[test]
fn spending_cannot_use_another_currency_or_an_undated_intraday_receipt() {
    let day = date("2026-12-11");
    let usd = |amount| Money::new(d(amount), Currency::Usd);
    let events = [
        CashEvent {
            date: day,
            direction: Flow::In,
            amount: usd("80"),
            label: "Поступление".into(),
        },
        CashEvent {
            date: day,
            direction: Flow::Out,
            amount: usd("70"),
            label: "Оплата".into(),
        },
    ];
    let result = forecast(&[rub("100000"), usd("30")], &[], &events).unwrap();
    assert_eq!(result.first_shortfall[&Currency::Usd], day);
    assert_eq!(result.minimum[&Currency::Usd], usd("-40"));
    assert_eq!(result.closing[&Currency::Usd], usd("40"));
    assert_eq!(result.closing[&Currency::Rub], rub("100000"));
}

#[test]
fn deposit_keeps_capital_but_exposes_cash_gap() {
    let input = ComparisonInput {
        start: date("2026-12-01"),
        horizon: date("2026-12-31"),
        opening: rub("100000"),
        reserve: rub("0"),
        allocation: rub("70000"),
        loan: LoanTerms {
            first_payment: date("2026-12-31"),
            ..loan()
        },
        bond: None,
        deposit_annual_percent: d("0"),
        deposit_maturity: date("2026-12-31"),
        deposit_payment: InterestPayment::AtMaturity,
        deposit_day_count: Default::default(),
        cash_events: vec![CashEvent {
            date: date("2026-12-11"),
            direction: Flow::Out,
            amount: rub("60000"),
            label: "Обязательный платёж".into(),
        }],
    };

    let result = compare(&input).unwrap();
    assert_eq!(result.variants.len(), 4);
    let baseline = &result.variants[0];
    let deposited = result
        .variants
        .iter()
        .find(|row| row.strategy == Strategy::Deposit)
        .unwrap();
    let day = &deposited.forecast.days[1];
    assert_eq!(day.lowest, rub("-30000"));
    assert_eq!(
        deposited.forecast.first_shortfall[&Currency::Rub],
        date("2026-12-11")
    );
    assert!(deposited.conditional);
    assert!(!baseline.conditional);
    assert_eq!(baseline.net_worth, deposited.net_worth);
    assert_eq!(
        serde_json::to_value(&result).unwrap()["variants"][0]["net_worth"]["amount"].as_str(),
        Some("-81200.00")
    );
}

#[test]
fn rejects_fractional_minor_units_and_incompatible_currency() {
    assert_eq!(
        loan_schedule(
            LoanTerms {
                principal: rub("1.234"),
                ..loan()
            },
            None
        ),
        Err(CalculationError::InvalidAmount("остаток кредита"))
    );
    let usd = Money::new(d("50"), Currency::Usd);
    assert_eq!(
        loan_schedule(
            loan(),
            Some(Prepayment {
                amount: usd,
                mode: PrepaymentMode::ReduceTerm
            })
        ),
        Err(CalculationError::CurrencyMismatch)
    );
}

#[test]
fn large_deposit_input_returns_a_validation_error() {
    let terms = DepositTerms {
        principal: rub("1000000000000"),
        annual_percent: d("100"),
        start: date("2026-01-01"),
        maturity: date("2075-01-01"),
        payment: InterestPayment::MonthlyCapitalization,
        day_count: Default::default(),
    };
    assert!(value_deposit(terms, terms.maturity).is_err());
}

#[test]
fn bond_comparison_uses_the_same_budget_and_only_changes_its_own_cash_flows() {
    use fire_core::{BondFlow, BondInput};
    let mut input = ComparisonInput {
        start: date("2026-12-01"),
        horizon: date("2027-12-01"),
        opening: rub("10000"),
        reserve: rub("0"),
        allocation: rub("2000"),
        loan: LoanTerms {
            first_payment: date("2026-12-31"),
            principal: rub("12000"),
            ..loan()
        },
        deposit_annual_percent: d("0"),
        deposit_maturity: date("2027-12-01"),
        deposit_payment: InterestPayment::AtMaturity,
        deposit_day_count: Default::default(),
        cash_events: vec![],
        bond: Some(BondInput {
            settlement: date("2026-12-01"),
            nominal: rub("1000"),
            quantity: 2,
            clean_price_percent: d("98"),
            commission: rub("10"),
            accrued_coupon_per_unit: rub("15"),
            flows: vec![BondFlow {
                date: date("2027-12-01"),
                coupon_per_unit: rub("75"),
                redemption_per_unit: rub("1000"),
            }],
            projected_coupon: false,
        }),
    };
    let result = compare(&input).unwrap();
    assert_eq!(result.variants.len(), 5);
    assert_eq!(result.variants[4].strategy, Strategy::Bond);
    assert_eq!(
        result.variants[4].net_worth.amount - result.variants[0].net_worth.amount,
        d("150")
    );
    input.allocation = rub("1900");
    assert!(compare(&input).is_err());
}

fn short_horizon_comparison() -> ComparisonInput {
    ComparisonInput {
        start: date("2026-01-01"),
        horizon: date("2026-01-16"),
        opening: rub("100000"),
        reserve: rub("0"),
        allocation: rub("50000"),
        loan: LoanTerms {
            principal: rub("100000"),
            annual_percent: d("24"),
            first_payment: date("2026-02-01"),
            months: 12,
            kind: LoanKind::Annuity,
        },
        deposit_annual_percent: d("12"),
        deposit_maturity: date("2026-06-01"),
        deposit_payment: InterestPayment::AtMaturity,
        deposit_day_count: Default::default(),
        cash_events: Vec::new(),
        bond: None,
    }
}

#[test]
fn short_horizon_compares_deposit_accrual_with_the_savings_from_prepayment() {
    let result = compare(&short_horizon_comparison()).unwrap();
    let [baseline, term, payment, deposit] = result.variants.as_slice() else {
        panic!("expected the four standard strategies");
    };

    for prepaid in [term, payment] {
        assert_eq!(prepaid.outstanding_debt, rub("50000"));
        assert_eq!(prepaid.accrued_loan_interest, Some(rub("483.87")));
        assert_eq!(prepaid.loan_interest, rub("0"));
        assert_eq!(prepaid.net_worth, rub("-483.87"));
        assert_eq!(prepaid.forecast.closing[&Currency::Rub], rub("50000"));
        assert!(prepaid.net_worth.amount > deposit.net_worth.amount);
    }

    assert_eq!(baseline.accrued_loan_interest, Some(rub("967.74")));
    assert_eq!(baseline.net_worth, rub("-967.74"));
    assert_eq!(deposit.deposit_interest, rub("246.58"));
    assert_eq!(
        deposit.accrued_loan_interest,
        baseline.accrued_loan_interest
    );
    assert_eq!(deposit.net_worth, rub("-721.16"));
}

#[test]
fn accrued_interest_resets_on_payment_dates_and_stops_at_payoff() {
    let mut input = short_horizon_comparison();
    input.loan = LoanTerms {
        kind: LoanKind::EqualPrincipal,
        months: 2,
        ..loan()
    };

    for (horizon, principal, paid, accrued) in [
        ("2026-01-01", "120000", "0", "0"),
        ("2026-01-31", "60000", "1200", "0"),
        ("2026-02-14", "60000", "1200", "300"),
        ("2026-02-28", "0", "1800", "0"),
        ("2026-03-15", "0", "1800", "0"),
    ] {
        input.horizon = date(horizon);
        let baseline = &compare(&input).unwrap().variants[0];
        assert_eq!(baseline.outstanding_debt, rub(principal), "{horizon}");
        assert_eq!(baseline.loan_interest, rub(paid), "{horizon}");
        assert_eq!(
            baseline.accrued_loan_interest,
            Some(rub(accrued)),
            "{horizon}"
        );
    }

    input.allocation = input.opening;
    input.loan.principal = input.opening;
    let fully_prepaid = &compare(&input).unwrap().variants[1];
    assert!(fully_prepaid.loan_schedule.is_empty());
    assert_eq!(fully_prepaid.outstanding_debt, rub("0"));
    assert_eq!(fully_prepaid.accrued_loan_interest, Some(rub("0")));
}

#[test]
fn accrual_uses_unrounded_monthly_interest_before_applying_money_rounding() {
    let mut input = short_horizon_comparison();
    input.horizon = date("2026-01-02");
    input.allocation = rub("0");
    input.loan = LoanTerms {
        principal: rub("1000.50"),
        annual_percent: d("12"),
        first_payment: date("2026-01-03"),
        months: 1,
        kind: LoanKind::Annuity,
    };
    let baseline = &compare(&input).unwrap().variants[0];

    assert_eq!(baseline.loan_schedule[0].interest, rub("10.01"));
    assert_eq!(baseline.accrued_loan_interest, Some(rub("5.00")));
}

#[test]
fn accrued_loan_interest_rounds_exact_half_cents_up() {
    let mut input = short_horizon_comparison();
    input.start = date("2026-03-01");
    input.horizon = date("2026-03-16");
    input.allocation = rub("0");
    input.loan = LoanTerms {
        principal: rub("1503.00"),
        annual_percent: d("4"),
        first_payment: date("2026-03-31"),
        months: 1,
        ..loan()
    };

    let baseline = &compare(&input).unwrap().variants[0];
    assert_eq!(baseline.loan_schedule[0].interest, rub("5.01"));
    assert_eq!(baseline.accrued_loan_interest, Some(rub("2.51")));
}

#[test]
fn saved_comparison_without_accrued_interest_keeps_its_original_result() {
    let mut old = serde_json::to_value(compare(&short_horizon_comparison()).unwrap()).unwrap();
    old["calculation_version"] = "2026-12-01.2".into();
    for variant in old["variants"].as_array_mut().unwrap() {
        variant
            .as_object_mut()
            .unwrap()
            .remove("accrued_loan_interest");
    }
    old["variants"][0]["net_worth"] = serde_json::to_value(rub("0")).unwrap();

    let loaded: fire_core::Comparison = serde_json::from_value(old.clone()).unwrap();
    assert_eq!(loaded.variants[0].net_worth, rub("0"));
    assert_eq!(loaded.variants[0].accrued_loan_interest, None);
    assert_eq!(serde_json::to_value(loaded).unwrap(), old);
}
