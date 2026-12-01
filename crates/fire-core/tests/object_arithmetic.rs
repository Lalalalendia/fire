use std::str::FromStr;

use fire_core::{
    Currency, Money, UtilityInput, UtilityQuantity, allocate_balance, allocate_money,
    calculate_utility,
};
use rust_decimal::Decimal;

fn d(value: &str) -> Decimal {
    Decimal::from_str(value).unwrap()
}

fn money(amount: &str) -> Money {
    Money::new(d(amount), Currency::Rub)
}

#[test]
fn shared_property_and_deposit_are_not_duplicated() {
    assert_eq!(
        allocate_money(money("6000000"), &[5000, 5000]).unwrap(),
        vec![money("3000000"), money("3000000")]
    );
    assert_eq!(
        allocate_money(money("1000000"), &[3000, 7000]).unwrap(),
        vec![money("300000"), money("700000")]
    );
}

#[test]
fn share_rounding_is_exact_and_stable_for_signed_amounts() {
    assert_eq!(
        allocate_money(money("0.01"), &[5000, 5000]).unwrap(),
        vec![money("0.01"), money("0")]
    );
    assert_eq!(
        allocate_money(money("-0.01"), &[5000, 5000]).unwrap(),
        vec![money("-0.01"), money("0")]
    );
    assert_eq!(
        allocate_money(money("0.02"), &[3333, 3333, 3334]).unwrap(),
        vec![money("0.01"), money("0"), money("0.01")]
    );
    for cents in -500..=500 {
        let amount = Decimal::new(cents, 2);
        for shares in [[3333, 3333, 3334], [1, 2999, 7000], [1000, 2000, 7000]] {
            let parts = allocate_money(Money::new(amount, Currency::Usd), &shares).unwrap();
            assert_eq!(
                parts.iter().map(|part| part.amount).sum::<Decimal>(),
                amount
            );
            assert!(parts.iter().all(|part| part.currency == Currency::Usd));
        }
    }
}

#[test]
fn invalid_shares_and_money_are_rejected() {
    for shares in [
        vec![],
        vec![9999],
        vec![10001],
        vec![0, 10000],
        vec![5000, 6000],
    ] {
        assert!(allocate_money(money("10"), &shares).is_err());
    }
    assert!(allocate_money(money("1.001"), &[10000]).is_err());
    assert!(allocate_money(money("1000000000001"), &[10000]).is_err());
}

#[test]
fn ledger_balance_above_the_single_movement_limit_keeps_every_cent() {
    let total = money("-2000000000000.01");
    let parts = allocate_balance(total, &[5000, 5000]).unwrap();
    assert_eq!(
        parts,
        vec![money("-1000000000000.01"), money("-1000000000000")]
    );
    assert!(allocate_balance(money("0.001"), &[10000]).is_err());
}

fn meter(previous: &str, current: &str, rate: &str) -> UtilityInput {
    UtilityInput {
        currency: Currency::Rub,
        quantity: UtilityQuantity::Meter {
            previous: d(previous),
            current: d(current),
        },
        unit_price: d(rate),
        fixed: None,
    }
}

#[test]
fn utility_uses_meter_delta_and_linear_tariff() {
    let mut input = meter("1250", "1470", "5.80");
    input.fixed = Some(money("100.23"));
    let result = calculate_utility(input).unwrap();
    assert_eq!(result.quantity, d("220"));
    assert_eq!(result.variable, money("1276"));
    assert_eq!(result.fixed, money("100.23"));
    assert_eq!(result.total, money("1376.23"));
}

#[test]
fn utility_fractional_readings_round_only_the_charge() {
    let input = UtilityInput {
        currency: Currency::Rub,
        quantity: UtilityQuantity::Direct {
            quantity: d("0.001"),
        },
        unit_price: d("5"),
        fixed: Some(money("0.01")),
    };
    let result = calculate_utility(input).unwrap();
    assert_eq!(result.quantity, d("0.001"));
    assert_eq!(result.variable, money("0.01"));
    assert_eq!(result.total, money("0.02"));
    assert_eq!(
        calculate_utility(meter("0", "0.001", "4.99999999"))
            .unwrap()
            .variable,
        money("0")
    );
}

#[test]
fn utility_rejects_bad_readings_and_excessive_amounts() {
    for input in [
        meter("10", "9", "2"),
        meter("-1", "2", "2"),
        meter("0", "1.0000001", "1"),
        meter("0", "1", "-0.1"),
        meter("0", "1000000000000", "1000000000"),
    ] {
        assert!(calculate_utility(input).is_err());
    }
    let mut input = meter("0", "1", "1");
    input.fixed = Some(Money::new(d("1"), Currency::Usd));
    assert!(calculate_utility(input).is_err());
}
