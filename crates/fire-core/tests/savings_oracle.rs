use chrono::{Datelike, Days, NaiveDate};
use fire_core::{
    Currency, Flow, InterestDayCount, Money, SavingsCredit, SavingsInput, SavingsMovement,
    SavingsPayment, SavingsRateChange, SavingsValue, calculate_savings,
    calculate_savings_from_ledger, calculate_savings_with_plans,
};
use rust_decimal::Decimal;

const DIVISOR: i128 = 365 * 366 * 100 * 100_000_000;

fn date(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

fn money(cents: i128) -> Money {
    Money::new(Decimal::from_i128_with_scale(cents, 2), Currency::Rub)
}

fn cents(value: Money) -> i128 {
    let scaled = value.amount * Decimal::from(100);
    scaled.mantissa() / 10_i128.pow(scaled.scale())
}

fn rate_units(value: Decimal) -> i128 {
    let mut value = value;
    value.rescale(8);
    value.mantissa()
}

// Independent integer-cent daily reference: explicit Gregorian leap rule,
// per-day rational numerator, quotient/remainder rounding (no core factors).
fn oracle(input: &SavingsInput) -> SavingsValue {
    let mut day = input.balance_on;
    let mut balance = cents(input.opening);
    let mut numerator = 0_i128;
    let mut credited = 0_i128;
    let mut credits = Vec::new();
    let rounded = |value: i128| value / DIVISOR + i128::from(value % DIVISOR * 2 >= DIVISOR);
    while day < input.through {
        day = day.succ_opt().unwrap();
        let rate = input
            .rate_changes
            .iter()
            .filter(|row| row.effective_on <= day)
            .max_by_key(|row| row.effective_on)
            .map_or(input.annual_percent, |row| row.annual_percent);
        let year = day.year();
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let weight = if input.day_count == InterestDayCount::ActualByCalendarYear && leap {
            365
        } else {
            366
        };
        let minimum = input.minimum_balance.map_or(0, cents);
        let base = if balance < minimum {
            0
        } else {
            input
                .maximum_eligible
                .map_or(balance, |cap| balance.min(cents(cap)))
        };
        numerator += base * rate_units(rate) * weight;
        for movement in input.movements.iter().filter(|row| row.date == day) {
            balance += if movement.direction == Flow::In {
                cents(movement.amount)
            } else {
                -cents(movement.amount)
            };
        }
        let month_end = day.day()
            == match day.month() {
                2 if leap => 29,
                2 => 28,
                4 | 6 | 9 | 11 => 30,
                _ => 31,
            };
        if month_end {
            let interest = rounded(numerator);
            credited += interest;
            let capitalized = input.payment == SavingsPayment::MonthlyCapitalization;
            if capitalized {
                balance += interest;
            }
            credits.push(SavingsCredit {
                date: day,
                interest: money(interest),
                capitalized,
            });
            numerator = 0;
        }
    }
    SavingsValue {
        calculation_version: "daily-savings-v1",
        through: input.through,
        balance: money(balance),
        credited_interest: money(credited),
        pending_interest: money(rounded(numerator)),
        credits,
    }
}

fn input(start: NaiveDate, days: u64, opening: i128, rate: Decimal) -> SavingsInput {
    let through = start + Days::new(days);
    let mut movements = Vec::new();
    let mut rate_changes = Vec::new();
    if days >= 1 {
        movements.push(SavingsMovement {
            date: start + Days::new(1),
            direction: Flow::In,
            amount: money(10_001),
        });
    }
    if days >= 2 {
        movements.push(SavingsMovement {
            date: start + Days::new(2),
            direction: Flow::Out,
            amount: money(5_000),
        });
        rate_changes.push(SavingsRateChange {
            effective_on: start + Days::new(2),
            annual_percent: Decimal::new(123456789, 8),
        });
    }
    SavingsInput {
        balance_on: start,
        through,
        opening: money(opening),
        annual_percent: rate,
        rate_changes,
        movements,
        payment: SavingsPayment::MonthlyCapitalization,
        day_count: InterestDayCount::ActualByCalendarYear,
        minimum_balance: None,
        maximum_eligible: None,
    }
}

#[test]
fn variable_balances_match_independent_integer_reference() {
    let mut count = 0;
    for start in [
        "1900-02-28",
        "2000-02-28",
        "2023-12-30",
        "2024-01-31",
        "2024-02-28",
    ] {
        for days in [0, 1, 2, 31, 32, 93] {
            for opening in [0, 10_000, 1_000_001] {
                for rate in [
                    Decimal::ZERO,
                    Decimal::new(15, 0),
                    Decimal::new(9999999999, 8),
                ] {
                    for payment in [
                        SavingsPayment::MonthlyCapitalization,
                        SavingsPayment::MonthlyPayout,
                    ] {
                        for basis in [
                            InterestDayCount::ActualByCalendarYear,
                            InterestDayCount::Actual365Fixed,
                        ] {
                            for (min, cap) in
                                [(None, None), (Some(money(10_000)), Some(money(200_000)))]
                            {
                                let mut terms = input(date(start), days, opening, rate);
                                terms.payment = payment;
                                terms.day_count = basis;
                                terms.minimum_balance = min;
                                terms.maximum_eligible = cap;
                                assert_eq!(
                                    calculate_savings(&terms).unwrap(),
                                    oracle(&terms),
                                    "{terms:?}"
                                );
                                count += 1;
                            }
                        }
                    }
                }
            }
        }
    }
    assert_eq!(count, 2160);
}

#[test]
fn published_daily_balance_examples_and_unrounded_month() {
    // VTB daily-balance example: a deposit on Dec 1 earns from Dec 2.
    // 300000 * 15% * 30/366 = 3688.52459..., credited once on Dec 31.
    let mut terms = input(date("2024-12-01"), 30, 30_000_000, Decimal::from(15));
    terms.movements.clear();
    terms.rate_changes.clear();
    let value = calculate_savings(&terms).unwrap();
    assert_eq!(value.balance, money(30_368_852));
    assert_eq!(value.credited_interest, money(368_852));
    assert_eq!(value.pending_interest, money(0));

    // An opening balance of 130000, +50000 on the 11th, -70000 on the 22nd.
    // 11*130000 + 11*180000 + 9*110000 = 4400000 ruble-days.
    terms.balance_on = date("2024-11-30");
    terms.opening = money(13_000_000);
    terms.movements = vec![
        SavingsMovement {
            date: date("2024-12-11"),
            direction: Flow::In,
            amount: money(5_000_000),
        },
        SavingsMovement {
            date: date("2024-12-22"),
            direction: Flow::Out,
            amount: money(7_000_000),
        },
    ];
    let value = calculate_savings(&terms).unwrap();
    assert_eq!(value.credited_interest, money(180_328));
    assert_eq!(value.balance, money(11_180_328));

    // 10000 cents at 1.825%/365 earns exactly half a cent in a day.
    // Ten days produce five cents, not ten individually rounded cents.
    terms = input(date("2023-01-21"), 10, 10_000, Decimal::new(1825, 3));
    terms.movements.clear();
    terms.rate_changes.clear();
    terms.day_count = InterestDayCount::Actual365Fixed;
    assert_eq!(
        calculate_savings(&terms).unwrap().credited_interest,
        money(5)
    );
}

#[test]
fn partial_accrual_is_not_cash_and_invalid_withdrawal_is_rejected() {
    let mut terms = input(date("2024-02-27"), 1, 3_660_000, Decimal::from(10));
    terms.movements.clear();
    terms.rate_changes.clear();
    let value = calculate_savings(&terms).unwrap();
    assert_eq!(value.balance, terms.opening);
    assert_eq!(value.credited_interest, money(0));
    assert_eq!(value.pending_interest, money(1000));
    terms.movements.push(SavingsMovement {
        date: terms.through,
        direction: Flow::Out,
        amount: money(3_660_001),
    });
    assert!(calculate_savings(&terms).is_err());
    terms.movements[0].amount = money(1);
    terms.movements[0].date = terms.balance_on;
    assert!(calculate_savings(&terms).is_err());
}

#[test]
fn recorded_interest_is_not_capitalized_twice_and_partial_month_carries() {
    let mut terms = input(date("2024-01-30"), 30, 3_650_000, Decimal::from(10));
    terms.movements = vec![SavingsMovement {
        date: date("2024-01-31"),
        direction: Flow::In,
        amount: money(999),
    }];
    terms.rate_changes.clear();
    terms.day_count = InterestDayCount::Actual365Fixed;
    let cutoff = date("2024-02-01");
    let forecast = calculate_savings_from_ledger(&terms, cutoff).unwrap();
    assert_eq!(forecast.calculation_version, "daily-savings-ledger-v1");
    assert_eq!(forecast.credits[0].interest, money(1000));
    assert!(!forecast.credits[0].capitalized);
    assert_eq!(forecast.credits[1].interest, money(29_008));
    assert!(forecast.credits[1].capitalized);
    assert_eq!(forecast.balance, money(3_680_007));
    terms.through = cutoff;
    let actual = calculate_savings_from_ledger(&terms, cutoff).unwrap();
    assert_eq!(actual.balance, money(3_650_999));
    assert_eq!(actual.credited_interest, money(1000));
    assert_eq!(actual.pending_interest, money(1000));
    assert!(calculate_savings_from_ledger(&terms, date("2024-01-29")).is_err());
}

#[test]
fn manual_planned_credit_replaces_hypothetical_capitalization() {
    let start = date("2024-01-30");
    let payout = date("2024-01-31");
    let mut terms = input(start, 2, 3_650_000, Decimal::from(10));
    terms.day_count = InterestDayCount::Actual365Fixed;
    terms.rate_changes.clear();
    terms.movements = vec![SavingsMovement {
        date: payout,
        direction: Flow::In,
        amount: money(999),
    }];
    let result = calculate_savings_with_plans(&terms, start, &[payout].into()).unwrap();
    assert_eq!(result.balance, money(3_650_999));
    assert_eq!(result.credits[0].interest, money(1000));
    assert!(!result.credits[0].capitalized);
    assert_eq!(result.pending_interest, money(1000));
}
