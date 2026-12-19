use chrono::NaiveDate;
use fire_core::{
    Currency, Money, PortfolioInput, Trade, TradeKind, calculate_portfolio,
    portfolio_trade_accounting,
};
use rust_decimal::Decimal;

fn money(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn trade(kind: TradeKind, quantity: Decimal, price: i64, day: u32) -> Trade {
    Trade {
        date: NaiveDate::from_ymd_opt(2027, 1, day).unwrap(),
        account: "Broker".into(),
        instrument: "bond:example".into(),
        kind,
        quantity,
        price: money(price),
        fee: money(0),
    }
}

fn input(trades: Vec<Trade>) -> PortfolioInput {
    PortfolioInput {
        as_of: NaiveDate::from_ymd_opt(2027, 1, 31).unwrap(),
        trades,
        marks: vec![],
    }
}

#[test]
fn amortization_and_redemption_separate_principal_from_profit() {
    let request = input(vec![
        trade(TradeKind::Buy, Decimal::from(10), 920, 1),
        trade(TradeKind::Amortization, Decimal::new(25, 2), 2500, 2),
        trade(TradeKind::Income, Decimal::ZERO, 300, 2),
        trade(TradeKind::Amortization, Decimal::new(5, 1), 3750, 3),
        trade(TradeKind::Redemption, Decimal::from(10), 375, 4),
    ]);
    let accounting = portfolio_trade_accounting(&request).unwrap();
    assert_eq!(accounting[&1].cash, money(2500));
    assert_eq!(accounting[&1].cost_change, Decimal::from(-2300));
    assert_eq!(accounting[&1].realized, Decimal::from(200));
    assert_eq!(accounting[&3].quantity_before, Decimal::from(10));
    assert_eq!(accounting[&3].cost_change, Decimal::from(-3450));
    assert_eq!(accounting[&4].cost_change, Decimal::from(-3450));
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].quantity, Decimal::ZERO);
    assert_eq!(output.positions[0].cost, Some(money(0)));
    assert_eq!(output.positions[0].net_realized, Some(money(1100)));
    assert_eq!(output.positions[0].market_value, Some(money(0)));
}

#[test]
fn initial_unknown_basis_does_not_invent_redemption_profit() {
    let request = input(vec![
        trade(TradeKind::OpeningUnknown, Decimal::from(10), 0, 1),
        trade(TradeKind::Amortization, Decimal::new(25, 2), 2500, 2),
        trade(TradeKind::Redemption, Decimal::from(10), 750, 3),
    ]);
    let accounting = portfolio_trade_accounting(&request).unwrap();
    assert_eq!(accounting[&1].cash, money(2500));
    assert!(accounting[&1].realized_unknown);
    assert!(accounting[&2].realized_unknown);
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].quantity, Decimal::ZERO);
    assert_eq!(output.positions[0].net_realized, None);
    assert_eq!(output.unknown_realized_currencies, vec![Currency::Rub]);
}

#[test]
fn invalid_principal_operations_are_rejected() {
    let partial = trade(TradeKind::Amortization, Decimal::new(25, 2), 250, 2);
    assert!(calculate_portfolio(&input(vec![partial.clone()])).is_err());
    let opening = trade(TradeKind::Opening, Decimal::ONE, 920, 1);
    let mut invalid = partial.clone();
    invalid.quantity = Decimal::ONE;
    assert!(calculate_portfolio(&input(vec![opening.clone(), invalid])).is_err());
    let mut invalid = partial;
    invalid.instrument = "stock".into();
    assert!(invalid.cash_change().is_err());
    let excess = trade(TradeKind::Redemption, Decimal::from(2), 1000, 2);
    assert!(calculate_portfolio(&input(vec![opening, excess])).is_err());
}

#[test]
fn partial_retirement_reduces_units_but_amortization_does_not() {
    let request = input(vec![
        trade(TradeKind::Opening, Decimal::from(4), 3600, 1),
        trade(TradeKind::Redemption, Decimal::ONE, 1000, 2),
        trade(TradeKind::Amortization, Decimal::new(5, 1), 1500, 3),
    ]);
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].quantity, Decimal::from(3));
    assert_eq!(output.positions[0].cost, Some(money(1350)));
    assert_eq!(output.positions[0].net_realized, Some(money(250)));
}
