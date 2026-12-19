//! Exact reverse calculation for a fixed portfolio held until a regular
//! mortgage payment date. All hypothetical external funding is separate.
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::bond_mortgage::project_mortgage_invest;
use crate::money::{check_amount, check_horizon};
use crate::{
    BondIncomeHolding, BondMortgageInput, BondMortgageIssue, CalculationError, Currency,
    DatedLoanTerms, Money, OfzBudgetChange, OfzStrategyPath, dated_loan_schedule,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondTargetInput {
    pub loan: DatedLoanTerms,
    /// Target is the date of the nth remaining regular payment, after that payment.
    pub target_month: u32,
    /// Existing money, including the protected reserve.
    pub opening_cash: Money,
    pub reserve: Money,
    /// External money available each payment date, inclusive of the regular payment.
    pub monthly_budget: Money,
    pub holdings: Vec<BondIncomeHolding>,
    pub issues: Vec<BondMortgageIssue>,
}

#[derive(Clone, Debug, Serialize)]
pub struct TargetFunding {
    pub additional_initial_cash: Money,
    pub additional_monthly_cash: Money,
    pub additional_total_cash: Money,
    pub cash_at_target: Money,
    pub executable_sale: Money,
    pub payoff: Money,
    pub verified: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct BondTargetResult {
    pub as_of: NaiveDate,
    pub target_date: NaiveDate,
    pub target_month: u32,
    pub scheduled_payments: Money,
    pub monthly_budget: Money,
    pub opening_cash: Money,
    pub reserve: Money,
    pub opening_reserve_gap: Money,
    pub principal_at_target: Money,
    pub interest_at_target: Money,
    pub payoff: Money,
    pub executable_sale: Money,
    pub market_value: Option<Money>,
    /// Arithmetic balance if all earlier payments are made; not a valid path
    /// when first_deficit is present.
    pub conditional_cash_at_target: Money,
    pub conditional_payoff_gap: Money,
    pub first_deficit: Option<NaiveDate>,
    pub baseline_ready: bool,
    pub initial: TargetFunding,
    /// Absent if money for the opening reserve is already missing.
    pub monthly: Option<TargetFunding>,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

fn ceil_monthly(gap: Decimal, month: u32) -> Decimal {
    (gap * Decimal::ONE_HUNDRED / Decimal::from(month)).ceil() / Decimal::ONE_HUNDRED
}

struct Context {
    c: Currency,
    start: NaiveDate,
    reserve: Decimal,
    cash: Decimal,
    budget: Decimal,
    input: BondMortgageInput,
}

impl Context {
    fn money(&self, amount: Decimal) -> Money {
        Money::new(amount, self.c)
    }

    fn verify(
        &self,
        initial: Decimal,
        monthly: Decimal,
        target_date: NaiveDate,
        expected_payoff: Decimal,
        expected_sale: Decimal,
    ) -> Result<TargetFunding, CalculationError> {
        let total = initial + monthly * Decimal::from(self.input.horizon_months);
        check_amount(total, "дополнительный капитал")?;
        let opening = self.cash + initial - self.reserve;
        let budget = self.budget + monthly;
        check_amount(opening, "свободные деньги после резерва")?;
        check_amount(budget, "месячный бюджет")?;
        let mut trial = self.input.clone();
        trial.opening_cash = self.money(opening);
        trial.budget_changes = (1..=trial.horizon_months)
            .map(|month| OfzBudgetChange {
                month,
                budget: self.money(budget),
            })
            .collect();
        let path = project_mortgage_invest(&trial)?;
        let row = path
            .rows
            .last()
            .ok_or_else(|| invalid("проверка цели закрытия"))?;
        let payoff = row.debt.amount + row.unpaid_interest.amount;
        let sale = row.liquidation_available.amount - row.cash.amount;
        if path.first_shortfall.is_some()
            || row.date != target_date
            || payoff != expected_payoff
            || sale != expected_sale
            || row.liquidation_available.amount < payoff
            || !row.reserve_draw.amount.is_zero()
            || path.rows.iter().any(|row| !row.trades.is_empty())
        {
            return Err(invalid("расхождение прямой проверки цели"));
        }
        Ok(TargetFunding {
            additional_initial_cash: self.money(initial),
            additional_monthly_cash: self.money(monthly),
            additional_total_cash: self.money(total),
            cash_at_target: row.cash,
            executable_sale: self.money(sale),
            payoff: self.money(payoff),
            verified: true,
        })
    }
}

struct Requirement {
    initial: Decimal,
    monthly: Decimal,
    first_deficit: Option<NaiveDate>,
}

impl Requirement {
    fn observe(&mut self, gap: Decimal, month: u32, date: NaiveDate) {
        let gap = gap.max(Decimal::ZERO);
        if gap > Decimal::ZERO && self.first_deficit.is_none() {
            self.first_deficit = Some(date);
        }
        self.initial = self.initial.max(gap);
        self.monthly = self.monthly.max(ceil_monthly(gap, month));
    }
}

fn probe(input: &BondMortgageInput) -> Result<OfzStrategyPath, CalculationError> {
    let path = project_mortgage_invest(input)?;
    if path.first_shortfall.is_some()
        || path.rows.len() != input.horizon_months as usize
        || path.rows.iter().any(|row| !row.trades.is_empty())
    {
        return Err(invalid("прямой график цели закрытия"));
    }
    Ok(path)
}

pub fn solve_bond_target(mut input: BondTargetInput) -> Result<BondTargetResult, CalculationError> {
    let c = input.loan.principal.currency;
    let start = input.loan.as_of.unwrap_or(input.loan.issued_on);
    check_horizon(input.loan.issued_on, start)?;
    if c != Currency::Rub
        || !(1..=600).contains(&input.target_month)
        || input.issues.len() > 16
        || input.holdings.len() > 3_000
        || input
            .loan
            .prepayments
            .iter()
            .any(|event| event.date > start)
    {
        return Err(invalid("сценарий закрытия"));
    }
    let cash = input.opening_cash.checked(c, "начальные деньги")?;
    let reserve = input.reserve.checked(c, "резерв")?;
    let budget = input.monthly_budget.checked(c, "месячный бюджет")?;
    let money = |amount| Money::new(amount, c);
    let schedule = dated_loan_schedule(input.loan.clone())?;
    let payments: Vec<_> = schedule
        .payments
        .iter()
        .filter(|row| row.payment.date > start)
        .take(input.target_month as usize)
        .collect();
    if payments.len() != input.target_month as usize
        || payments
            .iter()
            .any(|row| row.accrual_through != row.payment.date)
    {
        return Err(invalid("цель должна совпадать с будущим платежом кредита"));
    }
    let target_date = payments.last().unwrap().payment.date;
    // The target is a fixed inventory, not a reinvestment strategy.
    // Preserve explicit target sale assumptions; disable all purchases.
    for issue in &mut input.issues {
        for quote in &mut issue.quotes {
            quote.buy_limit_lots = 0;
        }
    }
    let base = BondMortgageInput {
        loan: input.loan,
        horizon_months: input.target_month,
        extra_budget: money(Decimal::ZERO),
        opening_cash: money(Decimal::ZERO),
        reserve: money(Decimal::ZERO),
        mixed_share_bps: 0,
        allow_forced_sale: false,
        mixed_coupons_to_loan: false,
        budget_changes: payments
            .iter()
            .enumerate()
            .map(|(i, row)| OfzBudgetChange {
                month: i as u32 + 1,
                budget: row.payment.payment,
            })
            .collect(),
        holdings: input.holdings,
        issues: input.issues,
    };
    let path = probe(&base)?;
    let ctx = Context {
        c,
        start,
        reserve,
        cash,
        budget,
        input: base,
    };
    let reserve_gap = (reserve - cash).max(Decimal::ZERO);
    let mut requirement = Requirement {
        initial: reserve_gap,
        monthly: Decimal::ZERO,
        first_deficit: (!reserve_gap.is_zero()).then_some(start),
    };
    let mut balance = cash - reserve;
    let mut total_due = Decimal::ZERO;
    for row in &path.rows {
        let mut after = Decimal::ZERO;
        for receipt in &row.receipts {
            let net =
                receipt.coupon.amount + receipt.redemption.amount - receipt.withholding.amount;
            if receipt.date < row.date {
                balance += net;
            } else {
                after += net;
            }
        }
        total_due += row.due.amount;
        // External budget is available for this mandatory payment.
        // Same-day bond receipts only arrive after it.
        balance += budget - row.due.amount;
        requirement.observe(-balance, row.month, row.date);
        balance += after;
    }
    let last = path.rows.last().unwrap();
    let payoff = last.debt.amount + last.unpaid_interest.amount;
    let sale = last.liquidation_available.amount - last.cash.amount;
    let gap = (payoff - sale - balance).max(Decimal::ZERO);
    // Terminal liquidation takes place after all same-day receipts.
    requirement.initial = requirement.initial.max(gap);
    requirement.monthly = requirement
        .monthly
        .max(ceil_monthly(gap, input.target_month));
    let initial = ctx.verify(
        requirement.initial,
        Decimal::ZERO,
        target_date,
        payoff,
        sale,
    )?;
    let monthly = if reserve_gap.is_zero() {
        Some(ctx.verify(
            Decimal::ZERO,
            requirement.monthly,
            target_date,
            payoff,
            sale,
        )?)
    } else {
        None
    };
    check_amount(total_due, "платежи на горизонте")?;
    Ok(BondTargetResult {
        as_of: ctx.start,
        target_date,
        target_month: input.target_month,
        scheduled_payments: money(total_due),
        monthly_budget: input.monthly_budget,
        opening_cash: input.opening_cash,
        reserve: input.reserve,
        opening_reserve_gap: money(reserve_gap),
        principal_at_target: last.debt,
        interest_at_target: last.unpaid_interest,
        payoff: money(payoff),
        executable_sale: money(sale),
        market_value: last.market_value,
        conditional_cash_at_target: money(balance),
        conditional_payoff_gap: money(gap),
        first_deficit: requirement.first_deficit,
        baseline_ready: requirement.initial.is_zero(),
        initial,
        monthly,
    })
}
