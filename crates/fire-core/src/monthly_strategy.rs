//! Conditional monthly mortgage/portfolio model. It is not a bond-pricing engine.
use std::collections::BTreeMap;

use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::{Deserialize, Serialize};

use crate::loan::annuity;
use crate::money::{check_amount, check_rate, round_money};
use crate::{CalculationError, Currency, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MonthlyStrategyInput {
    pub principal: Money,
    pub loan_annual_percent: Decimal,
    pub loan_months: u32,
    pub horizon_months: u32,
    pub extra_budget: Money,
    pub portfolio_annual_percent: Decimal,
    pub mixed_share_bps: u32,
    pub opening_reserve: Money,
    #[serde(default)]
    pub liquidation_haircut_bps: u32,
    #[serde(default)]
    pub allow_forced_sale: bool,
    #[serde(default)]
    pub changes: Vec<MonthlyStrategyChange>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MonthlyStrategyChange {
    pub month: u32,
    /// Replaces the external budget in this month only.
    pub budget: Option<Money>,
    /// Changes the conditional effective annual return from this month onward.
    pub annual_percent: Option<Decimal>,
    /// Changes the haircut on gross portfolio market value from this month onward.
    pub haircut_bps: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MonthlyStrategyKind {
    Prepay,
    Invest,
    AccumulateAndClose,
    Mixed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MonthlyStrategyRow {
    pub month: u32,
    pub budget: Money,
    pub loan_interest: Money,
    pub portfolio_return: Money,
    pub scheduled_due: Money,
    pub scheduled_paid: Money,
    pub extra_payment: Money,
    pub portfolio_contribution: Money,
    pub reserve_draw: Money,
    pub sale_gross: Money,
    pub sale_net: Money,
    pub payoff_from_portfolio: Money,
    pub debt: Money,
    pub unpaid_interest: Money,
    pub portfolio: Money,
    pub reserve: Money,
    pub liquidation_value: Money,
    pub net_worth: Money,
    pub liquidation_net_worth: Money,
    pub shortfall: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MonthlyStrategyPath {
    pub strategy: MonthlyStrategyKind,
    pub closed_month: Option<u32>,
    pub first_reserve_draw: Option<u32>,
    pub first_shortfall: Option<u32>,
    pub rows: Vec<MonthlyStrategyRow>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MonthlyStrategyResult {
    pub calculation_version: &'static str,
    pub scheduled_payment: Money,
    pub normal_budget: Money,
    pub paths: Vec<MonthlyStrategyPath>,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

// Only the dimensionless effective-rate conversion uses floating point.
// All cash movements, sale proceeds and balances are rounded in Decimal.
fn monthly_factor(rate: Decimal) -> Result<Decimal, CalculationError> {
    if rate <= Decimal::from(-100) || rate > Decimal::ONE_HUNDRED || rate.normalize().scale() > 8 {
        return Err(invalid("чистая эффективная доходность"));
    }
    let annual = rate.to_f64().ok_or_else(|| invalid("доходность"))?;
    Decimal::from_f64_retain((1.0 + annual / 100.0).powf(1.0 / 12.0))
        .map(|x| x.round_dp(14))
        .ok_or_else(|| invalid("доходность"))
}

fn fraction(bps: u32) -> Decimal {
    Decimal::from(bps) / Decimal::from(10_000)
}

fn floor_cents(amount: Decimal) -> Decimal {
    (amount * Decimal::ONE_HUNDRED).floor() / Decimal::ONE_HUNDRED
}

fn liquidation_value(portfolio: Decimal, haircut: u32) -> Decimal {
    floor_cents(portfolio * (Decimal::ONE - fraction(haircut)))
}

// The sale removes the gross market value, not just the net proceeds.
// Fractional value is allowed here; an actual lot-based strategy is separate.
fn sell(portfolio: &mut Decimal, need: Decimal, haircut: u32) -> (Decimal, Decimal) {
    if need.is_zero() || haircut == 10_000 || portfolio.is_zero() {
        return (Decimal::ZERO, Decimal::ZERO);
    }
    let factor = Decimal::ONE - fraction(haircut);
    let gross =
        ((need / factor * Decimal::ONE_HUNDRED).ceil() / Decimal::ONE_HUNDRED).min(*portfolio);
    let net = floor_cents(gross * factor);
    *portfolio -= gross;
    (gross, net)
}

struct Prepared {
    currency: Currency,
    principal: Decimal,
    reserve: Decimal,
    payment: Decimal,
    normal_budget: Decimal,
    factor: Decimal,
    changes: BTreeMap<u32, MonthlyStrategyChange>,
}

impl Prepared {
    fn new(input: &MonthlyStrategyInput) -> Result<Self, CalculationError> {
        let c = input.principal.currency;
        let principal = input.principal.checked(c, "основной долг")?;
        let reserve = input.opening_reserve.checked(c, "резерв")?;
        let extra = input.extra_budget.checked(c, "дополнительный бюджет")?;
        check_rate(input.loan_annual_percent, 200, "ставка кредита")?;
        if !(1..=600).contains(&input.loan_months)
            || !(1..=600).contains(&input.horizon_months)
            || input.mixed_share_bps > 10_000
            || input.liquidation_haircut_bps > 10_000
        {
            return Err(invalid("срок, доля или дисконт"));
        }
        let factor = monthly_factor(input.portfolio_annual_percent)?;
        let payment = annuity(
            principal,
            std::iter::repeat_n(
                input.loan_annual_percent / Decimal::from(1200),
                input.loan_months as usize,
            ),
        );
        let normal_budget = payment + extra;
        check_amount(normal_budget, "месячный бюджет")?;
        if input.changes.len() > input.horizon_months as usize {
            return Err(CalculationError::TooManyEvents);
        }
        let mut changes = BTreeMap::new();
        for change in &input.changes {
            if !(1..=input.horizon_months).contains(&change.month)
                || change.haircut_bps.is_some_and(|x| x > 10_000)
                || (change.budget.is_none()
                    && change.annual_percent.is_none()
                    && change.haircut_bps.is_none())
            {
                return Err(invalid("изменение сценария"));
            }
            if let Some(budget) = change.budget {
                budget.checked(c, "месячный бюджет")?;
            }
            if let Some(rate) = change.annual_percent {
                monthly_factor(rate)?;
            }
            if changes.insert(change.month, change.clone()).is_some() {
                return Err(invalid("повтор месяца сценария"));
            }
        }
        Ok(Self {
            currency: c,
            principal,
            reserve,
            payment,
            normal_budget,
            factor,
            changes,
        })
    }

    fn money(&self, amount: Decimal) -> Money {
        Money::new(amount, self.currency)
    }
}

pub fn compare_monthly_strategies(
    input: &MonthlyStrategyInput,
) -> Result<MonthlyStrategyResult, CalculationError> {
    let p = Prepared::new(input)?;
    let paths = [
        MonthlyStrategyKind::Prepay,
        MonthlyStrategyKind::Invest,
        MonthlyStrategyKind::AccumulateAndClose,
        MonthlyStrategyKind::Mixed,
    ]
    .into_iter()
    .map(|strategy| simulate(input, &p, strategy))
    .collect::<Result<Vec<_>, _>>()?;
    Ok(MonthlyStrategyResult {
        calculation_version: "monthly-conditional-v1",
        scheduled_payment: p.money(p.payment),
        normal_budget: p.money(p.normal_budget),
        paths,
    })
}

fn simulate(
    input: &MonthlyStrategyInput,
    p: &Prepared,
    strategy: MonthlyStrategyKind,
) -> Result<MonthlyStrategyPath, CalculationError> {
    let share = fraction(match strategy {
        MonthlyStrategyKind::Prepay => 10_000,
        MonthlyStrategyKind::Mixed => input.mixed_share_bps,
        _ => 0,
    });
    let auto_close = matches!(
        strategy,
        MonthlyStrategyKind::AccumulateAndClose | MonthlyStrategyKind::Mixed
    );
    let zero = Decimal::ZERO;
    let mut debt = p.principal;
    let mut reserve = p.reserve;
    let mut portfolio = zero;
    let mut factor = p.factor;
    let mut haircut = input.liquidation_haircut_bps;
    let mut closed_month = debt.is_zero().then_some(0);
    let mut first_reserve_draw = None;
    let mut first_shortfall = None;
    let mut rows = Vec::with_capacity(input.horizon_months as usize);
    for month in 1..=input.horizon_months {
        let mut budget = p.normal_budget;
        if let Some(change) = p.changes.get(&month) {
            if let Some(value) = change.budget {
                budget = value.amount;
            }
            if let Some(rate) = change.annual_percent {
                factor = monthly_factor(rate)?;
            }
            if let Some(value) = change.haircut_bps {
                haircut = value;
            }
        }
        let growth = round_money(portfolio * factor) - portfolio;
        portfolio += growth;
        check_amount(portfolio, "стоимость портфеля")?;
        let interest = round_money(debt * input.loan_annual_percent / Decimal::from(1200));
        let obligation = debt + interest;
        let due = if month >= input.loan_months {
            obligation
        } else {
            p.payment.min(obligation)
        };
        let from_budget = budget.min(due);
        let reserve_draw = reserve.min(due - from_budget);
        reserve -= reserve_draw;
        if reserve_draw > zero {
            first_reserve_draw.get_or_insert(month);
        }
        let shortage = due - from_budget - reserve_draw;
        let (mut sale_gross, mut sale_net) = if input.allow_forced_sale {
            sell(&mut portfolio, shortage, haircut)
        } else {
            (zero, zero)
        };
        let paid = from_budget + reserve_draw + sale_net;
        let shortfall = due - paid;
        let unpaid_interest = (interest - paid).max(zero);
        debt -= (paid - interest).max(zero);
        let available = budget - from_budget;
        let mut extra = zero;
        let mut contribution = zero;
        let mut payoff = zero;
        if shortfall.is_zero() {
            // Reserve is for obligations only; unused budget belongs to the same household.
            extra = debt.min(round_money(available * share));
            debt -= extra;
            contribution = available - extra;
            portfolio += contribution;
            check_amount(portfolio, "стоимость портфеля")?;
            if auto_close && debt > zero && liquidation_value(portfolio, haircut) >= debt {
                let (gross, net) = sell(&mut portfolio, debt, haircut);
                payoff = net;
                debt -= net;
                sale_gross += gross;
                sale_net += net;
            }
            if debt.is_zero() {
                closed_month.get_or_insert(month);
            }
        } else {
            // Stop at the first missed obligation: no invented refinancing or arrears rules.
            first_shortfall = Some(month);
        }
        let liquidation = liquidation_value(portfolio, haircut);
        let net = reserve + portfolio - debt - unpaid_interest;
        let liquidation_net = reserve + liquidation - debt - unpaid_interest;
        for amount in [
            debt,
            interest,
            portfolio,
            reserve,
            net.abs(),
            liquidation_net.abs(),
        ] {
            check_amount(amount, "результат сценария")?;
        }
        rows.push(MonthlyStrategyRow {
            month,
            budget: p.money(budget),
            loan_interest: p.money(interest),
            portfolio_return: p.money(growth),
            scheduled_due: p.money(due),
            scheduled_paid: p.money(paid),
            extra_payment: p.money(extra),
            portfolio_contribution: p.money(contribution),
            reserve_draw: p.money(reserve_draw),
            sale_gross: p.money(sale_gross),
            sale_net: p.money(sale_net),
            payoff_from_portfolio: p.money(payoff),
            debt: p.money(debt),
            unpaid_interest: p.money(unpaid_interest),
            portfolio: p.money(portfolio),
            reserve: p.money(reserve),
            liquidation_value: p.money(liquidation),
            net_worth: p.money(net),
            liquidation_net_worth: p.money(liquidation_net),
            shortfall: p.money(shortfall),
        });
        if first_shortfall.is_some() {
            break;
        }
    }
    Ok(MonthlyStrategyPath {
        strategy,
        closed_month,
        first_reserve_draw,
        first_shortfall,
        rows,
    })
}
