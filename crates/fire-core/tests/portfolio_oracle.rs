use chrono::NaiveDate;
use fire_core::{Currency, Mark, Money, PortfolioInput, Trade, TradeKind, calculate_portfolio};
use rust_decimal::Decimal;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn cash(cents: i128, currency: Currency) -> Money {
    Money::new(Decimal::from_i128_with_scale(cents, 2), currency)
}

fn quantity(units: i128) -> Decimal {
    Decimal::from_i128_with_scale(units, 6)
}

fn trade(kind: TradeKind, units: i128, price: i128, fee: i128, currency: Currency) -> Trade {
    Trade {
        date: date("2024-02-29"),
        account: "Broker A".into(),
        instrument: "TEST".into(),
        kind,
        quantity: quantity(units),
        price: cash(price, currency),
        fee: cash(fee, currency),
    }
}

// Independently round a positive rational by quotient and remainder.
fn nearest(numerator: i128, denominator: i128) -> i128 {
    let whole = numerator / denominator;
    let remainder = numerator % denominator;
    whole + i128::from(remainder * 2 >= denominator)
}

fn market_value(units: i128, price: i128) -> i128 {
    nearest(units * price, 1_000_000)
}

#[test]
fn portfolio_matches_integer_oracle_through_partial_and_final_sales() {
    for currency in [Currency::Rub, Currency::Usd] {
        for (total, sold) in [
            (14_000_000, 1_000_000),
            (6_000_000, 1_000_000),
            (1_234_567, 345_678),
            (3, 1),
            (10_000_001, 5_000_000),
        ] {
            for price in [1, 100, 5_000_000, 99_999_999] {
                for fee in [0, 7, 23] {
                    let first = total / 2;
                    let remaining = total - sold;
                    let buy_a = market_value(first, price) + fee;
                    let buy_b = market_value(total - first, price + 1) + fee;
                    let basis = buy_a + buy_b;
                    let sold_basis = nearest(basis * sold, total);
                    let proceeds = market_value(sold, price + 2) - fee;
                    let income = 111 - fee;
                    let expense = -25 - fee;
                    let realized = proceeds - sold_basis + income + expense;
                    let remaining_basis = basis - sold_basis;
                    let valuation = market_value(remaining, price + 3);
                    let mut input = PortfolioInput {
                        as_of: date("2024-03-01"),
                        trades: vec![
                            trade(TradeKind::Buy, first, price, fee, currency),
                            trade(TradeKind::Buy, total - first, price + 1, fee, currency),
                            trade(TradeKind::Sell, sold, price + 2, fee, currency),
                            trade(TradeKind::Income, 0, 111, fee, currency),
                            trade(TradeKind::Expense, 0, 25, fee, currency),
                        ],
                        marks: vec![
                            Mark {
                                instrument: "TEST".into(),
                                date: date("2024-03-01"),
                                price: cash(price + 3, currency),
                            },
                            Mark {
                                instrument: "TEST".into(),
                                date: date("2024-03-02"),
                                price: cash(price + 999, currency),
                            },
                        ],
                    };
                    let expected_cash = [-buy_a, -buy_b, proceeds, income, expense];
                    for (operation, expected) in input.trades.iter().zip(expected_cash) {
                        assert_eq!(operation.cash_change().unwrap(), cash(expected, currency));
                    }
                    let value = calculate_portfolio(&input).unwrap();
                    let position = &value.positions[0];
                    assert_eq!(value.positions.len(), 1);
                    assert_eq!(value.missing_marks, 0);
                    assert_eq!(position.quantity, quantity(remaining));
                    assert_eq!(position.cost, Some(cash(remaining_basis, currency)));
                    assert_eq!(position.net_realized, Some(cash(realized, currency)));
                    assert_eq!(position.mark_date, Some(date("2024-03-01")));
                    assert_eq!(position.market_value, Some(cash(valuation, currency)));
                    assert_eq!(
                        position.unrealized,
                        Some(cash(valuation - remaining_basis, currency))
                    );
                    assert_eq!(
                        value.realized_by_currency[&currency],
                        cash(realized, currency)
                    );
                    assert_eq!(
                        value.valued_market_by_currency[&currency],
                        cash(valuation, currency)
                    );

                    // Closing a position must remove every remaining cent of basis.
                    let last = market_value(remaining, price + 4) - fee;
                    input
                        .trades
                        .push(trade(TradeKind::Sell, remaining, price + 4, fee, currency));
                    input.marks.clear();
                    let closed = calculate_portfolio(&input).unwrap();
                    let position = &closed.positions[0];
                    let total_realized = proceeds + last + income + expense - basis;
                    assert_eq!(position.quantity, Decimal::ZERO);
                    assert_eq!(position.cost, Some(cash(0, currency)));
                    assert_eq!(position.market_value, Some(cash(0, currency)));
                    assert_eq!(position.unrealized, Some(cash(0, currency)));
                    assert_eq!(position.net_realized, Some(cash(total_realized, currency)));
                    assert_eq!(closed.missing_marks, 0);
                }
            }
        }
    }
}

#[test]
fn repeating_quantity_ratio_rounds_exact_half_cent_up() {
    let currency = Currency::Rub;
    let input = PortfolioInput {
        as_of: date("2024-02-29"),
        trades: vec![
            trade(TradeKind::Buy, 14_000_000, 5_000_000, 7, currency),
            trade(TradeKind::Sell, 1_000_000, 5_000_000, 0, currency),
        ],
        marks: vec![],
    };
    // Basis 700000.07 / 14 = 50000.005, not 50000.004999...
    let value = calculate_portfolio(&input).unwrap();
    let position = &value.positions[0];
    assert_eq!(position.cost, Some(cash(65_000_006, currency)));
    assert_eq!(position.net_realized, Some(cash(-1, currency)));
    assert_eq!(position.quantity, quantity(13_000_000));
    assert_eq!(value.missing_marks, 1);
}

#[test]
fn independent_accounts_and_currencies_do_not_share_basis() {
    let mut other = trade(TradeKind::Buy, 1_000_000, 200, 1, Currency::Rub);
    other.account = "Broker B".into();
    let input = PortfolioInput {
        as_of: date("2024-02-29"),
        trades: vec![
            trade(TradeKind::Buy, 2_000_000, 100, 3, Currency::Rub),
            other,
            trade(TradeKind::Buy, 1_000_000, 999, 5, Currency::Usd),
            trade(TradeKind::Sell, 1_000_000, 110, 0, Currency::Rub),
        ],
        marks: vec![],
    };
    let value = calculate_portfolio(&input).unwrap();
    assert_eq!(value.positions.len(), 3);
    assert_eq!(value.missing_marks, 3);
    let primary_rub = value
        .positions
        .iter()
        .find(|p| p.account == "Broker A" && p.currency == Currency::Rub)
        .unwrap();
    assert_eq!(primary_rub.cost, Some(cash(101, Currency::Rub)));
    assert_eq!(primary_rub.net_realized, Some(cash(8, Currency::Rub)));
    assert_eq!(
        value.realized_by_currency[&Currency::Rub],
        cash(8, Currency::Rub)
    );
    assert_eq!(
        value.realized_by_currency[&Currency::Usd],
        cash(0, Currency::Usd)
    );

    let mut invalid = input;
    invalid
        .trades
        .push(trade(TradeKind::Sell, 2_000_000, 100, 0, Currency::Rub));
    assert!(calculate_portfolio(&invalid).is_err());
}

#[test]
fn generated_trade_movements_obey_money_limit() {
    let currency = Currency::Rub;
    let exact = trade(TradeKind::Buy, 1_000_000, 100_000_000_000_000, 0, currency);
    assert_eq!(
        exact.cash_change().unwrap(),
        cash(-100_000_000_000_000, currency)
    );
    let oversized = trade(TradeKind::Buy, 2_000_000, 100_000_000_000_000, 0, currency);
    assert!(oversized.cash_change().is_err());
    let oversized = trade(TradeKind::Sell, 2_000_000, 100_000_000_000_000, 0, currency);
    assert!(oversized.cash_change().is_err());
}
