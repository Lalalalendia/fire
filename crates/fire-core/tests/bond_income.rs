use chrono::NaiveDate;
use fire_core::{
    BondCoupon, BondCouponInterval, BondDefinition, BondIncomeDefinition, BondIncomeHolding,
    BondIncomeInput, BondIncomeStatus, BondPayment, BondPaymentAmounts, BondScheduleTerms,
    Currency, Money, project_bond_income,
};
use rust_decimal::Decimal;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn money(cents: i64) -> Money {
    Money::new(Decimal::new(cents, 2), Currency::Rub)
}

fn definition() -> BondDefinition {
    BondDefinition {
        name: "Частная бумага".into(),
        external_code: None,
        nominal: money(100_000),
        nominal_on: date("2027-01-01"),
        maturity: date("2028-12-31"),
        lot_size: 10,
        accrual_start: None,
        terms: BondScheduleTerms::Regular {
            coupon: BondCoupon::FixedAmount {
                amount: money(5000),
            },
            interval: BondCouponInterval::Months { count: 6 },
            last_coupon: None,
        },
        overrides: vec![],
    }
}

fn holding(name: &str, quantity: u32) -> BondIncomeHolding {
    BondIncomeHolding {
        instrument: name.into(),
        currency: Currency::Rub,
        quantity: Decimal::from(quantity),
    }
}

fn input() -> BondIncomeInput {
    BondIncomeInput {
        as_of: date("2027-01-01"),
        through: date("2028-12-31"),
        holdings: vec![holding("A", 40), holding("A", 60), holding("B", 3)],
        definitions: vec![
            BondIncomeDefinition {
                instrument: "A".into(),
                definition: definition(),
            },
            BondIncomeDefinition {
                instrument: "B".into(),
                definition: definition(),
            },
        ],
    }
}

#[test]
fn aggregate_quantities_and_dates_without_expanding_individual_bonds() {
    let output = project_bond_income(&input()).unwrap();
    assert!(output.complete);
    assert_eq!(output.positions.len(), 2);
    assert_eq!(output.positions[0].quantity, Decimal::from(100));
    assert_eq!(output.days.len(), 4);
    for row in &output.days {
        assert_eq!(row.known_coupon, money(515_000));
        assert_eq!(row.unknown_coupon_positions, 0);
    }
    assert_eq!(output.days[0].date, date("2027-06-30"));
    assert_eq!(output.days[3].known_redemption, money(10_300_000));
    assert_eq!(
        output.known_coupon_by_currency[&Currency::Rub],
        money(2_060_000)
    );
    assert_eq!(
        output.known_redemption_by_currency[&Currency::Rub],
        money(10_300_000)
    );
}

#[test]
fn horizon_excludes_later_redemption() {
    let mut request = input();
    request.through = date("2027-12-31");
    let result = project_bond_income(&request).unwrap();
    assert!(result.complete);
    assert_eq!(result.days.len(), 2);
    assert_eq!(
        result.known_coupon_by_currency[&Currency::Rub],
        money(1_030_000)
    );
    assert_eq!(
        result.known_redemption_by_currency[&Currency::Rub],
        money(0)
    );
}

#[test]
fn missing_and_unknown_definitions_do_not_hide_known_income() {
    let mut request = input();
    request.definitions[1].definition.terms = BondScheduleTerms::Manual {
        payments: vec![
            BondPayment {
                date: date("2027-06-30"),
                amounts: BondPaymentAmounts {
                    coupon_per_unit: None,
                    redemption_per_unit: Some(money(0)),
                },
            },
            BondPayment {
                date: date("2028-12-31"),
                amounts: BondPaymentAmounts {
                    coupon_per_unit: Some(money(2000)),
                    redemption_per_unit: Some(money(100_000)),
                },
            },
        ],
    };
    request.holdings.push(holding("missing", 10));
    let r = project_bond_income(&request).unwrap();
    assert!(!r.complete);
    assert_eq!(r.positions[0].status, BondIncomeStatus::Complete);
    assert_eq!(r.positions[1].status, BondIncomeStatus::IncompleteSchedule);
    assert_eq!(r.positions[2].status, BondIncomeStatus::MissingDefinition);
    assert_eq!(r.days[0].known_coupon, money(500_000));
    assert_eq!(r.days[0].unknown_coupon_positions, 1);
    assert_eq!(r.known_coupon_by_currency[&Currency::Rub], money(2_006_000));
}

#[test]
fn matured_mismatched_and_fractional_positions_are_flagged() {
    let mut request = input();
    request.as_of = date("2028-12-31");
    request.through = date("2029-01-01");
    request.holdings.push(BondIncomeHolding {
        instrument: "A".into(),
        currency: Currency::Usd,
        quantity: Decimal::ONE,
    });
    request.holdings[2].quantity = Decimal::new(15, 1);
    let r = project_bond_income(&request).unwrap();
    assert!(!r.complete);
    assert!(r.days.is_empty());
    assert_eq!(r.positions[0].status, BondIncomeStatus::MaturedPosition);
    assert_eq!(r.positions[1].status, BondIncomeStatus::CurrencyMismatch);
    assert_eq!(r.positions[2].status, BondIncomeStatus::InvalidQuantity);
}

#[test]
fn repeated_projection_does_not_mutate_holdings_and_scales_to_large_positions() {
    let mut request = input();
    request.holdings = vec![holding("A", 1_000_000)];
    let first = serde_json::to_value(project_bond_income(&request).unwrap()).unwrap();
    let second = serde_json::to_value(project_bond_income(&request).unwrap()).unwrap();
    assert_eq!(first, second);
    assert_eq!(request.holdings[0].quantity, Decimal::from(1_000_000));
    assert_eq!(first["days"].as_array().unwrap().len(), 4);
    assert_eq!(
        project_bond_income(&request)
            .unwrap()
            .known_coupon_by_currency[&Currency::Rub],
        money(20_000_000_000)
    );
}

#[test]
fn duplicate_definition_and_negative_quantity_are_rejected() {
    let mut request = input();
    request.definitions.push(request.definitions[0].clone());
    assert!(project_bond_income(&request).is_err());
    request.definitions.pop();
    request.holdings[0].quantity = -Decimal::ONE;
    assert!(project_bond_income(&request).is_err());
}
