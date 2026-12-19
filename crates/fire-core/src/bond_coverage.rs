//! Fixed-basket inverse cash-flow calculation. No invented instruments,
//! market prices, reinvestment, or future trades.
mod comparison;
mod evaluation;

pub use comparison::{BondCoverageComparison, compare_bond_coverage};

use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::{Deserialize, Serialize};

use crate::bond_mortgage::resolve_issues;
use crate::money::{check_amount, check_horizon, round_money};
use crate::ofz_inventory::prepare_issues;
use crate::{
    BondIncomeHolding, BondMortgageInput, BondMortgageIssue, CalculationError, Currency,
    DatedLoanTerms, Money, OfzBudgetChange, OfzIssue, OfzStrategyKind, compare_bond_mortgage,
    dated_loan_schedule,
};

use evaluation::{Day, Evaluation, add_flows, evaluate, minimum_steps};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BondCoverageGoal {
    CouponTotal,
    Timely,
    Both,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct BondCoveragePrice {
    /// Absolute price per security, excluding accrued coupon.
    pub clean_per_unit: Money,
    pub accrued_per_unit: Money,
    /// Fixed commission on the complete initial order of this issue.
    pub commission: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondCoverageCandidate {
    pub instrument: String,
    /// Whole trading lots in one step of the user-selected basket.
    pub lots_per_step: u32,
    pub max_lots: u32,
    pub price: Option<BondCoveragePrice>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondCoverageInput {
    pub loan: DatedLoanTerms,
    pub horizon_months: u32,
    pub coverage_bps: u32,
    pub goal: BondCoverageGoal,
    /// Existing cash, including the reserve that must remain untouched.
    pub opening_cash: Money,
    pub reserve: Money,
    #[serde(default)]
    pub include_redemption_for_timing: bool,
    pub holdings: Vec<BondIncomeHolding>,
    pub issues: Vec<BondMortgageIssue>,
    #[serde(default)]
    pub basket: Vec<BondCoverageCandidate>,
    /// Separate external capital for the initial purchase; not opening_cash.
    pub purchase_budget: Option<Money>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CoveragePurchase {
    pub instrument: String,
    pub lots: u32,
    pub quantity: u32,
    pub cost: Option<Money>,
}

#[derive(Clone, Debug, Serialize)]
pub struct BondCoverageResult {
    pub as_of: NaiveDate,
    pub through: NaiveDate,
    pub total_mortgage_payments: Money,
    pub target_coupon_total: Money,
    pub required_steps: Option<u64>,
    pub available_steps: u32,
    pub selected_steps: u32,
    pub status: &'static str,
    pub impossible_date: Option<NaiveDate>,
    pub purchases: Vec<CoveragePurchase>,
    pub purchase_cost: Option<Money>,
    pub budget_remaining: Option<Money>,
    pub before: Evaluation,
    pub after: Evaluation,
    /// Independent full-cash verification via the existing invest path,
    /// which also receives returned nominal even in coupon-only mode.
    pub direct_full_cash_verified: Option<bool>,
    pub direct_first_shortfall: Option<u32>,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

struct Order<'a> {
    candidate: &'a BondCoverageCandidate,
    issue: &'a OfzIssue,
}

impl Order<'_> {
    fn units(&self, steps: u32) -> u32 {
        steps * self.candidate.lots_per_step * self.issue.lot_size
    }

    fn cost(&self, steps: u32) -> Option<Decimal> {
        if steps == 0 {
            return Some(Decimal::ZERO);
        }
        let price = self.candidate.price?;
        Some(
            (price.clean_per_unit.amount + price.accrued_per_unit.amount)
                * Decimal::from(self.units(steps))
                + price.commission.amount,
        )
    }
}

fn total_cost(orders: &[Order<'_>], steps: u32) -> Option<Decimal> {
    orders
        .iter()
        .try_fold(Decimal::ZERO, |sum, order| Some(sum + order.cost(steps)?))
}

fn units_by_issue(
    input: &BondCoverageInput,
    issues: &[OfzIssue],
    c: Currency,
) -> Result<BTreeMap<String, u64>, CalculationError> {
    if input.holdings.len() > 3_000 {
        return Err(CalculationError::TooManyEvents);
    }
    let mut units = BTreeMap::<String, u64>::new();
    for row in &input.holdings {
        if row.currency != c || !row.quantity.fract().is_zero() || row.quantity.is_sign_negative() {
            return Err(invalid("целое количество рублёвых облигаций"));
        }
        let issue = issues
            .iter()
            .find(|issue| issue.id == row.instrument)
            .ok_or_else(|| invalid("позиция без выпуска"))?;
        let amount = row
            .quantity
            .to_u64()
            .ok_or_else(|| invalid("начальная позиция"))?;
        let total = units.entry(row.instrument.clone()).or_default();
        *total = total
            .checked_add(amount)
            .ok_or(CalculationError::TooManyEvents)?;
        if *total > u64::from(issue.lot_size) * 1_000_000 {
            return Err(invalid("количество начальных облигаций"));
        }
    }
    Ok(units)
}

fn orders<'a>(
    input: &'a BondCoverageInput,
    issues: &'a [OfzIssue],
    units: &BTreeMap<String, u64>,
    c: Currency,
) -> Result<(Vec<Order<'a>>, u32), CalculationError> {
    let mut seen = BTreeSet::new();
    let mut orders = Vec::new();
    let mut cap = if input.basket.is_empty() {
        0
    } else {
        1_000_000
    };
    for candidate in &input.basket {
        let issue = issues
            .iter()
            .find(|issue| issue.id == candidate.instrument)
            .ok_or_else(|| invalid("кандидат без выпуска"))?;
        if !seen.insert(candidate.instrument.as_str())
            || candidate.lots_per_step == 0
            || candidate.lots_per_step > 1_000_000 / issue.lot_size
            || candidate.max_lots > 1_000_000
        {
            return Err(invalid("целые лоты корзины"));
        }
        if let Some(price) = candidate.price {
            let clean = price.clean_per_unit.checked(c, "цена")?;
            let accrued = price.accrued_per_unit.checked(c, "НКД")?;
            price.commission.checked(c, "комиссия")?;
            if (clean + accrued).is_zero() {
                return Err(invalid("цена покупки"));
            }
        }
        let current = units.get(&issue.id).copied().unwrap_or_default();
        let free_lots =
            (u64::from(issue.lot_size) * 1_000_000 - current) / u64::from(issue.lot_size);
        let max_lots = candidate
            .max_lots
            .min(1_000_000 / issue.lot_size)
            .min(free_lots as u32);
        cap = cap.min(max_lots / candidate.lots_per_step);
        orders.push(Order { candidate, issue });
    }
    Ok((orders, cap))
}

pub fn solve_bond_coverage(
    input: BondCoverageInput,
) -> Result<BondCoverageResult, CalculationError> {
    let c = input.loan.principal.currency;
    let start = input.loan.as_of.unwrap_or(input.loan.issued_on);
    check_horizon(input.loan.issued_on, start)?;
    if c != Currency::Rub
        || !(1..=600).contains(&input.horizon_months)
        || input.coverage_bps > 10_000
        || input.issues.len() > 16
        || input.basket.len() > 16
        || input
            .loan
            .prepayments
            .iter()
            .any(|event| event.date > start)
        || input.issues.iter().any(|issue| !issue.quotes.is_empty())
    {
        return Err(invalid("фиксированный сценарий покрытия"));
    }
    let cash = input.opening_cash.checked(c, "начальные деньги")?;
    let reserve = input.reserve.checked(c, "резерв")?;
    let budget = input
        .purchase_budget
        .map(|value| value.checked(c, "бюджет покупки"))
        .transpose()?;
    let loan = dated_loan_schedule(input.loan.clone())?;
    let payments: Vec<_> = loan
        .payments
        .iter()
        .filter(|row| row.payment.date > start)
        .take(input.horizon_months as usize)
        .collect();
    if payments.is_empty() {
        return Err(invalid("нет будущих платежей кредита"));
    }
    if payments
        .iter()
        .any(|row| row.accrual_through != row.payment.date)
    {
        return Err(invalid("раздельные даты начисления и списания"));
    }
    let dates: Vec<_> = payments.iter().map(|row| row.payment.date).collect();
    let through = *dates.last().unwrap();
    let issues = resolve_issues(&input.issues, start, c)?;
    prepare_issues(&issues, c, &dates, start)?;
    let units = units_by_issue(&input, &issues, c)?;
    let (orders, availability) = orders(&input, &issues, &units, c)?;
    let share = Decimal::from(input.coverage_bps) / Decimal::from(10_000);
    let mut total_due = Decimal::ZERO;
    let mut days = BTreeMap::<NaiveDate, Day>::new();
    let mut budgets = Vec::new();
    for (index, row) in payments.iter().enumerate() {
        let due = row.payment.payment.amount;
        total_due += due;
        let target = round_money(due * share);
        days.entry(row.payment.date).or_default().due += target;
        budgets.push(OfzBudgetChange {
            month: index as u32 + 1,
            budget: Money::new(due - target, c),
        });
    }
    let target_total = round_money(total_due * share);
    check_amount(total_due, "платежи на горизонте")?;
    for issue in &issues {
        let quantity = units.get(&issue.id).copied().unwrap_or_default();
        add_flows(&mut days, issue, quantity, through, false);
    }
    for order in &orders {
        add_flows(
            &mut days,
            order.issue,
            u64::from(order.units(1)),
            through,
            true,
        );
    }
    let assumptions = evaluation::Assumptions {
        start,
        c,
        cash,
        reserve,
        target_total,
        include_redemption: input.include_redemption_for_timing,
        goal: input.goal,
    };
    let (required_steps, impossible_date) = minimum_steps(&days, &assumptions);
    let before = evaluate(&days, &assumptions, 0)?;
    let priced = orders.iter().all(|order| order.candidate.price.is_some());
    let mut cap = availability;
    if let Some(budget) = budget {
        if priced {
            let mut low = 0;
            let mut high = cap;
            while low < high {
                let mid = low + (high - low).div_ceil(2);
                if total_cost(&orders, mid).unwrap() <= budget {
                    low = mid;
                } else {
                    high = mid - 1;
                }
            }
            cap = low;
        } else {
            // Do not claim that an unpriced purchase fits a monetary budget.
            cap = 0;
        }
    }
    let steps = required_steps.map_or(
        if budget.is_some() && priced { cap } else { 0 },
        |required| required.min(u64::from(cap)) as u32,
    );
    let after = evaluate(&days, &assumptions, steps)?;
    let status = if before.goal_met {
        "already_met"
    } else if after.goal_met {
        "goal_met"
    } else if budget.is_some() && !priced {
        "unknown_price_for_budget"
    } else if required_steps.is_none() {
        "unreachable_in_basket"
    } else {
        "limited"
    };
    let cost = total_cost(&orders, steps);
    if let Some(value) = cost {
        check_amount(value, "стоимость корзины")?;
    }
    let money = |v| Money::new(v, c);
    let purchases: Vec<_> = orders
        .iter()
        .filter(|_| steps != 0)
        .map(|order| CoveragePurchase {
            instrument: order.issue.id.clone(),
            lots: steps * order.candidate.lots_per_step,
            quantity: order.units(steps),
            cost: order.cost(steps).map(money),
        })
        .collect();
    let (verified, shortfall) = if cash >= reserve {
        let mut final_units = units;
        for row in &purchases {
            *final_units.entry(row.instrument.clone()).or_default() += u64::from(row.quantity);
        }
        let final_holdings = final_units
            .into_iter()
            .map(|(instrument, quantity)| BondIncomeHolding {
                instrument,
                currency: c,
                quantity: Decimal::from(quantity),
            })
            .collect();
        let direct = compare_bond_mortgage(BondMortgageInput {
            loan: input.loan,
            horizon_months: payments.len() as u32,
            extra_budget: money(Decimal::ZERO),
            opening_cash: money(cash - reserve),
            reserve: money(Decimal::ZERO),
            mixed_share_bps: 0,
            allow_forced_sale: false,
            mixed_coupons_to_loan: false,
            budget_changes: budgets,
            holdings: final_holdings,
            issues: input.issues,
        })?;
        let path = direct
            .paths
            .iter()
            .find(|row| row.strategy == OfzStrategyKind::Invest)
            .ok_or_else(|| invalid("прямой расчёт покрытия"))?;
        if after.timing_met && path.first_shortfall.is_some() {
            return Err(invalid("расхождение прямого расчёта покрытия"));
        }
        (Some(path.first_shortfall.is_none()), path.first_shortfall)
    } else {
        (None, None)
    };
    Ok(BondCoverageResult {
        as_of: start,
        through,
        total_mortgage_payments: money(total_due),
        target_coupon_total: money(target_total),
        required_steps,
        available_steps: cap,
        selected_steps: steps,
        status,
        impossible_date,
        purchases,
        purchase_cost: cost.map(money),
        budget_remaining: budget.zip(cost).map(|(budget, cost)| money(budget - cost)),
        before,
        after,
        direct_full_cash_verified: verified,
        direct_first_shortfall: shortfall,
    })
}
