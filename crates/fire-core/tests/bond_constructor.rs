use chrono::NaiveDate;
use fire_core::{
    BondCoupon, BondCouponInterval, BondDefinition, BondPayment, BondPaymentAmounts,
    BondPaymentOverride, BondPaymentSource, BondPurchaseInput, BondScheduleRequest,
    BondScheduleTerms, Currency, Money, build_bond_schedule, preview_bond_purchase,
};
use rust_decimal::Decimal;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn money(cents: i64) -> Money {
    Money::new(Decimal::new(cents, 2), Currency::Rub)
}

fn amounts(coupon: i64, redemption: i64) -> BondPaymentAmounts {
    BondPaymentAmounts {
        coupon_per_unit: Some(money(coupon)),
        redemption_per_unit: Some(money(redemption)),
    }
}

fn definition() -> BondDefinition {
    BondDefinition {
        name: "Пользовательская облигация".into(),
        external_code: None,
        nominal: money(100_000),
        nominal_on: date("2024-01-01"),
        maturity: date("2024-08-31"),
        lot_size: 10,
        accrual_start: None,
        terms: BondScheduleTerms::Regular {
            coupon: BondCoupon::FixedAmount {
                amount: money(5000),
            },
            interval: BondCouponInterval::Months { count: 1 },
            last_coupon: None,
        },
        overrides: Vec::new(),
    }
}

fn schedule(definition: BondDefinition, as_of: &str) -> fire_core::BondSchedule {
    build_bond_schedule(&BondScheduleRequest {
        definition,
        as_of: date(as_of),
    })
    .unwrap()
}

#[test]
fn monthly_anchor_does_not_drift_after_february() {
    let result = schedule(definition(), "2024-01-01");
    assert_eq!(
        result.payments.iter().map(|p| p.date).collect::<Vec<_>>(),
        [
            "2024-01-31",
            "2024-02-29",
            "2024-03-31",
            "2024-04-30",
            "2024-05-31",
            "2024-06-30",
            "2024-07-31",
            "2024-08-31"
        ]
        .map(date)
    );
    assert_eq!(result.previous_coupon, Some(date("2023-12-31")));
    assert_eq!(result.next_coupon, Some(date("2024-01-31")));
    assert_eq!(result.accrued_coupon_per_unit, Some(money(161)));
    assert_eq!(result.known_coupon_total_per_unit, money(40_000));
    assert_eq!(result.known_redemption_total_per_unit, money(100_000));
    assert_eq!(result.remaining_nominal, Some(money(0)));
    assert!(result.complete);
}

#[test]
fn exact_day_interval_and_independent_maturity_redemption() {
    let mut def = definition();
    def.nominal_on = date("2023-11-19");
    def.maturity = date("2027-09-10");
    def.terms = BondScheduleTerms::Regular {
        coupon: BondCoupon::FixedAmount { amount: money(922) },
        interval: BondCouponInterval::Days { count: 91 },
        last_coupon: None,
    };
    let r = schedule(def.clone(), "2023-11-19");
    assert_eq!(r.payments.len(), 16);
    assert_eq!(r.payments[0].date, date("2023-12-15"));
    assert_eq!(r.payments.last().unwrap().date, date("2027-09-10"));
    assert_eq!(r.known_coupon_total_per_unit, money(14_752));
    assert!(
        r.payments
            .windows(2)
            .all(|w| (w[1].date - w[0].date).num_days() == 91)
    );
    assert_eq!(r.known_redemption_total_per_unit, money(100_000));
    let BondScheduleTerms::Regular { last_coupon, .. } = &mut def.terms else {
        unreachable!()
    };
    *last_coupon = Some(date("2027-08-01"));
    let separate = schedule(def, "2023-11-19");
    let last = separate.payments.last().unwrap();
    assert_eq!(last.date, date("2027-09-10"));
    assert_eq!(last.amounts.coupon_per_unit, Some(money(0)));
    assert_eq!(last.amounts.redemption_per_unit, Some(money(100_000)));
    assert!(separate.complete);
}

#[test]
fn amortization_changes_future_rate_coupon_and_remaining_nominal() {
    let mut def = definition();
    def.terms = BondScheduleTerms::Regular {
        coupon: BondCoupon::AnnualRate {
            percent: Decimal::from(12),
            payments_per_year: 12,
        },
        interval: BondCouponInterval::Months { count: 1 },
        last_coupon: None,
    };
    def.overrides.push(BondPaymentOverride {
        date: date("2024-02-29"),
        payment: Some(amounts(1000, 40_000)),
    });
    let r = schedule(def.clone(), "2024-02-29");
    assert_eq!(r.current_nominal, Some(money(60_000)));
    assert_eq!(r.previous_coupon, Some(date("2024-02-29")));
    assert_eq!(r.next_coupon, Some(date("2024-03-31")));
    assert_eq!(r.accrued_coupon_per_unit, Some(money(0)));
    assert_eq!(r.payments.len(), 6);
    assert!(
        r.payments
            .iter()
            .all(|p| p.amounts.coupon_per_unit == Some(money(600)))
    );
    assert_eq!(r.known_redemption_total_per_unit, money(60_000));
    let all = schedule(def, "2024-01-01");
    assert_eq!(all.payments[1].source, BondPaymentSource::Override);
    assert_eq!(all.known_redemption_total_per_unit, money(100_000));
}

#[test]
fn user_can_move_or_replace_generated_events() {
    let mut def = definition();
    def.overrides = vec![
        BondPaymentOverride {
            date: date("2024-02-29"),
            payment: None,
        },
        BondPaymentOverride {
            date: date("2024-03-01"),
            payment: Some(amounts(5150, 0)),
        },
    ];
    let r = schedule(def, "2024-02-29");
    assert_eq!(r.next_coupon, Some(date("2024-03-01")));
    assert_eq!(r.payments[0].source, BondPaymentSource::Override);
    assert_eq!(r.payments[0].amounts.coupon_per_unit, Some(money(5150)));
    assert!(!r.payments.iter().any(|p| p.date == date("2024-02-29")));
    assert!(r.complete);
}

#[test]
fn manual_unknowns_and_incomplete_terms_are_not_zero() {
    let mut def = definition();
    def.terms = BondScheduleTerms::Manual { payments: vec![] };
    let incomplete = schedule(def.clone(), "2024-01-01");
    assert!(!incomplete.complete);
    assert_eq!(incomplete.accrued_coupon_per_unit, None);
    assert!(incomplete.payments.is_empty());
    def.terms = BondScheduleTerms::Manual {
        payments: vec![
            BondPayment {
                date: date("2024-02-29"),
                amounts: BondPaymentAmounts {
                    coupon_per_unit: None,
                    redemption_per_unit: Some(money(0)),
                },
            },
            BondPayment {
                date: date("2024-08-31"),
                amounts: amounts(5000, 100_000),
            },
        ],
    };
    let unknown = schedule(def.clone(), "2024-01-01");
    assert!(!unknown.complete);
    assert_eq!(unknown.next_coupon, Some(date("2024-02-29")));
    assert_eq!(unknown.accrued_coupon_per_unit, None);
    assert_eq!(unknown.payments[0].amounts.coupon_per_unit, None);
    assert_eq!(unknown.known_coupon_total_per_unit, money(5000));
    let purchase = BondPurchaseInput {
        definition: def,
        settlement: date("2024-01-01"),
        quantity: 1,
        clean_price_percent: Decimal::from(90),
        commission: money(0),
        accrued_coupon_per_unit: Some(money(0)),
    };
    assert!(preview_bond_purchase(purchase).is_err());
}

#[test]
fn unknown_redemption_does_not_invent_current_nominal_or_final_redemption() {
    let mut def = definition();
    def.overrides.push(BondPaymentOverride {
        date: date("2024-01-31"),
        payment: Some(BondPaymentAmounts {
            coupon_per_unit: Some(money(5000)),
            redemption_per_unit: None,
        }),
    });
    let r = schedule(def, "2024-02-01");
    assert_eq!(r.current_nominal, None);
    assert_eq!(r.remaining_nominal, None);
    assert_eq!(r.payments.last().unwrap().amounts.redemption_per_unit, None);
    assert!(!r.complete);
}

#[test]
fn purchase_uses_existing_bond_calculation_and_manual_nkd() {
    let mut def = definition();
    def.nominal_on = date("2023-11-19");
    def.maturity = date("2027-09-10");
    def.terms = BondScheduleTerms::Regular {
        coupon: BondCoupon::FixedAmount { amount: money(922) },
        interval: BondCouponInterval::Days { count: 91 },
        last_coupon: None,
    };
    let result = preview_bond_purchase(BondPurchaseInput {
        definition: def,
        settlement: date("2023-11-19"),
        quantity: 35, // Off-exchange purchase is not restricted to the trading lot.
        clean_price_percent: Decimal::new(948, 1),
        commission: money(1327),
        accrued_coupon_per_unit: Some(money(669)),
    })
    .unwrap();
    assert_eq!(result.valuation.clean_price, money(3_318_000));
    assert_eq!(result.valuation.accrued_coupon, money(23_415));
    assert_eq!(result.valuation.purchase_cost, money(3_342_742));
    assert_eq!(result.valuation.coupon_total, money(516_320));
    assert_eq!(result.valuation.redemption_total, money(3_500_000));
    assert_eq!(result.valuation.gross_profit, money(673_578));
    assert!(result.valuation.annual_yield_percent.is_some());
}

#[test]
fn rejects_contradictions_not_unknown_identity() {
    let mut def = definition();
    assert!(schedule(def.clone(), "2024-01-01").complete);
    let check = |d: BondDefinition| {
        assert!(
            build_bond_schedule(&BondScheduleRequest {
                definition: d,
                as_of: date("2024-01-01"),
            })
            .is_err()
        );
    };
    def.overrides.push(BondPaymentOverride {
        date: date("2024-01-31"),
        payment: Some(amounts(5000, 100_001)),
    });
    check(def.clone());
    def.overrides.clear();
    def.overrides = vec![
        BondPaymentOverride {
            date: date("2024-02-29"),
            payment: None,
        },
        BondPaymentOverride {
            date: date("2024-02-29"),
            payment: None,
        },
    ];
    check(def.clone());
    def.overrides.clear();
    def.maturity = date("2035-01-01");
    def.terms = BondScheduleTerms::Regular {
        coupon: BondCoupon::FixedAmount { amount: money(100) },
        interval: BondCouponInterval::Days { count: 1 },
        last_coupon: None,
    };
    check(def);
}
