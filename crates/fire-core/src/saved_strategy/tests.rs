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
        transfers: vec![],
        savings: vec![],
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

    // Transfer 200.01 before the obligation: original account balance
    // 100.00 - 50.00 - 150.00 - 100.00 = -200.00. The transfer cures
    // the deficit with one cent left, without changing total cash or debt.
    let transfer_scope = SavedAccountScope {
        transfers: vec![SavedTransfer {
            date: date("2024-03-09"),
            from: 0,
            to: 1,
            amount: money(20_001),
        }],
        ..scope
    };
    let transferred = compare_saved_accounts(&input, &[], &[], &transfer_scope).unwrap();
    assert_eq!(transferred.calculation_version, "saved-strategy-v4");
    for (before, after) in result.variants.iter().zip(&transferred.variants) {
        assert_eq!(before.forecast, after.forecast);
        assert_eq!(before.net, after.net);
        assert_eq!(before.cash, after.cash);
    }
    let projected = &transferred.variants[0];
    assert_eq!(
        projected.account_forecasts[0].closing[&Currency::Rub],
        money(79_999)
    );
    assert_eq!(
        projected.account_forecasts[1].closing[&Currency::Rub],
        money(1)
    );
    assert!(projected.account_forecasts[1].first_shortfall.is_empty());

    // A transfer arriving on the expense day is not guaranteed to precede
    // the expense, so the receiving account still has a conservative gap.
    let mut transfer_scope = transfer_scope;
    transfer_scope.transfers[0].date = date("2024-03-10");
    let same_day = compare_saved_accounts(&input, &[], &[], &transfer_scope).unwrap();
    assert_eq!(
        same_day.variants[0].account_forecasts[1].first_shortfall[&Currency::Rub],
        date("2024-03-10")
    );
    // A transfer that exceeds available money is not silently funded by
    // the aggregate. All later values in that variant remain conditional.
    transfer_scope.transfers[0].amount = money(100_001);
    let unfunded = compare_saved_accounts(&input, &[], &[], &transfer_scope).unwrap();
    assert_eq!(
        unfunded.variants[0].account_forecasts[0].first_shortfall[&Currency::Rub],
        date("2024-03-10")
    );
    assert_eq!(unfunded.variants[0].forecast, baseline.forecast);

    transfer_scope.transfers[0].from = 1;
    assert!(compare_saved_accounts(&input, &[], &[], &transfer_scope).is_err());
    transfer_scope.transfers[0].from = 0;
    transfer_scope.transfers[0].amount = money(0);
    assert!(compare_saved_accounts(&input, &[], &[], &transfer_scope).is_err());
    transfer_scope.transfers[0].amount = money(1);
    transfer_scope.transfers[0].date = input.as_of;
    assert!(compare_saved_accounts(&input, &[], &[], &transfer_scope).is_err());
    let scope = SavedAccountScope {
        transfers: vec![],
        ..transfer_scope
    };
    let too_large = SavedStrategyInput {
        allocation: money(100_001),
        ..input
    };
    assert!(compare_saved_accounts(&too_large, &[], &[], &scope).is_err());
}

#[test]
fn existing_savings_reacts_to_each_decision_without_double_counting_cash() {
    use crate::{SavingsInput, SavingsPayment};
    let date = |text: &str| text.parse::<NaiveDate>().unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let as_of = date("2024-01-30");
    let input = SavedStrategyInput {
        as_of,
        horizon: date("2024-02-29"),
        opening: money(3_650_000),
        reserve: money(0),
        allocation: money(365_000),
        loan: DatedLoanTerms {
            principal: money(1_200_000),
            annual_percent: Decimal::ZERO,
            rate_changes: vec![],
            prepayments: vec![],
            issued_on: as_of,
            first_payment: date("2024-02-29"),
            payment_day: Some(29),
            months: 12,
            kind: LoanKind::Annuity,
            day_count: InterestDayCount::ActualByCalendarYear,
            as_of: None,
            calendar: LoanPaymentCalendar::default(),
        },
        deposit_template: DepositTerms {
            principal: money(100_000),
            annual_percent: Decimal::ZERO,
            start: date("2023-08-01"),
            maturity: date("2024-08-01"),
            payment: InterestPayment::AtMaturity,
            day_count: InterestDayCount::ActualByCalendarYear,
        },
        other_plans: vec![],
    };
    let history = SavingsInput {
        balance_on: date("2024-01-29"),
        through: input.horizon,
        opening: input.opening,
        annual_percent: Decimal::from(10),
        rate_changes: vec![],
        movements: vec![],
        payment: SavingsPayment::MonthlyCapitalization,
        day_count: InterestDayCount::Actual365Fixed,
        minimum_balance: None,
        maximum_eligible: None,
    };
    let mut scope = SavedAccountScope {
        savings: vec![SavedSavingsInput {
            manual_interest_dates: Default::default(),
            account: 0,
            payout_account: 0,
            history: history.clone(),
        }],
        ..SavedAccountScope::default()
    };
    let without = compare_saved(&input).unwrap();
    let result = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert_eq!(result.calculation_version, "saved-strategy-v5");
    // 2 days at 10 rubles: Jan 20.00. Feb uses 36,520.00:
    // 36,520 * 10% * 29 / 365 = 290.1589... = 290.16.
    let baseline = &result.variants[0];
    assert_eq!(baseline.savings[0].credits[0].interest, money(2_000));
    assert_eq!(baseline.savings[0].credits[1].interest, money(29_016));
    assert_eq!(baseline.savings[0].added_interest, money(31_016));
    assert_eq!(
        baseline.cash.amount - without.variants[0].cash.amount,
        money(31_016).amount
    );
    // Opening a new deposit removes 3,650 before February. The existing
    // account earns 32,870 * 10% * 29 / 365 = 261.16, 29 rubles less.
    let deposit = &result.variants[3];
    assert_eq!(deposit.savings[0].added_interest, money(28_116));
    assert_eq!(
        deposit.net.amount - without.variants[3].net.amount,
        money(28_116).amount
    );
    assert_eq!(deposit.savings[0].pending_interest, Some(money(0)));

    scope.extra_accounts.push(SavedAccountInput {
        opening: money(0),
        other_plans: vec![],
    });
    scope.loan_accounts = vec![0];
    scope.savings[0].payout_account = 1;
    scope.savings[0].history.payment = SavingsPayment::MonthlyPayout;
    let payout = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert_eq!(payout.variants[0].savings[0].added_interest, money(31_000));
    assert_eq!(
        payout.variants[0].account_forecasts[1].closing[&Currency::Rub],
        money(31_000)
    );
    assert_eq!(
        payout.variants[0].account_forecasts[0].closing[&Currency::Rub],
        without.variants[0].cash
    );
    scope.extra_accounts[0].other_plans.push(CashEvent {
        date: date("2024-01-31"),
        direction: Flow::In,
        amount: money(2_001),
        label: "Ручной план процентов".into(),
    });
    // A positive plan with any label does not stand in for interest.
    let unlinked = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert!(!unlinked.variants[0].savings[0].credits[0].manual_plan);
    assert_eq!(
        unlinked.variants[0].savings[0].added_interest,
        money(31_000)
    );
    scope.savings[0]
        .manual_interest_dates
        .insert(date("2024-01-31"));
    let planned = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert!(planned.variants[0].savings[0].credits[0].manual_plan);
    assert_eq!(planned.variants[0].savings[0].added_interest, money(29_000));
    assert_eq!(
        planned.variants[0].account_forecasts[1].closing[&Currency::Rub],
        money(31_001)
    );
    scope.extra_accounts[0].other_plans.clear();
    scope.savings[0].manual_interest_dates.clear();

    // A transfer is not a manual interest plan, even when its incoming leg
    // lands on the scheduled interest date.
    scope.transfers.push(SavedTransfer {
        date: date("2024-01-31"),
        from: 0,
        to: 1,
        amount: money(365_000),
    });
    let transferred = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert_eq!(
        transferred.variants[0].savings[0].added_interest,
        money(28_100)
    );
    assert!(!transferred.variants[0].savings[0].credits[0].manual_plan);
    assert_eq!(
        transferred.variants[0].account_forecasts[1].closing[&Currency::Rub],
        money(393_100)
    );
    // An impossible closing balance does not silently assume zero interest
    // or a successful transfer: the scenario remains explicitly incomplete.
    scope.transfers[0].amount = money(3_650_001);
    let deficit = compare_saved_accounts(&input, &[], &[], &scope).unwrap();
    assert!(deficit.variants[0].savings[0].error.is_some());
    assert_eq!(deficit.variants[0].savings[0].pending_interest, None);
    assert_eq!(
        deficit.variants[0].account_forecasts[0].first_shortfall[&Currency::Rub],
        date("2024-01-31")
    );
    scope.savings[0].history.opening = money(1);
    assert!(compare_saved_accounts(&input, &[], &[], &scope).is_err());
}
