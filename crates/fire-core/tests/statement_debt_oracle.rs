use chrono::NaiveDate;
use fire_core::{
    Currency, InterestDayCount, Money, StatementDebtInput, StatementDebtPath, StatementDebtRate,
    StatementDebtStep, compare_statement_debt,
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
            rate: None,
            steps: vec![step(11, 40, 10, 300), step(21, 20, 0, 300)],
        },
        alternative: StatementDebtPath {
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
            rate: Some(rate),
            steps: vec![step(11, 0, 0, 3800)],
        },
        alternative: StatementDebtPath {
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
