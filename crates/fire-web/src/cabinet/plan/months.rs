//! Read-only monthly presentation of the existing cash-flow forecast.
use chrono::{Datelike, Months, NaiveDate};
use fire_core::{Currency, Flow, Forecast, Money};
use rust_decimal::Decimal;
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Month {
    from: NaiveDate,
    through: NaiveDate,
    currency: Currency,
    opening: Money,
    incoming: Money,
    outgoing: Money,
    minimum: Money,
    closing: Money,
    first_shortfall: Option<NaiveDate>,
    event_count: usize,
}

/// Keep each currency separate. Carry the kernel's closing balance across
/// empty months; never recalculate the balance or intraday minimum here.
/// The caller has already checked the inclusive date horizon.
pub(super) fn summarize(
    forecast: &Forecast,
    from: NaiveDate,
    through: NaiveDate,
) -> Vec<Month> {
    let mut months = Vec::new();
    for (&currency, closing) in &forecast.closing {
        let money = |amount| Money::new(amount, currency);
        let mut days = forecast
            .days
            .iter()
            .filter(|day| day.currency == currency)
            .peekable();
        let mut balance = days.peek().map_or(closing.amount, |day| day.opening.amount);
        let mut start = from;
        loop {
            let end = start
                .with_day(1)
                .and_then(|first| first.checked_add_months(Months::new(1)))
                .and_then(|next| next.pred_opt())
                .unwrap_or(through)
                .min(through);
            let opening = balance;
            let mut minimum = opening;
            let mut incoming = Decimal::ZERO;
            let mut outgoing = Decimal::ZERO;
            let mut first_shortfall = (opening < Decimal::ZERO).then_some(start);
            let mut event_count = 0;
            while days.peek().is_some_and(|day| day.date <= end) {
                let Some(day) = days.next() else {
                    break;
                };
                minimum = minimum.min(day.lowest.amount);
                balance = day.closing.amount;
                if day.lowest.amount < Decimal::ZERO && first_shortfall.is_none() {
                    first_shortfall = Some(day.date);
                }
                for event in &day.events {
                    if event.amount.amount.is_zero() {
                        continue;
                    }
                    match event.direction {
                        Flow::In => incoming += event.amount.amount,
                        Flow::Out => outgoing += event.amount.amount,
                    }
                    event_count += 1;
                }
            }
            months.push(Month {
                from: start,
                through: end,
                currency,
                opening: money(opening),
                incoming: money(incoming),
                outgoing: money(outgoing),
                minimum: money(minimum),
                closing: money(balance),
                first_shortfall,
                event_count,
            });
            if end == through {
                break;
            }
            let Some(next) = end.succ_opt() else {
                break;
            };
            start = next;
        }
    }
    months.sort_by_key(|month| (month.from, month.currency));
    months
}

#[cfg(test)]
mod tests {
    use super::*;
    use fire_core::{CashEvent, forecast};

    fn date(value: &str) -> NaiveDate {
        value.parse().unwrap()
    }

    fn amount(cents: i64, currency: Currency) -> Money {
        Money::new(Decimal::new(cents, 2), currency)
    }

    #[test]
    fn month_boundaries_and_intraday_shortfalls_are_preserved() {
        let rub = Currency::Rub;
        let usd = Currency::Usd;
        let events = [
            ("2024-01-31", Flow::Out, 15001, rub),
            ("2024-01-31", Flow::In, 5000, rub),
            ("2024-03-01", Flow::In, 20002, rub),
            ("2024-03-03", Flow::Out, 101, usd),
        ]
        .into_iter()
        .map(|(on, direction, cents, currency)| CashEvent {
            date: date(on),
            direction,
            amount: amount(cents, currency),
            label: "test".into(),
        })
        .collect::<Vec<_>>();
        let value = forecast(&[amount(10000, rub), amount(100, usd)], &[], &events).unwrap();
        let rows = summarize(&value, date("2024-01-29"), date("2024-03-03"));
        assert_eq!(rows.len(), 6);
        let rubles = rows
            .iter()
            .filter(|month| month.currency == rub)
            .collect::<Vec<_>>();
        let jan = rubles[0];
        assert_eq!(jan.from, date("2024-01-29"));
        assert_eq!(jan.through, date("2024-01-31"));
        assert_eq!(jan.minimum, amount(-5001, rub));
        assert_eq!(jan.closing, amount(-1, rub));
        assert_eq!(jan.incoming, amount(5000, rub));
        assert_eq!(jan.outgoing, amount(15001, rub));
        assert_eq!(jan.event_count, 2);
        let feb = rubles[1];
        assert_eq!(feb.through, date("2024-02-29"));
        assert_eq!(feb.opening, jan.closing);
        assert_eq!(feb.closing, jan.closing);
        assert_eq!(feb.event_count, 0);
        assert_eq!(feb.first_shortfall, Some(date("2024-02-01")));
        let mar = rubles[2];
        assert_eq!(mar.through, date("2024-03-03"));
        assert_eq!(mar.closing, amount(20001, rub));
        assert_eq!(mar.closing, value.closing[&rub]);
        let dollars = rows
            .iter()
            .filter(|month| month.currency == usd)
            .collect::<Vec<_>>();
        assert_eq!(dollars[0].closing, amount(100, usd));
        assert_eq!(dollars[2].first_shortfall, Some(date("2024-03-03")));
        assert_eq!(dollars[2].closing, value.closing[&usd]);
    }

    #[test]
    fn opening_balance_without_events_is_not_income() {
        let rub = Currency::Rub;
        let value = forecast(&[amount(100, rub)], &[], &[]).unwrap();
        let rows = summarize(&value, date("2024-12-31"), date("2025-01-01"));
        assert_eq!(rows.len(), 2);
        for row in rows {
            assert_eq!(row.opening, amount(100, rub));
            assert_eq!(row.closing, row.opening);
            assert_eq!(row.incoming, amount(0, rub));
            assert_eq!(row.outgoing, amount(0, rub));
            assert_eq!(row.event_count, 0);
            assert_eq!(row.first_shortfall, None);
        }
    }
}
