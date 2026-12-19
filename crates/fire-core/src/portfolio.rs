use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::check_amount;
use crate::{CalculationError, Currency, Money};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TradeKind {
    Buy,
    /// A purchase with exact total consideration (including NKD), before fee.
    BuyTotal,
    Sell,
    /// Actual final principal redemption; quantity is the number of retired units.
    Redemption,
    /// Actual partial principal repayment; quantity is the fraction of remaining face value.
    /// Price is the total principal received, not a unit price. Units remain outstanding.
    Amortization,
    Income,
    Expense,
    /// Existing inventory; price is its total documented cost, not a payment.
    Opening,
    /// Existing inventory without a documented cost. Price and fee must be zero.
    OpeningUnknown,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Trade {
    pub date: NaiveDate,
    pub account: String,
    pub instrument: String,
    pub kind: TradeKind,
    pub quantity: Decimal,
    pub price: Money,
    pub fee: Money,
}

impl Trade {
    pub fn position_key(&self) -> (&str, &str, Currency) {
        (&self.account, &self.instrument, self.price.currency)
    }

    pub fn is_opening(&self) -> bool {
        matches!(self.kind, TradeKind::Opening | TradeKind::OpeningUnknown)
    }

    pub fn inventory_change(&self) -> Option<Decimal> {
        match self.kind {
            TradeKind::Buy
            | TradeKind::BuyTotal
            | TradeKind::Opening
            | TradeKind::OpeningUnknown => Some(self.quantity),
            TradeKind::Sell | TradeKind::Redemption => Some(-self.quantity),
            // A zero inventory change still participates in basis ordering and reversal guards.
            TradeKind::Amortization => Some(Decimal::ZERO),
            _ => None,
        }
    }

    /// Signed movement on the brokerage cash account, with the fee included.
    pub fn cash_change(&self) -> Result<Money, CalculationError> {
        name(&self.account)?;
        name(&self.instrument)?;
        let currency = self.price.currency;
        let price = self.price.checked(currency, "цена или денежный поток")?;
        let fee = self.fee.checked(currency, "комиссия")?;
        let quantity = self.quantity;
        if quantity.is_sign_negative()
            || quantity > Decimal::from(1_000_000u32)
            || quantity.normalize().scale() > 6
        {
            return Err(CalculationError::InvalidTerms("количество бумаг"));
        }
        if matches!(self.kind, TradeKind::Redemption | TradeKind::Amortization)
            && !self.instrument.starts_with("bond:")
        {
            return Err(CalculationError::BondIssueRequired);
        }
        let change = match self.kind {
            TradeKind::Buy if quantity > Decimal::ZERO => -consideration(quantity, price) - fee,
            TradeKind::BuyTotal if quantity > Decimal::ZERO => -price - fee,
            TradeKind::Sell | TradeKind::Redemption if quantity > Decimal::ZERO => {
                consideration(quantity, price) - fee
            }
            TradeKind::Amortization
                if quantity > Decimal::ZERO && quantity < Decimal::ONE && price > fee =>
            {
                price - fee
            }
            TradeKind::Income if quantity.is_zero() => price - fee,
            TradeKind::Expense if quantity.is_zero() => -price - fee,
            TradeKind::Opening if quantity > Decimal::ZERO && fee.is_zero() => Decimal::ZERO,
            TradeKind::OpeningUnknown
                if quantity > Decimal::ZERO && price.is_zero() && fee.is_zero() =>
            {
                Decimal::ZERO
            }
            _ => {
                return Err(CalculationError::InvalidTerms(
                    "операция портфеля или доступная позиция",
                ));
            }
        };
        check_amount(change.abs(), "денежный поток сделки")?;
        Ok(Money::new(change, currency))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Mark {
    pub instrument: String,
    pub date: NaiveDate,
    pub price: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioInput {
    pub as_of: NaiveDate,
    pub trades: Vec<Trade>,
    #[serde(default)]
    pub marks: Vec<Mark>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PositionValue {
    pub account: String,
    pub instrument: String,
    pub quantity: Decimal,
    pub cost: Option<Money>,
    pub net_realized: Option<Money>,
    #[serde(default)]
    pub currency: Currency,
    pub mark_date: Option<NaiveDate>,
    pub market_value: Option<Money>,
    pub unrealized: Option<Money>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PortfolioValue {
    pub positions: Vec<PositionValue>,
    pub realized_by_currency: BTreeMap<Currency, Money>,
    pub valued_market_by_currency: BTreeMap<Currency, Money>,
    pub missing_marks: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unknown_realized_currencies: Vec<Currency>,
}

impl PortfolioValue {
    /// Oldest available quote and count of missing quotes, separately by currency.
    /// Closed positions never make a currency stale or incomplete.
    pub fn market_coverage(&self) -> BTreeMap<Currency, (Option<NaiveDate>, usize)> {
        let mut coverage = BTreeMap::new();
        for p in self.positions.iter().filter(|p| !p.quantity.is_zero()) {
            let (oldest, missing): &mut (Option<NaiveDate>, usize) =
                coverage.entry(p.currency).or_default();
            if let Some(date) = p.mark_date {
                *oldest = Some(oldest.map_or(date, |old| old.min(date)));
            } else {
                *missing += 1;
            }
        }
        coverage
    }
}

#[derive(Default)]
struct Position {
    quantity: Decimal,
    basis: Decimal,
    realized: Decimal,
    inventory_seen: bool,
    basis_unknown: bool,
    realized_unknown: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TradeAccounting {
    pub cash: Money,
    pub quantity_before: Decimal,
    pub cost_before: Decimal,
    pub cost_change: Decimal,
    pub realized: Decimal,
    #[serde(default, skip_serializing_if = "is_false")]
    pub basis_unknown: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub realized_unknown: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

type Positions<'a> = BTreeMap<(&'a str, &'a str, Currency), Position>;

fn account_trades(
    input: &PortfolioInput,
) -> Result<(Positions<'_>, BTreeMap<usize, TradeAccounting>), CalculationError> {
    if input.trades.len() > 3_000 || input.marks.len() > 3_000 {
        return Err(CalculationError::TooManyEvents);
    }
    let mut trades = input
        .trades
        .iter()
        .enumerate()
        .filter(|(_, trade)| trade.date <= input.as_of)
        .collect::<Vec<_>>();
    trades.sort_by_key(|(index, trade)| (trade.date, *index));
    let mut positions = Positions::new();
    let mut accounting = BTreeMap::new();
    for (index, trade) in trades {
        let cash = trade.cash_change()?;
        let position = positions.entry(trade.position_key()).or_default();
        let quantity_before = position.quantity;
        let cost_before = position.basis;
        if trade.is_opening() && position.inventory_seen {
            return Err(CalculationError::InvalidTerms(
                "начальная позиция должна предшествовать покупкам и продажам",
            ));
        }
        let basis_unknown = position.basis_unknown || trade.kind == TradeKind::OpeningUnknown;
        let realized_unknown = basis_unknown
            && matches!(
                trade.kind,
                TradeKind::Sell | TradeKind::Redemption | TradeKind::Amortization
            );
        let cost_change = match trade.kind {
            TradeKind::Opening => trade.price.amount,
            TradeKind::OpeningUnknown => Decimal::ZERO,
            TradeKind::Buy | TradeKind::BuyTotal => -cash.amount,
            TradeKind::Sell | TradeKind::Redemption if trade.quantity == position.quantity => {
                -position.basis
            }
            TradeKind::Sell | TradeKind::Redemption if trade.quantity < position.quantity => {
                -proportional_basis(position.basis, trade.quantity, position.quantity)
            }
            TradeKind::Amortization if position.quantity > Decimal::ZERO => {
                -proportional_basis(position.basis, trade.quantity, Decimal::ONE)
            }
            TradeKind::Income | TradeKind::Expense => Decimal::ZERO,
            _ => {
                return Err(CalculationError::InvalidTerms(
                    "операция портфеля или доступная позиция",
                ));
            }
        };
        let realized = if trade.is_opening() || realized_unknown {
            Decimal::ZERO
        } else {
            cash.amount + cost_change
        };
        if let Some(change) = trade.inventory_change() {
            position.inventory_seen = true;
            position.quantity += change;
        }
        position.basis += cost_change;
        position.basis_unknown = basis_unknown && !position.quantity.is_zero();
        position.realized_unknown |= realized_unknown;
        position.realized += realized;
        accounting.insert(
            index,
            TradeAccounting {
                cash,
                quantity_before,
                cost_before,
                cost_change,
                realized,
                basis_unknown,
                realized_unknown,
            },
        );
    }
    Ok((positions, accounting))
}

pub fn portfolio_trade_accounting(
    input: &PortfolioInput,
) -> Result<BTreeMap<usize, TradeAccounting>, CalculationError> {
    account_trades(input).map(|(_, trades)| trades)
}

/// Validate stored/draft future rows, without including them in the valuation snapshot.
pub fn calculate_portfolio_draft(
    input: &PortfolioInput,
) -> Result<PortfolioValue, CalculationError> {
    let through = input
        .trades
        .iter()
        .map(|trade| trade.date)
        .chain(input.marks.iter().map(|mark| mark.date))
        .max()
        .unwrap_or(input.as_of);
    if through > input.as_of {
        let mut all = input.clone();
        all.as_of = through;
        calculate_portfolio(&all)?;
    }
    calculate_portfolio(input)
}

pub fn calculate_portfolio(input: &PortfolioInput) -> Result<PortfolioValue, CalculationError> {
    let (positions, _) = account_trades(input)?;
    let mut marks = BTreeMap::new();
    for mark in input.marks.iter().filter(|mark| mark.date <= input.as_of) {
        name(&mark.instrument)?;
        let c = mark.price.currency;
        mark.price.checked(c, "рыночная оценка")?;
        let key = (mark.instrument.as_str(), c);
        if marks
            .get(&key)
            .is_none_or(|previous: &&Mark| mark.date >= previous.date)
        {
            marks.insert(key, mark);
        }
    }

    let mut values = Vec::new();
    let mut realized = BTreeMap::<Currency, Decimal>::new();
    let mut market = BTreeMap::<Currency, Decimal>::new();
    let mut missing_marks = 0;
    let mut unknown_realized = BTreeSet::new();
    for ((account, instrument, c), position) in positions {
        let mark = marks.get(&(instrument, c));
        let market_value = if position.quantity.is_zero() {
            Some(Decimal::ZERO)
        } else {
            mark.map(|mark| consideration(position.quantity, mark.price.amount))
        };
        if position.realized_unknown {
            unknown_realized.insert(c);
        }
        *realized.entry(c).or_default() += position.realized;
        if let Some(amount) = market_value {
            *market.entry(c).or_default() += amount;
        } else {
            missing_marks += 1;
        }
        values.push(PositionValue {
            account: account.into(),
            instrument: instrument.into(),
            quantity: position.quantity,
            cost: (!position.basis_unknown).then(|| Money::new(position.basis, c)),
            net_realized: (!position.realized_unknown).then(|| Money::new(position.realized, c)),
            currency: c,
            mark_date: mark.map(|mark| mark.date),
            market_value: market_value.map(|amount| Money::new(amount, c)),
            unrealized: market_value
                .filter(|_| !position.basis_unknown)
                .map(|amount| Money::new(amount - position.basis, c)),
        });
    }
    realized.retain(|currency, _| !unknown_realized.contains(currency));
    Ok(PortfolioValue {
        positions: values,
        realized_by_currency: money(realized),
        valued_market_by_currency: money(market),
        missing_marks,
        unknown_realized_currencies: unknown_realized.into_iter().collect(),
    })
}

// Validated quantities have at most six fractional places and money two.
// Even 3,000 maximum-sized trades fit these integer products in i128.
fn scaled(mut value: Decimal, scale: u32) -> i128 {
    value.rescale(scale);
    value.mantissa()
}

fn consideration(quantity: Decimal, price: Decimal) -> Decimal {
    let numerator = scaled(quantity, 6) * scaled(price, 2);
    Decimal::from_i128_with_scale((numerator + 500_000) / 1_000_000, 2)
}

fn proportional_basis(basis: Decimal, sold: Decimal, total: Decimal) -> Decimal {
    let numerator = scaled(basis, 2) * scaled(sold, 6);
    let denominator = scaled(total, 6);
    Decimal::from_i128_with_scale((numerator + denominator / 2) / denominator, 2)
}

fn name(label: &str) -> Result<(), CalculationError> {
    if label.trim().is_empty() || label.chars().count() > 80 {
        return Err(CalculationError::InvalidTerms("название счёта или бумаги"));
    }
    Ok(())
}

fn money(amounts: BTreeMap<Currency, Decimal>) -> BTreeMap<Currency, Money> {
    amounts
        .into_iter()
        .map(|(currency, amount)| (currency, Money::new(amount, currency)))
        .collect()
}
