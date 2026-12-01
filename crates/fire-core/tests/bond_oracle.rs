use chrono::{Duration, NaiveDate};
use fire_core::{BondFlow, BondInput, Currency, Flow, Money, calculate_bond};
use rust_decimal::Decimal;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn cash(cents: i128, currency: Currency) -> Money {
    Money::new(Decimal::from_i128_with_scale(cents, 2), currency)
}

fn payment(date: NaiveDate, coupon: i128, principal: i128, currency: Currency) -> BondFlow {
    BondFlow {
        date,
        coupon_per_unit: cash(coupon, currency),
        redemption_per_unit: cash(principal, currency),
    }
}

#[test]
fn aggregate_bond_cash_matches_integer_cent_oracle() {
    let settlement = date("2023-12-31");
    let divisor = 100 * 100_000_000;
    for currency in [Currency::Rub, Currency::Usd] {
        for nominal in [1, 1_830, 100_000, 100_000_000] {
            for quantity in [1, 2, 7, 100] {
                for price_units in [0, 1, 9_812_345_678, 10_000_000_000, 1_000_000_000_000] {
                    for (fee, accrued, coupon) in [(1, 0, 0), (17, 15, 75), (20, 1, 9_999)] {
                        let quantity_cents = i128::from(quantity);
                        let input = BondInput {
                            settlement,
                            nominal: cash(nominal, currency),
                            quantity,
                            clean_price_percent: Decimal::from_i128_with_scale(price_units, 8),
                            commission: cash(fee, currency),
                            accrued_coupon_per_unit: cash(accrued, currency),
                            flows: vec![
                                payment(
                                    date("2025-01-01"),
                                    coupon,
                                    nominal - nominal / 2,
                                    currency,
                                ),
                                payment(date("2024-02-29"), coupon, nominal / 2, currency),
                            ],
                            projected_coupon: true,
                        };
                        // Clean consideration is rounded once on the entire order.
                        let numerator = nominal * quantity_cents * price_units;
                        let clean = (numerator + divisor / 2) / divisor;
                        let cost = clean + accrued * quantity_cents + fee;
                        let coupons = coupon * quantity_cents * 2;
                        let redemption = nominal * quantity_cents;
                        let result = calculate_bond(&input).unwrap();
                        assert_eq!(result.clean_price, cash(clean, currency));
                        assert_eq!(
                            result.accrued_coupon,
                            cash(accrued * quantity_cents, currency)
                        );
                        assert_eq!(result.purchase_cost, cash(cost, currency));
                        assert_eq!(result.coupon_total, cash(coupons, currency));
                        assert_eq!(result.redemption_total, cash(redemption, currency));
                        assert_eq!(result.remaining_nominal, cash(0, currency));
                        assert_eq!(
                            result.gross_profit,
                            cash(coupons + redemption - cost, currency)
                        );
                        assert!(result.projected_coupon);
                        assert_eq!(result.cash_events[0].direction, Flow::Out);
                        assert_eq!(result.cash_events[0].amount, cash(cost, currency));
                        assert!(
                            result
                                .cash_events
                                .windows(2)
                                .all(|w| w[0].date <= w[1].date)
                        );
                        let incoming: Decimal = result
                            .cash_events
                            .iter()
                            .skip(1)
                            .map(|e| {
                                assert_eq!(e.direction, Flow::In);
                                assert_eq!(e.amount.currency, currency);
                                e.amount.amount
                            })
                            .sum();
                        assert_eq!(incoming, cash(coupons + redemption, currency).amount);
                    }
                }
            }
        }
    }
}

fn zero_coupon() -> BondInput {
    let currency = Currency::Rub;
    let settlement = date("2024-01-01");
    BondInput {
        settlement,
        nominal: cash(100_000, currency),
        quantity: 1,
        clean_price_percent: Decimal::ONE_HUNDRED,
        commission: cash(0, currency),
        accrued_coupon_per_unit: cash(0, currency),
        flows: vec![payment(date("2025-01-01"), 0, 100_000, currency)],
        projected_coupon: false,
    }
}

#[test]
fn one_payment_yield_matches_closed_form_and_reports_outside_range() {
    for days in [1, 30, 365, 366, 730] {
        for price in [90_000, 100_000, 110_000] {
            let mut input = zero_coupon();
            input.clean_price_percent = Decimal::from_i128_with_scale(price, 3);
            input.flows[0].date = input.settlement + Duration::days(days);
            let result = calculate_bond(&input).unwrap();
            let expected = ((100_000.0 / price as f64).powf(365.0 / days as f64) - 1.0) * 100.0;
            if !(-99.99..=10_000.0).contains(&expected) {
                assert_eq!(result.annual_yield_percent, None);
            } else {
                let actual: f64 = result
                    .annual_yield_percent
                    .unwrap()
                    .to_string()
                    .parse()
                    .unwrap();
                assert!((actual - expected).abs() <= 0.000_001);
            }
        }
    }
}

#[test]
fn irregular_cash_flows_match_microsoft_xirr_reference() {
    // https://support.microsoft.com/en-us/excel/functions/xirr-function
    // Same total payments and dates as the published XIRR example.
    // Allocate 10,000 of the future payments to principal, the rest to coupons.
    let currency = Currency::Rub;
    let mut input = zero_coupon();
    input.settlement = date("2008-01-01");
    input.nominal = cash(1_000_000, currency);
    input.flows = vec![
        payment(date("2008-03-01"), 0, 275_000, currency),
        payment(date("2008-10-30"), 0, 425_000, currency),
        payment(date("2009-02-15"), 25_000, 300_000, currency),
        payment(date("2009-04-01"), 275_000, 0, currency),
    ];
    let result = calculate_bond(&input).unwrap();
    let actual: f64 = result
        .annual_yield_percent
        .unwrap()
        .to_string()
        .parse()
        .unwrap();
    assert!((actual - 37.336_253_5).abs() <= 0.000_001);
}

#[test]
fn incomplete_redemption_keeps_cash_flows_without_claiming_yield() {
    let mut input = zero_coupon();
    input.flows[0].redemption_per_unit = cash(40_000, Currency::Rub);
    input.flows[0].coupon_per_unit = cash(5_000, Currency::Rub);
    let result = calculate_bond(&input).unwrap();
    assert_eq!(result.remaining_nominal, cash(60_000, Currency::Rub));
    assert_eq!(result.gross_profit, cash(-55_000, Currency::Rub));
    assert_eq!(result.annual_yield_percent, None);
    assert_eq!(result.cash_events.len(), 3);
    input.flows[0].redemption_per_unit = cash(100_001, Currency::Rub);
    assert!(calculate_bond(&input).is_err());
}

#[test]
fn generated_cash_events_obey_the_money_limit() {
    let mut input = zero_coupon();
    input.nominal = cash(100_000_000_000_000, Currency::Rub);
    input.quantity = 2;
    assert!(calculate_bond(&input).is_err());
    let mut input = zero_coupon();
    input.quantity = 2;
    input.flows[0].coupon_per_unit = cash(100_000_000_000_000, Currency::Rub);
    assert!(calculate_bond(&input).is_err());
}
