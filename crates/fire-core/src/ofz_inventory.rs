//! Dated bond inventory for scenario calculations. No implicit market prices.
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Bound::Excluded;

use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon};
use crate::{CalculationError, Currency, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzIssue {
    pub id: String,
    pub nominal: Money,
    pub lot_size: u32,
    pub flows: Vec<OfzFlow>,
    pub quotes: Vec<OfzQuote>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzFlow {
    pub date: NaiveDate,
    pub coupon_per_unit: Money,
    pub redemption_per_unit: Money,
    pub withholding_per_unit: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzQuote {
    pub month: u32,
    /// Absolute RUB price per security, not percent of original nominal.
    pub clean_per_unit: Money,
    pub accrued_per_unit: Money,
    pub buy_fee_per_lot: Money,
    /// All assumed sale expenses, including any modeled tax, per lot.
    pub sale_cost_per_lot: Money,
    pub buy_limit_lots: u32,
    pub sell_limit_lots: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzReceipt {
    pub issue: String,
    pub date: NaiveDate,
    pub units: u64,
    pub coupon: Money,
    pub redemption: Money,
    pub withholding: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzTrade {
    pub issue: String,
    pub date: NaiveDate,
    pub sale: bool,
    pub lots: u32,
    pub clean: Money,
    pub accrued: Money,
    pub expenses: Money,
    pub cash_amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzHolding {
    pub issue: String,
    pub units: u64,
    pub remaining_nominal: Money,
    pub market_value: Option<Money>,
}

pub(crate) struct Issue {
    id: String,
    lot_size: u32,
    nominal: Decimal,
    flows: BTreeMap<NaiveDate, Payment>,
    quotes: BTreeMap<u32, Quote>,
    maturity: NaiveDate,
}

struct Payment {
    coupon: Decimal,
    redemption: Decimal,
    withholding: Decimal,
}

struct Quote {
    clean: Decimal,
    accrued: Decimal,
    buy_fee: Decimal,
    sale_cost: Decimal,
    buy_limit: u32,
    sell_limit: u32,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

pub(crate) fn prepare_issues(
    issues: &[OfzIssue],
    currency: Currency,
    dates: &[NaiveDate],
    start: NaiveDate,
) -> Result<Vec<Issue>, CalculationError> {
    if issues.len() > 16 {
        return Err(CalculationError::TooManyEvents);
    }
    let mut ids = BTreeSet::new();
    let mut result = Vec::new();
    for issue in issues {
        if issue.id.is_empty()
            || issue.id.len() > 64
            || !ids.insert(issue.id.as_str())
            || !(1..=100_000).contains(&issue.lot_size)
            || issue.flows.is_empty()
            || issue.flows.len() > 1200
            || issue.quotes.len() > dates.len()
        {
            return Err(invalid("выпуск, лот или график"));
        }
        let nominal = issue.nominal.checked(currency, "номинал")?;
        if nominal.is_zero() {
            return Err(invalid("номинал"));
        }
        let mut flows = BTreeMap::new();
        for row in &issue.flows {
            check_horizon(start, row.date)?;
            if row.date <= start {
                return Err(invalid("дата выплаты"));
            }
            let coupon = row.coupon_per_unit.checked(currency, "купон")?;
            let redemption = row.redemption_per_unit.checked(currency, "погашение")?;
            let withholding = row.withholding_per_unit.checked(currency, "удержание")?;
            if coupon + redemption < withholding || (coupon + redemption).is_zero() {
                return Err(invalid("денежный поток выпуска"));
            }
            if flows
                .insert(
                    row.date,
                    Payment {
                        coupon,
                        redemption,
                        withholding,
                    },
                )
                .is_some()
            {
                return Err(invalid("повтор даты выплаты"));
            }
        }
        let mut remaining = nominal;
        for payment in flows.values() {
            if remaining.is_zero() || payment.redemption > remaining {
                return Err(invalid("погашение выпуска"));
            }
            remaining -= payment.redemption;
        }
        if !remaining.is_zero() {
            return Err(invalid("требуется полный график погашения"));
        }
        let maturity = *flows.last_key_value().ok_or_else(|| invalid("график"))?.0;
        let mut quotes = BTreeMap::new();
        for quote in &issue.quotes {
            let date = quote
                .month
                .checked_sub(1)
                .and_then(|i| dates.get(i as usize))
                .ok_or_else(|| invalid("месяц котировки"))?;
            if *date >= maturity
                || quote.buy_limit_lots > 1_000_000
                || quote.sell_limit_lots > 1_000_000
            {
                return Err(invalid("котировка или объём"));
            }
            let lot = Decimal::from(issue.lot_size);
            let clean = quote.clean_per_unit.checked(currency, "чистая цена")? * lot;
            let accrued = quote.accrued_per_unit.checked(currency, "НКД")? * lot;
            let buy_fee = quote
                .buy_fee_per_lot
                .checked(currency, "комиссия покупки")?;
            let sale_cost = quote
                .sale_cost_per_lot
                .checked(currency, "расход продажи")?;
            check_amount(clean + accrued + buy_fee, "стоимость лота")?;
            if (clean + accrued).is_zero()
                || (quote.sell_limit_lots > 0 && sale_cost >= clean + accrued)
            {
                return Err(invalid("цена лота"));
            }
            let q = Quote {
                clean,
                accrued,
                buy_fee,
                sale_cost,
                buy_limit: quote.buy_limit_lots,
                sell_limit: quote.sell_limit_lots,
            };
            if quotes.insert(quote.month, q).is_some() {
                return Err(invalid("повтор котировки"));
            }
        }
        result.push(Issue {
            id: issue.id.clone(),
            lot_size: issue.lot_size,
            nominal,
            flows,
            quotes,
            maturity,
        });
    }
    Ok(result)
}

#[derive(Clone, Debug)]
pub(crate) struct OpeningHolding {
    pub issue: String,
    pub units: u64,
}

pub(crate) struct Inventory<'a> {
    issues: &'a [Issue],
    currency: Currency,
    units: Vec<u64>,
    sold: Vec<u32>,
}

impl<'a> Inventory<'a> {
    pub(crate) fn new(
        issues: &'a [Issue],
        currency: Currency,
        opening: &[OpeningHolding],
    ) -> Result<Self, CalculationError> {
        let mut units = vec![0; issues.len()];
        for holding in opening {
            let i = issues
                .iter()
                .position(|issue| issue.id == holding.issue)
                .ok_or_else(|| invalid("начальная позиция без выпуска"))?;
            if holding.units == 0
                || units[i] != 0
                || holding.units > u64::from(issues[i].lot_size) * 1_000_000
            {
                return Err(invalid("начальное количество облигаций"));
            }
            units[i] = holding.units;
        }
        Ok(Self {
            issues,
            currency,
            units,
            sold: vec![0; issues.len()],
        })
    }

    fn whole_lots(&self, index: usize) -> u32 {
        (self.units[index] / u64::from(self.issues[index].lot_size)) as u32
    }

    pub(crate) fn next_month(&mut self) {
        self.sold.fill(0);
    }

    fn receive(&mut self, i: usize, date: NaiveDate, p: &Payment) -> OfzReceipt {
        let issue = &self.issues[i];
        let units = self.units[i];
        let n = Decimal::from(units);
        if date == issue.maturity {
            self.units[i] = 0;
        }
        let money = |v| Money::new(v, self.currency);
        OfzReceipt {
            issue: issue.id.clone(),
            date,
            units,
            coupon: money(p.coupon * n),
            redemption: money(p.redemption * n),
            withholding: money(p.withholding * n),
        }
    }

    pub(crate) fn receipts(
        &mut self,
        from: NaiveDate,
        to: NaiveDate,
        same_day: bool,
    ) -> Vec<OfzReceipt> {
        let mut rows = Vec::new();
        let issues = self.issues;
        for (i, issue) in issues.iter().enumerate() {
            if self.units[i] == 0 {
                continue;
            }
            if same_day {
                if let Some(p) = issue.flows.get(&to) {
                    rows.push(self.receive(i, to, p));
                }
            } else {
                for (&date, p) in issue.flows.range((Excluded(from), Excluded(to))) {
                    rows.push(self.receive(i, date, p));
                }
            }
        }
        rows.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.issue.cmp(&b.issue)));
        rows
    }

    pub(crate) fn buy(&mut self, month: u32, date: NaiveDate, cash: &mut Decimal) -> Vec<OfzTrade> {
        let mut rows = Vec::new();
        for (i, issue) in self.issues.iter().enumerate() {
            let Some(q) = issue.quotes.get(&month) else {
                continue;
            };
            let cost = q.clean + q.accrued + q.buy_fee;
            let cap = q.buy_limit.min(1_000_000 - self.whole_lots(i));
            let count = (*cash / cost)
                .floor()
                .min(Decimal::from(cap))
                .to_u32()
                .unwrap_or(0);
            if count == 0 {
                continue;
            }
            let amount = cost * Decimal::from(count);
            *cash -= amount;
            self.units[i] += u64::from(count) * u64::from(issue.lot_size);
            rows.push(trade(self.currency, issue, q, date, count, false));
        }
        rows
    }

    pub(crate) fn available_sale(
        &self,
        month: u32,
        date: NaiveDate,
        before_payment: bool,
    ) -> Decimal {
        self.issues
            .iter()
            .enumerate()
            .map(|(i, issue)| {
                if before_payment && issue.flows.contains_key(&date) {
                    return Decimal::ZERO;
                }
                issue.quotes.get(&month).map_or(Decimal::ZERO, |q| {
                    let cap = self.whole_lots(i).min(q.sell_limit - self.sold[i]);
                    (q.clean + q.accrued - q.sale_cost) * Decimal::from(cap)
                })
            })
            .sum()
    }

    pub(crate) fn sell(
        &mut self,
        month: u32,
        date: NaiveDate,
        before_payment: bool,
        need: Decimal,
        cash: &mut Decimal,
    ) -> Vec<OfzTrade> {
        let mut rows = Vec::new();
        let mut left = need;
        for (i, issue) in self.issues.iter().enumerate() {
            if left <= Decimal::ZERO {
                break;
            }
            if before_payment && issue.flows.contains_key(&date) {
                continue;
            }
            let Some(q) = issue.quotes.get(&month) else {
                continue;
            };
            let cap = self.whole_lots(i).min(q.sell_limit - self.sold[i]);
            if cap == 0 {
                continue;
            }
            let net = q.clean + q.accrued - q.sale_cost;
            let count = (left / net)
                .ceil()
                .min(Decimal::from(cap))
                .to_u32()
                .unwrap_or(0);
            let amount = net * Decimal::from(count);
            self.units[i] -= u64::from(count) * u64::from(issue.lot_size);
            self.sold[i] += count;
            *cash += amount;
            left -= amount;
            rows.push(trade(self.currency, issue, q, date, count, true));
        }
        rows
    }

    pub(crate) fn holdings(
        &self,
        month: u32,
        date: NaiveDate,
        before_payment: bool,
    ) -> Vec<OfzHolding> {
        let money = |v| Money::new(v, self.currency);
        self.issues
            .iter()
            .enumerate()
            .filter(|(i, _)| self.units[*i] > 0)
            .map(|(i, issue)| {
                let units = self.units[i];
                let redeemed: Decimal = issue
                    .flows
                    .range(..=date)
                    .filter(|(d, _)| !before_payment || **d < date)
                    .map(|(_, p)| p.redemption)
                    .sum();
                OfzHolding {
                    issue: issue.id.clone(),
                    units,
                    remaining_nominal: money((issue.nominal - redeemed) * Decimal::from(units)),
                    market_value: issue
                        .quotes
                        .get(&month)
                        .filter(|_| !before_payment || !issue.flows.contains_key(&date))
                        .map(|q| {
                            money(
                                (q.clean + q.accrued) * Decimal::from(units)
                                    / Decimal::from(issue.lot_size),
                            )
                        }),
                }
            })
            .collect()
    }
}

fn trade(
    c: Currency,
    issue: &Issue,
    q: &Quote,
    date: NaiveDate,
    lots: u32,
    sale: bool,
) -> OfzTrade {
    let n = Decimal::from(lots);
    let clean = q.clean * n;
    let accrued = q.accrued * n;
    let expenses = if sale { q.sale_cost } else { q.buy_fee } * n;
    let cash = if sale {
        clean + accrued - expenses
    } else {
        clean + accrued + expenses
    };
    OfzTrade {
        issue: issue.id.clone(),
        date,
        sale,
        lots,
        clean: Money::new(clean, c),
        accrued: Money::new(accrued, c),
        expenses: Money::new(expenses, c),
        cash_amount: Money::new(cash, c),
    }
}
