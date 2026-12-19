use chrono::NaiveDate;
use fire_core::{
    Currency, Mark, Money, PortfolioInput, Trade, TradeKind, calculate_portfolio,
    portfolio_trade_accounting,
};
use rust_decimal::Decimal;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn money(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn trade(kind: TradeKind, quantity: u32, price: i64, on: &str) -> Trade {
    Trade {
        date: date(on),
        account: "Брокер".into(),
        instrument: "bond:example".into(),
        kind,
        quantity: Decimal::from(quantity),
        price: money(price),
        fee: money(0),
    }
}

fn input(kind: TradeKind, cost: i64) -> PortfolioInput {
    PortfolioInput {
        as_of: date("2027-01-03"),
        trades: vec![trade(kind, 10, cost, "2027-01-01")],
        marks: vec![Mark {
            instrument: "bond:example".into(),
            date: date("2027-01-03"),
            price: money(1000),
        }],
    }
}

#[test]
fn existing_holding_creates_no_cash_and_no_profit() {
    let request = input(TradeKind::Opening, 9200);
    let output = calculate_portfolio(&request).unwrap();
    let position = &output.positions[0];
    assert_eq!(position.quantity, Decimal::from(10));
    assert_eq!(position.cost, Some(money(9200)));
    assert_eq!(position.market_value, Some(money(10000)));
    assert_eq!(position.unrealized, Some(money(800)));
    assert_eq!(position.net_realized, Some(money(0)));
    let accounting = portfolio_trade_accounting(&request).unwrap();
    assert_eq!(accounting[&0].cash, money(0));
    assert_eq!(accounting[&0].realized, Decimal::ZERO);
    assert_eq!(accounting[&0].cost_change, Decimal::from(9200));
}

#[test]
fn unknown_cost_is_not_zero_cost_or_fictitious_profit() {
    let mut request = input(TradeKind::OpeningUnknown, 0);
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].cost, None);
    assert_eq!(output.positions[0].unrealized, None);
    assert_eq!(output.positions[0].market_value, Some(money(10000)));
    request
        .trades
        .push(trade(TradeKind::Buy, 2, 900, "2027-01-02"));
    request
        .trades
        .push(trade(TradeKind::Sell, 5, 1100, "2027-01-03"));
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].quantity, Decimal::from(7));
    assert_eq!(output.positions[0].cost, None);
    assert_eq!(output.positions[0].net_realized, None);
    assert_eq!(output.positions[0].unrealized, None);
    assert!(output.realized_by_currency.is_empty());
    assert_eq!(output.unknown_realized_currencies, vec![Currency::Rub]);
    let accounting = portfolio_trade_accounting(&request).unwrap();
    assert_eq!(accounting[&2].cash, money(5500));
    assert!(accounting[&2].realized_unknown);
    assert_eq!(accounting[&2].realized, Decimal::ZERO);
    request
        .trades
        .push(trade(TradeKind::Sell, 7, 1000, "2027-01-03"));
    request
        .trades
        .push(trade(TradeKind::Buy, 3, 900, "2027-01-03"));
    let reopened = calculate_portfolio(&request).unwrap();
    assert_eq!(reopened.positions[0].cost, Some(money(2700)));
    assert_eq!(reopened.positions[0].unrealized, Some(money(300)));
    assert_eq!(reopened.positions[0].net_realized, None);
}

#[test]
fn known_opening_basis_is_reduced_proportionally_on_sale() {
    let mut request = input(TradeKind::Opening, 9200);
    request
        .trades
        .push(trade(TradeKind::Sell, 4, 1000, "2027-01-02"));
    let output = calculate_portfolio(&request).unwrap();
    assert_eq!(output.positions[0].cost, Some(money(5520)));
    assert_eq!(output.positions[0].net_realized, Some(money(320)));
    assert_eq!(output.positions[0].quantity, Decimal::from(6));
}

#[test]
fn opening_cannot_be_repeated_or_mint_inventory_after_purchase() {
    let mut request = input(TradeKind::Opening, 9200);
    request
        .trades
        .push(trade(TradeKind::Opening, 1, 900, "2027-01-02"));
    assert!(calculate_portfolio(&request).is_err());
    request.trades[0].kind = TradeKind::Buy;
    assert!(calculate_portfolio(&request).is_err());
    request.trades[0].kind = TradeKind::OpeningUnknown;
    assert!(request.trades[0].cash_change().is_err());
}
