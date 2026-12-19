//! Four equal-budget mortgage strategies with explicitly dated bond cash flows.
use std::collections::BTreeMap;

use chrono::{Months, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::loan::annuity;
use crate::loan_calendar::PaymentDates;
use crate::money::{check_amount, check_rate, round_money};
use crate::mortgage_loan::DatedMortgage;
use crate::ofz_inventory::{Inventory, Issue, OpeningHolding, prepare_issues};
use crate::{
    CalculationError, Currency, DatedLoanTerms, Money, OfzHolding, OfzIssue, OfzReceipt, OfzTrade,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzStrategyInput {
    pub start: NaiveDate,
    pub principal: Money,
    pub annual_percent: Decimal,
    pub loan_months: u32,
    pub horizon_months: u32,
    pub extra_budget: Money,
    pub reserve: Money,
    pub mixed_share_bps: u32,
    #[serde(default)]
    pub allow_forced_sale: bool,
    /// Optional net coupon allocation to the loan in the mixed path only.
    #[serde(default)]
    pub mixed_coupons_to_loan: bool,
    pub issues: Vec<OfzIssue>,
    #[serde(default)]
    pub budget_changes: Vec<OfzBudgetChange>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzBudgetChange {
    pub month: u32,
    pub budget: Money,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfzStrategyKind {
    Prepay,
    Invest,
    AccumulateAndClose,
    Mixed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzStrategyRow {
    pub month: u32,
    pub date: NaiveDate,
    pub budget: Money,
    pub interest: Money,
    pub due: Money,
    pub paid: Money,
    pub extra_payment: Money,
    pub coupon_prepayment: Money,
    pub payoff: Money,
    pub reserve_draw: Money,
    pub debt: Money,
    pub unpaid_interest: Money,
    pub cash: Money,
    pub reserve: Money,
    pub shortfall: Money,
    pub market_value: Option<Money>,
    /// Cash plus executable net proceeds under remaining quoted sale limits.
    pub liquidation_available: Money,
    pub net_worth: Option<Money>,
    pub receipts: Vec<OfzReceipt>,
    pub trades: Vec<OfzTrade>,
    pub holdings: Vec<OfzHolding>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OfzStrategyPath {
    pub strategy: OfzStrategyKind,
    pub closed_month: Option<u32>,
    pub first_shortfall: Option<u32>,
    pub rows: Vec<OfzStrategyRow>,
}

#[derive(Clone, Debug, Serialize)]
pub struct OfzStrategyResult {
    pub calculation_version: &'static str,
    pub scheduled_payment: Money,
    pub normal_budget: Money,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_principal: Option<Money>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_accrued_interest: Option<Money>,
    pub paths: Vec<OfzStrategyPath>,
}

struct Prepared {
    c: Currency,
    principal: Decimal,
    rate: Decimal,
    reserve: Decimal,
    payment: Decimal,
    budget: Decimal,
    dates: Vec<NaiveDate>,
    changes: BTreeMap<u32, Decimal>,
    issues: Vec<Issue>,
    loan_dates: Option<Vec<PaymentDates>>,
    opening_cash: Decimal,
    opening_loan: Option<(Decimal, Money)>,
    opening: Vec<OpeningHolding>,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

impl Prepared {
    fn new(
        input: &OfzStrategyInput,
        loan: Option<&DatedLoanTerms>,
        opening_cash: Money,
        opening: &[OpeningHolding],
    ) -> Result<Self, CalculationError> {
        let c = input.principal.currency;
        if c != Currency::Rub
            || !(1..=600).contains(&input.loan_months)
            || !(1..=600).contains(&input.horizon_months)
            || input.mixed_share_bps > 10_000
        {
            return Err(invalid("рубли, срок или доля"));
        }
        let principal = input.principal.checked(c, "долг")?;
        let extra = input.extra_budget.checked(c, "дополнительный бюджет")?;
        let reserve = input.reserve.checked(c, "резерв")?;
        check_rate(input.annual_percent, 200, "ставка кредита")?;
        let rate = input.annual_percent / Decimal::from(1200);
        let (payment, dates, loan_dates, opening_loan) = if let Some(loan) = loan {
            let contract = loan.calendar.dates(
                loan.issued_on,
                loan.first_payment,
                loan.payment_day,
                loan.months,
            )?;
            let offset = contract.partition_point(|date| date.debit <= input.start);
            if offset == contract.len() {
                return Err(invalid("сценарий после окончания договорного срока"));
            }
            let count = loan.months.max(offset as u32 + input.horizon_months);
            if count > 600 {
                return Err(invalid("общий календарь кредита до 600 месяцев"));
            }
            let all_dates =
                loan.calendar
                    .dates(loan.issued_on, loan.first_payment, loan.payment_day, count)?;
            if all_dates.iter().any(|d| d.debit != d.accrual_through) {
                return Err(invalid("раздельные даты начисления и списания"));
            }
            let dates = all_dates
                .iter()
                .skip(offset)
                .take(input.horizon_months as usize)
                .map(|date| date.debit)
                .collect();
            let mut state = DatedMortgage::new(loan, &contract)?;
            let opening_loan = Some((state.balance().0, state.opening_interest()));
            let payment = state.prepare(0)?.0;
            (payment, dates, Some(contract), opening_loan)
        } else {
            let payment = annuity(
                principal,
                std::iter::repeat_n(rate, input.loan_months as usize),
            );
            let dates = (1..=input.horizon_months)
                .map(|month| {
                    input
                        .start
                        .checked_add_months(Months::new(month))
                        .ok_or_else(|| invalid("дата платежа"))
                })
                .collect::<Result<Vec<_>, _>>()?;
            (payment, dates, None, None)
        };
        let budget = payment + extra;
        check_amount(budget, "месячный бюджет")?;
        let opening_cash = opening_cash.checked(c, "начальные свободные деньги")?;
        let issues = prepare_issues(&input.issues, c, &dates, input.start)?;
        let mut changes = BTreeMap::new();
        if input.budget_changes.len() > dates.len() {
            return Err(CalculationError::TooManyEvents);
        }
        for change in &input.budget_changes {
            if !(1..=input.horizon_months).contains(&change.month) {
                return Err(invalid("месяц бюджета"));
            }
            let value = change.budget.checked(c, "бюджет")?;
            if changes.insert(change.month, value).is_some() {
                return Err(invalid("повтор месяца бюджета"));
            }
        }
        Ok(Self {
            c,
            principal,
            rate,
            reserve,
            payment,
            budget,
            dates,
            changes,
            issues,
            loan_dates,
            opening_cash,
            opening_loan,
            opening: opening.to_vec(),
        })
    }

    fn money(&self, v: Decimal) -> Money {
        Money::new(v, self.c)
    }
}

pub fn compare_ofz_strategies(
    input: &OfzStrategyInput,
) -> Result<OfzStrategyResult, CalculationError> {
    compare_with_opening(
        input,
        None,
        Money::new(Decimal::ZERO, input.principal.currency),
        &[],
    )
}

pub(crate) fn compare_with_opening(
    input: &OfzStrategyInput,
    loan: Option<&DatedLoanTerms>,
    opening_cash: Money,
    opening: &[OpeningHolding],
) -> Result<OfzStrategyResult, CalculationError> {
    let p = Prepared::new(input, loan, opening_cash, opening)?;
    let paths = [
        OfzStrategyKind::Prepay,
        OfzStrategyKind::Invest,
        OfzStrategyKind::AccumulateAndClose,
        OfzStrategyKind::Mixed,
    ]
    .into_iter()
    .map(|kind| simulate(input, &p, loan, kind))
    .collect::<Result<Vec<_>, _>>()?;
    Ok(OfzStrategyResult {
        calculation_version: if loan.is_some() {
            "bond-mortgage-dated-v1"
        } else {
            "ofz-dated-v1"
        },
        scheduled_payment: p.money(p.payment),
        normal_budget: p.money(p.budget),
        opening_principal: p.opening_loan.map(|(principal, _)| p.money(principal)),
        opening_accrued_interest: p.opening_loan.map(|(_, interest)| interest),
        paths,
    })
}

pub(crate) fn project_invest_with_opening(
    input: &OfzStrategyInput,
    loan: &DatedLoanTerms,
    opening_cash: Money,
    opening: &[OpeningHolding],
) -> Result<OfzStrategyPath, CalculationError> {
    let p = Prepared::new(input, Some(loan), opening_cash, opening)?;
    simulate(input, &p, Some(loan), OfzStrategyKind::Invest)
}

fn credit_receipts(
    cash: &mut Decimal,
    receipts: &[OfzReceipt],
) -> Result<Decimal, CalculationError> {
    let mut coupons = Decimal::ZERO;
    for r in receipts {
        for amount in [r.coupon.amount, r.redemption.amount, r.withholding.amount] {
            check_amount(amount, "выплата по облигациям")?;
        }
        *cash += r.coupon.amount + r.redemption.amount - r.withholding.amount;
        // Conservative split: withholding first reduces the coupon, then redemption.
        coupons += (r.coupon.amount - r.withholding.amount).max(Decimal::ZERO);
        check_amount(*cash, "денежный остаток")?;
    }
    Ok(coupons)
}

fn simulate(
    input: &OfzStrategyInput,
    p: &Prepared,
    loan: Option<&DatedLoanTerms>,
    kind: OfzStrategyKind,
) -> Result<OfzStrategyPath, CalculationError> {
    let zero = Decimal::ZERO;
    let share = Decimal::from(match kind {
        OfzStrategyKind::Prepay => 10_000,
        OfzStrategyKind::Mixed => input.mixed_share_bps,
        _ => 0,
    }) / Decimal::from(10_000);
    let auto_close = matches!(
        kind,
        OfzStrategyKind::AccumulateAndClose | OfzStrategyKind::Mixed
    );
    let mut inventory = Inventory::new(&p.issues, p.c, &p.opening)?;
    let mut dated = match (loan, p.loan_dates.as_deref()) {
        (Some(terms), Some(dates)) => Some(DatedMortgage::new(terms, dates)?),
        _ => None,
    };
    let (mut debt, mut carried_interest) = dated
        .as_ref()
        .map_or((p.principal, zero), DatedMortgage::balance);
    let mut cash = p.opening_cash;
    let mut reserve = p.reserve;
    let mut previous = input.start;
    let mut closed_month = (debt + carried_interest).is_zero().then_some(0);
    let mut first_shortfall = None;
    let mut rows = Vec::with_capacity(p.dates.len());
    for (index, &date) in p.dates.iter().enumerate() {
        let month = index as u32 + 1;
        inventory.next_month();
        let budget = p.changes.get(&month).copied().unwrap_or(p.budget);
        let mut receipts = inventory.receipts(previous, date, false);
        let coupons_before = credit_receipts(&mut cash, &receipts)?;
        let (due, interest) = if let Some(state) = dated.as_mut() {
            state.prepare(index)?
        } else {
            let interest = round_money(debt * p.rate);
            let obligation = debt + interest;
            let due = if month >= input.loan_months {
                obligation
            } else {
                p.payment.min(obligation)
            };
            (due, interest)
        };
        let from_budget = budget.min(due);
        let need = due - from_budget;
        let reserve_draw = reserve.min((need - cash).max(zero));
        reserve -= reserve_draw;
        cash += reserve_draw;
        let mut trades = if input.allow_forced_sale {
            inventory.sell(month, date, true, (need - cash).max(zero), &mut cash)
        } else {
            Vec::new()
        };
        let from_cash = cash.min(need);
        cash -= from_cash;
        let paid = from_budget + from_cash;
        let shortfall = due - paid;
        if let Some(state) = dated.as_mut() {
            state.settle(paid)?;
            (debt, carried_interest) = state.balance();
        } else {
            carried_interest = (interest - paid).max(zero);
            debt -= (paid - interest).max(zero);
        }
        let mut extra = zero;
        let mut coupon_prepayment = zero;
        let mut payoff = zero;
        if shortfall.is_zero() {
            // Same-day scheduled receipts are available only after the mandatory payment.
            let same_day = inventory.receipts(previous, date, true);
            let coupons_after = credit_receipts(&mut cash, &same_day)?;
            receipts.extend(same_day);
            let available = budget - from_budget;
            let balance = debt
                + if dated.is_some() {
                    carried_interest
                } else {
                    zero
                };
            extra = balance.min(round_money(available * share));
            if let Some(state) = dated.as_mut() {
                state.prepay(index, date, extra)?;
                (debt, carried_interest) = state.balance();
            } else {
                debt -= extra;
            }
            cash += available - extra;
            if kind == OfzStrategyKind::Mixed && input.mixed_coupons_to_loan {
                // Never use new external budget in place of already spent coupon cash.
                let coupon_cash = (coupons_before - from_cash).max(zero) + coupons_after;
                let balance = debt
                    + if dated.is_some() {
                        carried_interest
                    } else {
                        zero
                    };
                coupon_prepayment = balance.min(cash).min(coupon_cash);
                cash -= coupon_prepayment;
                if let Some(state) = dated.as_mut() {
                    state.prepay(index, date, coupon_prepayment)?;
                    (debt, carried_interest) = state.balance();
                } else {
                    debt -= coupon_prepayment;
                }
            }
            let balance = debt
                + if dated.is_some() {
                    carried_interest
                } else {
                    zero
                };
            if auto_close
                && balance > zero
                && cash + inventory.available_sale(month, date, false) >= balance
            {
                payoff = balance;
                let need = (payoff - cash).max(zero);
                trades.extend(inventory.sell(month, date, false, need, &mut cash));
                cash -= payoff;
                if let Some(state) = dated.as_mut() {
                    state.prepay(index, date, payoff)?;
                    (debt, carried_interest) = state.balance();
                } else {
                    debt = zero;
                }
            }
            if debt.is_zero() && (dated.is_none() || carried_interest.is_zero()) {
                closed_month.get_or_insert(month);
            }
            trades.extend(inventory.buy(month, date, &mut cash));
        } else {
            first_shortfall = Some(month);
        }
        let holdings = inventory.holdings(month, date, shortfall > zero);
        let market = holdings
            .iter()
            .try_fold(zero, |sum, h| h.market_value.map(|m| sum + m.amount));
        let liquid = cash + inventory.available_sale(month, date, shortfall > zero);
        let net = market.map(|v| v + cash + reserve - debt - carried_interest);
        for amount in [
            debt,
            carried_interest,
            interest,
            cash,
            reserve,
            liquid,
            market.unwrap_or(zero),
            net.unwrap_or(zero).abs(),
        ] {
            check_amount(amount, "результат стратегии")?;
        }
        for trade in &trades {
            check_amount(trade.cash_amount.amount, "сделка")?;
        }
        for holding in &holdings {
            check_amount(holding.remaining_nominal.amount, "остаток номинала")?;
        }
        rows.push(OfzStrategyRow {
            month,
            date,
            budget: p.money(budget),
            interest: p.money(interest),
            due: p.money(due),
            paid: p.money(paid),
            extra_payment: p.money(extra),
            coupon_prepayment: p.money(coupon_prepayment),
            payoff: p.money(payoff),
            reserve_draw: p.money(reserve_draw),
            debt: p.money(debt),
            unpaid_interest: p.money(carried_interest),
            cash: p.money(cash),
            reserve: p.money(reserve),
            shortfall: p.money(shortfall),
            market_value: market.map(|v| p.money(v)),
            liquidation_available: p.money(liquid),
            net_worth: net.map(|v| p.money(v)),
            receipts,
            trades,
            holdings,
        });
        if first_shortfall.is_some() {
            break;
        }
        previous = date;
    }
    Ok(OfzStrategyPath {
        strategy: kind,
        closed_month,
        first_shortfall,
        rows,
    })
}
