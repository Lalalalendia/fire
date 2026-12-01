use chrono::{Datelike, Duration, NaiveDate};
use fire_core::{
    Currency, DepositTerms, DepositValue, InterestDayCount, InterestPayment, Money, value_deposit,
};
use rust_decimal::Decimal;

// Independent day-by-day integer oracle. Rates are in 1e-8 percentage
// points, balances in minor units. 365 * 366 is a common day denominator.
const DENOMINATOR: i128 = 365 * 366 * 100 * 100_000_000;

fn cash(cents: i128, currency: Currency) -> Money {
    Money::new(Decimal::from_i128_with_scale(cents, 2), currency)
}

fn rounded(numerator: i128) -> i128 {
    let whole = numerator / DENOMINATOR;
    let remainder = numerator % DENOMINATOR;
    whole + i128::from(remainder * 2 >= DENOMINATOR)
}

fn credit_date(terms: DepositTerms, offset: u32) -> NaiveDate {
    if terms.payment == InterestPayment::AtMaturity {
        return terms.maturity;
    }
    let index = terms.start.month0() + offset;
    let year = terms.start.year() + i32::try_from(index / 12).unwrap();
    let month = index % 12 + 1;
    let anchored = (1..=terms.start.day())
        .rev()
        .find_map(|day| NaiveDate::from_ymd_opt(year, month, day))
        .unwrap();
    anchored.min(terms.maturity)
}

fn oracle(
    terms: DepositTerms,
    principal_cents: i128,
    rate_units: i128,
    as_of: NaiveDate,
) -> DepositValue {
    let mut day = terms.start;
    let end = as_of.min(terms.maturity);
    let mut offset = 1;
    let mut credit = credit_date(terms, offset);
    let mut balance = principal_cents;
    let mut earned = 0;
    let mut numerator = 0;
    let mut payouts = Vec::new();
    let currency = terms.principal.currency;
    while day < end {
        day = day.succ_opt().unwrap();
        let year = day.year();
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let weight = if terms.day_count == InterestDayCount::ActualByCalendarYear && leap {
            365
        } else {
            366
        };
        numerator += balance * rate_units * weight;
        if day != credit {
            continue;
        }
        let interest = rounded(numerator);
        earned += interest;
        if terms.payment == InterestPayment::MonthlyPayout {
            payouts.push((day, cash(interest, currency)));
        } else {
            balance += interest;
        }
        if day == terms.maturity {
            payouts.push((day, cash(balance, currency)));
            return DepositValue {
                locked_value: cash(0, currency),
                interest_earned: cash(earned, currency),
                payouts,
            };
        }
        numerator = 0;
        offset += 1;
        credit = credit_date(terms, offset);
    }
    let pending = rounded(numerator);
    DepositValue {
        locked_value: cash(balance + pending, currency),
        interest_earned: cash(earned + pending, currency),
        payouts,
    }
}

fn check(terms: DepositTerms, cents: i128, rate_units: i128, offsets: &[i64]) {
    for &offset in offsets {
        let as_of = terms.start + Duration::days(offset);
        let expected = oracle(terms, cents, rate_units, as_of);
        let actual = value_deposit(terms, as_of).unwrap();
        assert_eq!(actual, expected, "terms={terms:?}, as_of={as_of}");
        let paid: Decimal = actual.payouts.iter().map(|(_, money)| money.amount).sum();
        assert_eq!(
            paid + actual.locked_value.amount,
            terms.principal.amount + actual.interest_earned.amount
        );
    }
}

#[test]
fn deposits_match_independent_daily_oracle() {
    for start in [
        "1899-12-31",
        "1900-02-28",
        "1999-12-31",
        "2000-02-28",
        "2023-01-31",
        "2023-12-30",
        "2024-01-31",
        "2024-02-29",
        "2099-12-31",
        "2100-02-28",
    ] {
        let start: NaiveDate = start.parse().unwrap();
        for days in [1, 32, 93, 367] {
            let mut offsets = vec![
                0,
                1,
                28,
                29,
                30,
                31,
                32,
                59,
                60,
                90,
                183,
                365,
                366,
                days - 1,
                days,
                days + 1,
            ];
            offsets.retain(|&offset| offset <= days + 1);
            offsets.sort_unstable();
            offsets.dedup();
            for (cents, rate_units) in [
                (1, 0),
                (1_830, 1_000_000_000),
                (1_234_567, 1_234_567_891),
                (123, 10_000_000_000),
                (100_000_000, 1),
            ] {
                for day_count in [
                    InterestDayCount::Actual365Fixed,
                    InterestDayCount::ActualByCalendarYear,
                ] {
                    for payment in [
                        InterestPayment::AtMaturity,
                        InterestPayment::MonthlyPayout,
                        InterestPayment::MonthlyCapitalization,
                    ] {
                        let terms = DepositTerms {
                            principal: cash(cents, Currency::Rub),
                            annual_percent: Decimal::from_i128_with_scale(rate_units, 8),
                            start,
                            maturity: start + Duration::days(days),
                            payment,
                            day_count,
                        };
                        check(terms, cents, rate_units, &offsets);
                    }
                }
            }
        }
    }
}

#[test]
fn monthly_deposits_accept_entire_validated_horizon() {
    let start = NaiveDate::from_ymd_opt(2000, 1, 1).unwrap();
    let maturity = start + Duration::days(18_300);
    let month_601 = NaiveDate::from_ymd_opt(2050, 2, 1).unwrap();
    assert!(month_601 < maturity);
    let offsets = [0, (month_601 - start).num_days(), 18_299, 18_300, 18_301];
    let cents = 100_000;
    let rate_units = 10_000_000;
    for day_count in [
        InterestDayCount::Actual365Fixed,
        InterestDayCount::ActualByCalendarYear,
    ] {
        for payment in [
            InterestPayment::MonthlyPayout,
            InterestPayment::MonthlyCapitalization,
        ] {
            let terms = DepositTerms {
                principal: cash(cents, Currency::Usd),
                annual_percent: Decimal::from_i128_with_scale(rate_units, 8),
                start,
                maturity,
                payment,
                day_count,
            };
            check(terms, cents, rate_units, &offsets);
            let invalid = DepositTerms {
                maturity: maturity.succ_opt().unwrap(),
                ..terms
            };
            assert!(value_deposit(invalid, invalid.maturity).is_err());
        }
    }
}
