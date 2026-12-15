use chrono::{Duration, NaiveDate};
use fire_core::{
    Charge, Collateral, Currency, MarginScenarioInput, MarginScenarioMovement, MarginScenarioPath,
    MarginTariff, Mark, Money, PortfolioInput, PortfolioScenarioInput, PortfolioScenarioPath, Tier,
    Trade, TradeKind, compare_margin_scenarios, compare_portfolio_scenarios,
};
use rust_decimal::Decimal;

fn date(offset: i64) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, 1).unwrap() + Duration::days(offset)
}

fn money(cents: i64) -> Money {
    Money::new(Decimal::new(cents, 2), Currency::Rub)
}

fn tariff(day: i64, annual_tenths: i64) -> MarginTariff {
    MarginTariff {
        effective_from: date(day),
        free_limit: money(0),
        charge_on_excess: false,
        day_basis: 365,
        charge_weekends: true,
        tiers: vec![Tier {
            from_debt: money(0),
            charge: Charge::AnnualPercent(Decimal::new(annual_tenths, 1)),
        }],
    }
}

fn movement(day: i64, draw: i64, repay: i64, pay: i64, capitalize: i64) -> MarginScenarioMovement {
    MarginScenarioMovement {
        date: date(day),
        draw: money(draw),
        repay_principal: money(repay),
        pay_fees: money(pay),
        capitalize_fees: money(capitalize),
    }
}

fn margin_input() -> MarginScenarioInput {
    let collateral = vec![Collateral {
        mark: money(10_000_000),
        haircut_percent: Decimal::from(20),
        stress_drop_percent: Decimal::from(25),
    }];
    MarginScenarioInput {
        as_of: date(0),
        through: date(3),
        opening_principal: money(10_000_000),
        opening_unpaid_fees: money(5_000),
        baseline: MarginScenarioPath {
            tariffs: vec![tariff(0, 365)],
            movements: vec![],
            closing_collateral: collateral.clone(),
        },
        alternative: MarginScenarioPath {
            tariffs: vec![tariff(0, 365), tariff(3, 730)],
            movements: vec![
                movement(1, 0, 2_000_000, 13_000, 0),
                movement(2, 1_000_000, 0, 0, 9_000),
            ],
            closing_collateral: collateral,
        },
    }
}

#[test]
fn margin_cash_fee_and_principal_conserve_exact_cents() {
    // Independent integer-cent fixture: day 1/2 = principal / 1000;
    // day 3 = principal / 500. Capitalization is not a cash receipt.
    let result = compare_margin_scenarios(&margin_input()).unwrap();
    assert_eq!(result.baseline.accrued_fees, money(30_000));
    assert_eq!(result.baseline.closing_unpaid_fees, money(35_000));
    assert_eq!(result.alternative.closing_principal, money(9_009_000));
    assert_eq!(result.alternative.closing_unpaid_fees, money(18_018));
    assert_eq!(result.alternative.accrued_fees, money(35_018));
    assert_eq!(result.alternative.broker_cash_delta, money(-1_013_000));
    assert_eq!(result.debt_delta, money(-1_007_982));
    assert_eq!(result.funding_capital_delta, money(-5_018));
    assert_eq!(result.accrued_fees_delta, money(5_018));
    assert_eq!(
        result.alternative.coverage_after_fees,
        Some(money(-1_027_018))
    );
    assert_eq!(
        result.alternative.stressed_coverage_after_fees,
        Some(money(-3_027_018))
    );
    assert_eq!(
        result
            .alternative
            .days
            .iter()
            .map(|row| row.charged)
            .collect::<Vec<_>>(),
        [money(8_000), money(9_000), money(18_018)]
    );
    assert_eq!(result.alternative.days[0].date, date(1));
}

#[test]
fn margin_rejects_unfunded_settlement_ambiguous_dates_and_currency() {
    let mut input = margin_input();
    input.alternative.movements[0].pay_fees = money(13_001);
    assert!(compare_margin_scenarios(&input).is_err());
    let mut input = margin_input();
    input.alternative.movements[1].date = date(1);
    assert!(compare_margin_scenarios(&input).is_err());
    let mut input = margin_input();
    input.alternative.movements[0].date = date(0);
    assert!(compare_margin_scenarios(&input).is_err());
    let mut input = margin_input();
    input.alternative.movements[0].draw.currency = Currency::Usd;
    assert!(compare_margin_scenarios(&input).is_err());
    let mut input = margin_input();
    input.alternative.movements[0].repay_principal = money(10_000_001);
    assert!(compare_margin_scenarios(&input).is_err());
    let mut input = margin_input();
    input.alternative.tariffs[1].effective_from = date(4);
    assert!(compare_margin_scenarios(&input).is_err());
}

fn trade(day: i64, kind: TradeKind, quantity: u32, price: i64, fee: i64) -> Trade {
    Trade {
        date: date(day),
        account: "broker".into(),
        instrument: "A".into(),
        kind,
        quantity: Decimal::from(quantity),
        price: money(price),
        fee: money(fee),
    }
}

fn mark(day: i64, price: i64) -> Mark {
    Mark {
        instrument: "A".into(),
        date: date(day),
        price: money(price),
    }
}

fn portfolio_input() -> PortfolioScenarioInput {
    PortfolioScenarioInput {
        opening: PortfolioInput {
            as_of: date(0),
            trades: vec![trade(-1, TradeKind::Buy, 100, 10_000, 0)],
            marks: vec![mark(0, 12_000)],
        },
        through: date(3),
        baseline: PortfolioScenarioPath::default(),
        alternative: PortfolioScenarioPath {
            trades: vec![
                trade(1, TradeKind::Sell, 30, 13_000, 1_000),
                trade(2, TradeKind::Buy, 10, 10_000, 500),
            ],
            marks: vec![mark(3, 11_000)],
        },
    }
}

#[test]
fn portfolio_cash_and_market_value_are_not_double_counted() {
    let input = portfolio_input();
    let result = compare_portfolio_scenarios(&input).unwrap();
    // 100 * 120 -> 80 * 110; 30 * 130 - 10 - 10 * 100 - 5.
    let delta = &result.deltas[0];
    assert_eq!(delta.currency, Currency::Rub);
    assert_eq!(delta.market_delta, money(-320_000));
    assert_eq!(delta.cash_delta, money(288_500));
    assert_eq!(delta.capital_delta, money(-31_500));
    assert_eq!(result.alternative.cash_events[0].amount, money(389_000));
    assert_eq!(result.alternative.cash_events[1].amount, money(-100_500));
    assert_eq!(
        result.alternative.closing.positions[0].quantity,
        Decimal::from(80)
    );
    assert_eq!(input.opening.trades.len(), 1);
    assert_eq!(
        result.baseline.closing.positions[0].mark_date,
        Some(date(0))
    );
}

#[test]
fn portfolio_rejects_overselling_missing_marks_and_future_facts() {
    let mut input = portfolio_input();
    input.alternative.trades[0].quantity = Decimal::from(101);
    assert!(compare_portfolio_scenarios(&input).is_err());
    let mut input = portfolio_input();
    input.alternative.trades[1].instrument = "B".into();
    assert!(compare_portfolio_scenarios(&input).is_err());
    let mut input = portfolio_input();
    input.opening.marks[0].date = date(-1);
    assert!(compare_portfolio_scenarios(&input).is_err());
    let mut input = portfolio_input();
    input.opening.trades[0].date = date(1);
    assert!(compare_portfolio_scenarios(&input).is_err());
    let mut input = portfolio_input();
    input.alternative.marks.push(mark(3, 12_000));
    assert!(compare_portfolio_scenarios(&input).is_err());
}
