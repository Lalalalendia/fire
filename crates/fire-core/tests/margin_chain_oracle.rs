use chrono::{Duration, NaiveDate};
use fire_core::{
    CardMinimum, CashEvent, Charge, Collateral, CreditChainInput, Currency, DebtAt, Flow,
    Installment, MarginInput, MarginTariff, Money, Tier, calculate_credit_chain, calculate_margin,
};
use rust_decimal::Decimal;

const CURRENCY: Currency = Currency::Rub;

fn money(cents: i64) -> Money {
    Money::new(Decimal::new(cents, 2), CURRENCY)
}

fn round_ratio(numerator: i128, denominator: i128) -> i64 {
    let magnitude = numerator.abs();
    let whole = magnitude / denominator;
    let round_up = i128::from(2 * (magnitude % denominator) >= denominator);
    i64::try_from((whole + round_up) * numerator.signum()).unwrap()
}

fn date(offset: i64) -> NaiveDate {
    NaiveDate::from_ymd_opt(2024, 2, 27).unwrap() + Duration::days(offset)
}

#[test]
fn daily_margin_matches_integer_cents_across_leap_day_and_tariff_versions() {
    for basis in [360, 365, 366] {
        for annual_units in [0, 1, 1_825_000_000, 20_000_000_000] {
            for free in [0, 1, 5_000_000] {
                for excess in [false, true] {
                    for weekends in [false, true] {
                        for balance in [0, free, free + 1, 10_000_000, 10_000_000_012_345] {
                            let amount = |debt| {
                                if debt <= free {
                                    return 0;
                                }
                                if debt >= 10_000_000 {
                                    return 207;
                                }
                                let base = if excess { debt - free } else { debt };
                                round_ratio(
                                    i128::from(base) * i128::from(annual_units),
                                    i128::from(basis) * 10_000_000_000,
                                )
                            };
                            let tariff = MarginTariff {
                                effective_from: date(-1),
                                free_limit: money(free),
                                charge_on_excess: excess,
                                day_basis: basis,
                                charge_weekends: weekends,
                                tiers: vec![
                                    Tier {
                                        from_debt: money(0),
                                        charge: Charge::AnnualPercent(Decimal::new(
                                            annual_units,
                                            8,
                                        )),
                                    },
                                    Tier {
                                        from_debt: money(10_000_000),
                                        charge: Charge::FixedPerDay(money(207)),
                                    },
                                ],
                            };
                            let second_balance = free + 365;
                            let result = calculate_margin(&MarginInput {
                                start: date(0),
                                end: date(6),
                                currency: CURRENCY,
                                balances: vec![
                                    DebtAt {
                                        date: date(2),
                                        debt: money(second_balance),
                                    },
                                    DebtAt {
                                        date: date(-2),
                                        debt: money(balance),
                                    },
                                ],
                                tariffs: vec![
                                    MarginTariff {
                                        effective_from: date(5),
                                        tiers: vec![Tier {
                                            from_debt: money(0),
                                            charge: Charge::FixedPerDay(money(98)),
                                        }],
                                        ..tariff.clone()
                                    },
                                    tariff,
                                ],
                                collateral: vec![],
                            })
                            .unwrap();
                            let expected = [
                                amount(balance),
                                amount(balance),
                                amount(second_balance),
                                amount(second_balance),
                                if weekends { amount(second_balance) } else { 0 },
                                if weekends { 98 } else { 0 },
                                98,
                            ];
                            assert_eq!(result.total, money(expected.iter().sum()));
                            assert_eq!(result.daily.len(), expected.len());
                            for (day, (row, cents)) in result.daily.iter().zip(expected).enumerate()
                            {
                                let index = i64::try_from(day).unwrap();
                                assert_eq!(row.date, date(index));
                                assert_eq!(row.tariff_from, date(if index < 5 { -1 } else { 5 }));
                                assert_eq!(
                                    row.debt,
                                    money(if index < 2 { balance } else { second_balance })
                                );
                                assert_eq!(row.charged, money(cents));
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn margin_daily_half_cent_and_collateral_round_exactly() {
    let mut input = MarginInput {
        start: date(0),
        end: date(2),
        currency: CURRENCY,
        balances: vec![
            DebtAt {
                date: date(0),
                debt: money(99),
            },
            DebtAt {
                date: date(1),
                debt: money(100),
            },
            DebtAt {
                date: date(2),
                debt: money(101),
            },
        ],
        tariffs: vec![MarginTariff {
            effective_from: date(0),
            free_limit: money(0),
            charge_on_excess: false,
            day_basis: 365,
            charge_weekends: true,
            tiers: vec![Tier {
                from_debt: money(0),
                charge: Charge::AnnualPercent(Decimal::new(1825, 1)),
            }],
        }],
        collateral: vec![Collateral {
            mark: money(201),
            haircut_percent: Decimal::from(50),
            stress_drop_percent: Decimal::from(50),
        }],
    };
    let result = calculate_margin(&input).unwrap();
    assert_eq!(
        result
            .daily
            .into_iter()
            .map(|row| row.charged)
            .collect::<Vec<_>>(),
        [money(0), money(1), money(1)]
    );
    assert_eq!(result.total, money(2));
    assert_eq!(result.coverage, Some(money(-1)));
    assert_eq!(result.stressed_coverage, Some(money(-51)));

    input.end = date(3);
    input.balances.push(DebtAt {
        date: date(3),
        debt: money(0),
    });
    let settled = calculate_margin(&input).unwrap();
    assert_eq!(settled.coverage, Some(money(101)));
    assert_eq!(settled.minimum_coverage, Some(money(-1)));
    assert_eq!(settled.minimum_stressed_coverage, Some(money(-51)));
    assert_eq!(settled.minimum_coverage_on, Some(date(2)));

    input.collateral.clear();
    let unknown = calculate_margin(&input).unwrap();
    assert_eq!(unknown.coverage, None);
    assert_eq!(unknown.minimum_coverage, None);
    assert_eq!(unknown.minimum_coverage_on, None);
}

#[test]
fn credit_chain_preserves_exact_cash_and_debt_with_grouped_statements() {
    for card_a in [1, 500, 2501, 10_000_001] {
        for card_b in [1, 500, 7501] {
            for rate in [0, 1, 25, 500] {
                for minimum in [0, card_a, card_a + card_b] {
                    let direct = 157;
                    let purchase = direct + card_a + card_b;
                    let opening = direct;
                    let deposit = purchase + 1;
                    let fee_a = round_ratio(i128::from(card_a) * i128::from(rate), 10_000);
                    let fee_b = round_ratio(i128::from(card_b) * i128::from(rate), 10_000);
                    let card_total = card_a + card_b;
                    let final_payment = card_total - minimum;
                    let chain = calculate_credit_chain(&CreditChainInput {
                        purchase_on: date(0),
                        principal: money(purchase),
                        opening: money(opening),
                        reserve: money(0),
                        limit: Some(money(card_total - 1)),
                        card_grace_confirmed: false,
                        financing_fee_percent: Decimal::new(rate, 2),
                        installments: vec![
                            Installment {
                                date: date(0),
                                amount: money(direct),
                                card_due: None,
                            },
                            Installment {
                                date: date(1),
                                amount: money(card_a),
                                card_due: Some(date(4)),
                            },
                            Installment {
                                date: date(2),
                                amount: money(card_b),
                                card_due: Some(date(4)),
                            },
                        ],
                        minimums: vec![CardMinimum {
                            statement_due: date(4),
                            date: date(3),
                            amount: money(minimum),
                        }],
                        cash_events: vec![CashEvent {
                            date: date(4),
                            amount: money(deposit),
                            direction: Flow::In,
                            label: "Пополнение".into(),
                        }],
                    })
                    .unwrap();
                    assert_eq!(chain.fees, money(fee_a + fee_b));
                    assert_eq!(chain.bills.len(), 1);
                    assert_eq!(chain.bills[0].final_payment, money(final_payment));
                    assert_eq!(chain.largest_card_balance, money(card_total));
                    assert_eq!(chain.first_limit_breach, Some(date(2)));
                    assert_eq!(chain.debt.last().unwrap().combined_debt, money(0));
                    assert_eq!(
                        chain.forecast.closing[&CURRENCY],
                        money(opening + deposit - purchase - fee_a - fee_b)
                    );
                    let due = chain
                        .forecast
                        .days
                        .iter()
                        .find(|day| day.date == date(4))
                        .unwrap();
                    assert_eq!(due.lowest, money(-card_total - fee_a - fee_b));
                    let first = if fee_a > 0 {
                        1
                    } else if fee_b > 0 {
                        2
                    } else if minimum > 0 {
                        3
                    } else {
                        4
                    };
                    assert_eq!(chain.forecast.first_shortfall[&CURRENCY], date(first));
                    assert!(!chain.card_terms_confirmed);
                }
            }
        }
    }
}
