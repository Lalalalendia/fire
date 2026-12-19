use chrono::NaiveDate;
use fire_core::{Currency, Money, PortfolioInput, Trade, TradeKind, calculate_portfolio};
use rust_decimal::Decimal;

#[test]
fn exact_total_buy_does_not_round_unit_price_or_duplicate_commission() {
    let date = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
    let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
    let trade = Trade {
        date,
        account: "Broker".into(),
        instrument: "bond:fixture".into(),
        kind: TradeKind::BuyTotal,
        quantity: Decimal::from(3),
        price: money(100_001),
        fee: money(27),
    };
    assert_eq!(trade.cash_change().unwrap(), money(-100_028));
    let value = calculate_portfolio(&PortfolioInput {
        as_of: date,
        trades: vec![trade],
        marks: vec![],
    })
    .unwrap();
    assert_eq!(value.positions[0].cost, Some(money(100_028)));
    assert_eq!(value.positions[0].quantity, Decimal::from(3));
}
