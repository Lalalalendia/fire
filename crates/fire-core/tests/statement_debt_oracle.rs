use chrono::NaiveDate;
use fire_core::{
    Currency, InterestDayCount, Money, StatementDebtInput, StatementDebtPath, StatementDebtRate,
    StatementDebtStep, StatementGrace, StatementMinimum, StatementMinimumRule,
    compare_statement_debt,
};
use rust_decimal::Decimal;

fn d(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, 1, day).unwrap()
}

fn money(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn step(day: u32, interest: i64, fees: i64, payment: i64) -> StatementDebtStep {
    StatementDebtStep {
        date: d(day),
        interest: money(interest),
        fees: money(fees),
        payment: money(payment),
    }
}

#[test]
fn explicit_statement_charges_and_payments_conserve_debt_and_cash() {
    let input = StatementDebtInput {
        as_of: d(1),
        through: d(21),
        opening_principal: money(1000),
        opening_charges: money(50),
        baseline: StatementDebtPath {
            grace: None,
            minimums: vec![],
            rate: None,
            steps: vec![step(11, 40, 10, 300), step(21, 20, 0, 300)],
        },
        alternative: StatementDebtPath {
            grace: None,
            minimums: vec![],
            rate: None,
            steps: vec![step(11, 0, 10, 500), step(21, 0, 0, 300)],
        },
    };
    let result = compare_statement_debt(&input).unwrap();
    assert_eq!(result.baseline.points[0].charges_paid, money(100));
    assert_eq!(result.baseline.points[0].principal_paid, money(200));
    assert_eq!(result.baseline.closing_debt, money(520));
    assert_eq!(result.alternative.closing_debt, money(260));
    assert_eq!(result.cash_delta, money(-200));
    assert_eq!(result.debt_delta, money(-260));
    assert_eq!(result.capital_delta, money(60));
    let mut bad = input.clone();
    bad.alternative.steps[0].payment = money(2000);
    assert!(compare_statement_debt(&bad).is_err());
    let mut bad = input.clone();
    bad.alternative.steps.push(step(11, 0, 0, 1));
    assert!(compare_statement_debt(&bad).is_err());
    let mut bad = input.clone();
    bad.baseline.steps[0].date = d(1);
    assert!(compare_statement_debt(&bad).is_err());
    let mut bad = input;
    bad.baseline.steps[0].fees.currency = Currency::Usd;
    assert!(compare_statement_debt(&bad).is_err());
}

#[test]
fn conditional_simple_rate_excludes_old_charges_and_starts_inclusively() {
    let rate = StatementDebtRate {
        annual_percent: Decimal::from(10),
        effective_on: d(2),
        day_count: InterestDayCount::Actual365Fixed,
    };
    let input = StatementDebtInput {
        as_of: d(1),
        through: d(21),
        opening_principal: money(36500),
        opening_charges: money(50),
        baseline: StatementDebtPath {
            grace: None,
            minimums: vec![],
            rate: Some(rate),
            steps: vec![step(11, 0, 0, 3800)],
        },
        alternative: StatementDebtPath {
            grace: None,
            minimums: vec![],
            rate: Some(StatementDebtRate {
                effective_on: d(12),
                ..rate
            }),
            steps: vec![step(11, 0, 0, 3700)],
        },
    };
    let result = compare_statement_debt(&input).unwrap();
    // Ten days at 10/day. First payment clears 150 charges and 3650 principal.
    // Remaining 32850 accrues 9/day for ten further days.
    assert_eq!(result.baseline.points[0].interest, money(100));
    assert_eq!(result.baseline.points[0].principal_paid, money(3650));
    assert_eq!(result.baseline.closing_principal, money(32850));
    assert_eq!(result.baseline.closing_charges, money(90));
    assert_eq!(result.baseline.interest, money(190));
    // Alternative reaches the same principal before the explicitly delayed rate.
    assert_eq!(
        result.alternative.closing_debt,
        result.baseline.closing_debt
    );
    assert_eq!(result.alternative.interest, money(90));
    assert_eq!(result.cash_delta, money(100));
    assert_eq!(result.capital_delta, money(100));
    let mut bad = input;
    bad.baseline.steps[0].interest = money(1);
    assert!(compare_statement_debt(&bad).is_err());
}

#[test]
fn conditional_grace_and_minimum_payment_diagnostics() {
    // At 36.5% Actual/365, 1000 accrues exactly 1 per day.
    // Missing the full statement payoff on day 11 starts interest on day 2.
    let rate = StatementDebtRate {
        annual_percent: Decimal::new(365, 1),
        effective_on: d(2),
        day_count: InterestDayCount::Actual365Fixed,
    };
    let grace = StatementGrace {
        pay_by: d(11),
        required_payment: money(1000),
    };
    let minimum = StatementMinimum {
        after: d(1),
        due_on: d(11),
        rule: StatementMinimumRule::PercentOfStatement {
            statement_balance: money(1000),
            percent_bps: 5000,
            floor: money(100),
        },
    };
    let input = StatementDebtInput {
        as_of: d(1),
        through: d(21),
        opening_principal: money(1000),
        opening_charges: money(0),
        baseline: StatementDebtPath {
            rate: Some(rate),
            steps: vec![step(11, 0, 0, 400)],
            grace: Some(grace),
            minimums: vec![minimum],
        },
        alternative: StatementDebtPath {
            rate: Some(rate),
            steps: vec![step(11, 0, 0, 1000)],
            grace: Some(grace),
            minimums: vec![minimum],
        },
    };
    let result = compare_statement_debt(&input).unwrap();
    let a = &result.baseline;
    let b = &result.alternative;
    assert_eq!(a.points[0].interest, money(10));
    assert_eq!(a.closing_principal, money(610));
    assert_eq!(
        a.closing_charges,
        Money::new(Decimal::new(610, 2), Currency::Rub)
    );
    assert!(!a.grace.as_ref().unwrap().met);
    assert_eq!(a.grace.as_ref().unwrap().interest_from, Some(d(2)));
    assert!(b.grace.as_ref().unwrap().met);
    assert_eq!(b.grace.as_ref().unwrap().interest_from, Some(d(12)));
    assert_eq!(b.interest, money(0));
    assert_eq!(b.closing_debt, money(0));
    assert_eq!(a.minimums[0].required, money(500));
    assert_eq!(a.minimums[0].shortfall, money(100));
    assert_eq!(b.minimums[0].shortfall, money(0));
    let mut bad = input.clone();
    bad.baseline.minimums.push(minimum);
    assert!(compare_statement_debt(&bad).is_err());
    let mut bad = input.clone();
    bad.baseline.grace.as_mut().unwrap().pay_by = d(22);
    assert!(compare_statement_debt(&bad).is_err());
    let mut bad = input.clone();
    bad.baseline.rate = None;
    assert!(compare_statement_debt(&bad).is_err());
    let mut capped = input;
    capped.baseline.minimums[0].rule = StatementMinimumRule::PercentOfStatement {
        statement_balance: money(50),
        percent_bps: 1000,
        floor: money(100),
    };
    assert_eq!(
        compare_statement_debt(&capped).unwrap().baseline.minimums[0].required,
        money(50)
    );
}
