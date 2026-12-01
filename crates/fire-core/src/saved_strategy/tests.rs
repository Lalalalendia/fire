use super::*;
use crate::{Currency, InterestDayCount, InterestPayment, LoanKind, LoanPaymentCalendar};

#[test]
fn compares_the_same_horizon_and_keeps_unrelated_plans_in_each_variant() {
    let date = |text: &str| text.parse::<NaiveDate>().unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let as_of = date("2024-02-28");
    let input = SavedStrategyInput {
        as_of,
        horizon: date("2024-03-31"),
        opening: money(100_000),
        reserve: money(50_000),
        allocation: money(20_000),
        loan: DatedLoanTerms {
            principal: money(120_000),
            annual_percent: Decimal::ZERO,
            rate_changes: vec![],
            prepayments: vec![],
            issued_on: as_of,
            first_payment: date("2024-03-30"),
            payment_day: Some(30),
            months: 12,
            kind: LoanKind::Annuity,
            day_count: InterestDayCount::ActualByCalendarYear,
            as_of: None,
            calendar: LoanPaymentCalendar::default(),
        },
        deposit_template: DepositTerms {
            principal: money(50_000),
            annual_percent: Decimal::ZERO,
            start: date("2023-08-01"),
            maturity: date("2024-02-01"),
            payment: InterestPayment::AtMaturity,
            day_count: InterestDayCount::ActualByCalendarYear,
        },
        other_plans: vec![CashEvent {
            date: date("2024-03-28"),
            amount: money(35_000),
            direction: Flow::Out,
            label: "Аренда".into(),
        }],
    };
    let result = compare_saved(&input).unwrap();
    assert_eq!(result.decision_on, date("2024-02-29"));
    assert_eq!(result.horizon, input.horizon);
    assert!(input.loan.prepayments.is_empty());
    assert_eq!(result.variants[0].cash, money(55_000));
    assert_eq!(result.variants[0].debt, money(110_000));
    assert_eq!(result.variants[1].cash, money(35_000));
    assert_eq!(result.variants[1].debt, money(90_000));
    assert_eq!(result.variants[3].locked_deposit, money(20_000));
    for variant in result.variants {
        assert_eq!(variant.net, money(-55_000));
        assert!(
            variant
                .forecast
                .days
                .iter()
                .any(|day| day.date == date("2024-03-28"))
        );
    }
}

#[test]
fn several_contracts_share_one_budget_and_keep_other_debts() {
    let date = |text: &str| text.parse::<NaiveDate>().unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let as_of = date("2024-02-28");
    let loan = DatedLoanTerms {
        principal: money(120_000),
        annual_percent: Decimal::ZERO,
        rate_changes: vec![],
        prepayments: vec![],
        issued_on: as_of,
        first_payment: date("2024-03-30"),
        payment_day: Some(30),
        months: 12,
        kind: LoanKind::Annuity,
        day_count: InterestDayCount::ActualByCalendarYear,
        as_of: None,
        calendar: LoanPaymentCalendar::default(),
    };
    let template = DepositTerms {
        principal: money(50_000),
        annual_percent: Decimal::ZERO,
        start: date("2023-08-01"),
        maturity: date("2024-02-01"),
        payment: InterestPayment::AtMaturity,
        day_count: InterestDayCount::ActualByCalendarYear,
    };
    let input = SavedStrategyInput {
        as_of,
        horizon: date("2024-03-31"),
        opening: money(100_000),
        reserve: money(50_000),
        allocation: money(20_000),
        loan: loan.clone(),
        deposit_template: template,
        other_plans: vec![CashEvent {
            date: date("2024-03-28"),
            amount: money(35_000),
            direction: Flow::Out,
            label: "Аренда".into(),
        }],
    };
    let second = DatedLoanTerms {
        principal: money(60_000),
        ..loan
    };
    let result = compare_saved_alternatives(&input, &[second], &[template]).unwrap();
    assert_eq!(result.calculation_version, "saved-strategy-v2");
    assert_eq!(result.variants.len(), 7);
    let baseline = &result.variants[0];
    assert_eq!(baseline.cash, money(50_000));
    assert_eq!(baseline.debt, money(165_000));
    let target = &result.variants[3];
    assert_eq!(target.target_index, Some(1));
    assert_eq!(target.cash, money(30_000));
    assert_eq!(target.debt, money(145_000));
    assert_eq!(result.variants[6].locked_deposit, money(20_000));
    for variant in result.variants {
        assert_eq!(variant.net, money(-115_000));
        let events = variant.forecast.days.iter().flat_map(|day| &day.events);
        assert_eq!(events.filter(|event| event.label == "Аренда").count(), 1);
    }
    assert!(input.loan.prepayments.is_empty());
}

#[test]
fn a_higher_net_value_can_leave_a_cash_shortfall_before_income() {
    let date = |text: &str| text.parse::<NaiveDate>().unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let as_of = date("2024-02-28");
    let bill_date = date("2024-03-10");
    let input = SavedStrategyInput {
        as_of,
        horizon: date("2024-03-31"),
        opening: money(100_000),
        reserve: money(5_000),
        allocation: money(70_000),
        loan: DatedLoanTerms {
            principal: money(100_000),
            annual_percent: Decimal::ZERO,
            rate_changes: vec![],
            prepayments: vec![],
            issued_on: as_of,
            first_payment: date("2024-04-01"),
            payment_day: Some(1),
            months: 12,
            kind: LoanKind::Annuity,
            day_count: InterestDayCount::ActualByCalendarYear,
            as_of: None,
            calendar: LoanPaymentCalendar::default(),
        },
        deposit_template: DepositTerms {
            principal: money(50_000),
            annual_percent: Decimal::from(12),
            start: date("2023-08-01"),
            maturity: date("2023-09-10"),
            payment: InterestPayment::AtMaturity,
            day_count: InterestDayCount::ActualByCalendarYear,
        },
        other_plans: vec![
            CashEvent {
                date: bill_date,
                amount: money(60_000),
                direction: Flow::Out,
                label: "Обязательный платёж".into(),
            },
            CashEvent {
                date: date("2024-03-20"),
                amount: money(50_000),
                direction: Flow::In,
                label: "Поступление".into(),
            },
        ],
    };
    let result = compare_saved(&input).unwrap();
    let baseline = &result.variants[0];
    let deposit = &result.variants[3];
    // An independent calculation in cents gives 70_000 * 12% * 31 / 366 = 711.475... .
    assert_eq!(deposit.locked_deposit, money(70_711));
    assert_eq!(deposit.net, money(-9_289));
    assert_eq!(baseline.net, money(-10_000));
    assert_eq!(deposit.cash, money(20_000));
    assert_eq!(deposit.forecast.minimum[&Currency::Rub], money(-30_000));
    assert_eq!(deposit.forecast.first_shortfall[&Currency::Rub], bill_date);
    assert!(baseline.forecast.first_shortfall.is_empty());
}

#[test]
fn separate_accounts_do_not_hide_shortfall_or_fund_a_decision_implicitly() {
    let date = |text: &str| text.parse::<NaiveDate>().unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let as_of = date("2024-02-28");
    let input = SavedStrategyInput {
        as_of,
        horizon: date("2024-03-31"),
        opening: money(100_000),
        reserve: money(10_000),
        allocation: money(20_000),
        loan: DatedLoanTerms {
            principal: money(120_000),
            annual_percent: Decimal::ZERO,
            rate_changes: vec![],
            prepayments: vec![ScheduledLoanPrepayment {
                date: date("2024-02-29"),
                amount: money(5_000),
                mode: PrepaymentMode::ReduceTerm,
            }],
            issued_on: as_of,
            first_payment: date("2024-03-30"),
            payment_day: Some(30),
            months: 12,
            kind: LoanKind::Annuity,
            day_count: InterestDayCount::ActualByCalendarYear,
            as_of: None,
            calendar: LoanPaymentCalendar::default(),
        },
        deposit_template: DepositTerms {
            principal: money(50_000),
            annual_percent: Decimal::ZERO,
            start: date("2023-08-01"),
            maturity: date("2024-02-01"),
            payment: InterestPayment::AtMaturity,
            day_count: InterestDayCount::ActualByCalendarYear,
        },
        other_plans: vec![],
    };
    let scope = SavedAccountScope {
        extra_accounts: vec![SavedAccountInput {
            opening: money(10_000),
            other_plans: vec![CashEvent {
                date: date("2024-03-10"),
                amount: money(15_000),
                direction: Flow::Out,
                label: "Обязательный расход".into(),
            }],
        }],
        loan_accounts: vec![1],
    };
    let result = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert_eq!(result.calculation_version, "saved-strategy-v3");
    let baseline = &result.variants[0];
    assert_eq!(baseline.cash, money(80_000));
    assert_eq!(baseline.debt, money(105_000));
    assert_eq!(baseline.net, money(-25_000));
    assert!(baseline.forecast.first_shortfall.is_empty());
    assert_eq!(
        baseline.account_forecasts[0].closing[&Currency::Rub],
        money(100_000)
    );
    assert_eq!(
        baseline.account_forecasts[1].first_shortfall[&Currency::Rub],
        date("2024-03-10")
    );
    assert_eq!(
        baseline.account_forecasts[1].closing[&Currency::Rub],
        money(-20_000)
    );
    let reduced = &result.variants[1];
    assert_eq!(reduced.cash, money(60_000));
    assert_eq!(reduced.debt, money(85_000));
    assert_eq!(reduced.net, baseline.net);
    assert_eq!(
        reduced.account_forecasts[0].closing[&Currency::Rub],
        money(80_000)
    );
    assert_eq!(
        reduced.account_forecasts[1].closing[&Currency::Rub],
        money(-20_000)
    );
    assert_eq!(
        reduced.account_forecasts[0]
            .days
            .iter()
            .flat_map(|day| &day.events)
            .filter(|event| event.label == "Досрочный платёж")
            .map(|event| event.amount)
            .collect::<Vec<_>>(),
        vec![money(20_000)]
    );
    assert_eq!(
        reduced.account_forecasts[1]
            .days
            .iter()
            .flat_map(|day| &day.events)
            .filter(|event| event.label == "Досрочный платёж")
            .map(|event| event.amount)
            .collect::<Vec<_>>(),
        vec![money(5_000)]
    );
    let deposit = &result.variants[3];
    assert_eq!(
        deposit.account_forecasts[0].closing[&Currency::Rub],
        money(80_000)
    );
    assert_eq!(
        deposit.account_forecasts[1].closing[&Currency::Rub],
        money(-20_000)
    );
    assert_eq!(deposit.net, baseline.net);

    let too_large = SavedStrategyInput {
        allocation: money(100_001),
        ..input
    };
    assert!(compare_saved_accounts(&too_large, &[], &[], &scope).is_err());
}
