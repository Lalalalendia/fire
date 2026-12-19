//! Converts user bond conditions and confirmed opening inventory into the shared
//! strategy engine. Prices and withholding assumptions are always explicit.
use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::{Deserialize, Serialize};

use crate::ofz_inventory::OpeningHolding;
use crate::ofz_strategy::{compare_with_opening, project_invest_with_opening};
use crate::{
    BondDefinition, BondIncomeHolding, BondScheduleRequest, CalculationError, Currency,
    DatedLoanTerms, Money, OfzBudgetChange, OfzFlow, OfzIssue, OfzQuote, OfzStrategyInput,
    OfzStrategyPath, OfzStrategyResult, build_bond_schedule,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BondMortgageWithholding {
    BeforeTax,
    Explicit {
        per_payment: BTreeMap<NaiveDate, Money>,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondMortgageIssue {
    pub instrument: String,
    pub definition: BondDefinition,
    #[serde(default)]
    pub quotes: Vec<OfzQuote>,
    pub withholding: BondMortgageWithholding,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondMortgageInput {
    /// Contract at issued_on; as_of selects the scenario start. Prepayments
    /// at or before as_of are assumed settled; future prepayments are rejected.
    pub loan: DatedLoanTerms,
    pub horizon_months: u32,
    pub extra_budget: Money,
    pub opening_cash: Money,
    /// Separate emergency reserve, not included in opening_cash.
    pub reserve: Money,
    pub mixed_share_bps: u32,
    #[serde(default)]
    pub allow_forced_sale: bool,
    #[serde(default)]
    pub mixed_coupons_to_loan: bool,
    #[serde(default)]
    pub budget_changes: Vec<OfzBudgetChange>,
    pub holdings: Vec<BondIncomeHolding>,
    pub issues: Vec<BondMortgageIssue>,
}

fn invalid(field: &'static str) -> CalculationError {
    CalculationError::InvalidTerms(field)
}

pub fn compare_bond_mortgage(
    input: BondMortgageInput,
) -> Result<OfzStrategyResult, CalculationError> {
    let (strategy, opening) = prepare_mortgage(&input)?;
    compare_with_opening(&strategy, Some(&input.loan), input.opening_cash, &opening)
}

pub(crate) fn project_mortgage_invest(
    input: &BondMortgageInput,
) -> Result<OfzStrategyPath, CalculationError> {
    let (strategy, opening) = prepare_mortgage(input)?;
    project_invest_with_opening(&strategy, &input.loan, input.opening_cash, &opening)
}

fn prepare_mortgage(
    input: &BondMortgageInput,
) -> Result<(OfzStrategyInput, Vec<OpeningHolding>), CalculationError> {
    let start = input.loan.as_of.unwrap_or(input.loan.issued_on);
    let c = input.loan.principal.currency;
    crate::money::check_horizon(input.loan.issued_on, start)?;
    if input
        .loan
        .prepayments
        .iter()
        .any(|event| event.date > start)
    {
        return Err(invalid("будущий досрочный взнос"));
    }
    if input.issues.len() > 16 || input.holdings.len() > 3_000 {
        return Err(CalculationError::TooManyEvents);
    }
    let issues = resolve_issues(&input.issues, start, c)?;
    let seen: BTreeSet<_> = issues.iter().map(|issue| issue.id.as_str()).collect();
    let mut holdings = BTreeMap::<String, u64>::new();
    for row in &input.holdings {
        if row.currency != c || !row.quantity.fract().is_zero() {
            return Err(invalid("валюта и целое количество начальной позиции"));
        }
        let units = row
            .quantity
            .to_u64()
            .ok_or_else(|| invalid("начальная позиция"))?;
        if units == 0 {
            continue;
        }
        if !seen.contains(row.instrument.as_str()) {
            return Err(invalid("начальная позиция без выпуска"));
        }
        let total = holdings.entry(row.instrument.clone()).or_default();
        *total = total
            .checked_add(units)
            .ok_or(CalculationError::TooManyEvents)?;
    }
    let opening: Vec<_> = holdings
        .into_iter()
        .map(|(issue, units)| OpeningHolding { issue, units })
        .collect();
    let strategy = OfzStrategyInput {
        start,
        principal: input.loan.principal,
        annual_percent: input.loan.annual_percent,
        loan_months: input.loan.months,
        horizon_months: input.horizon_months,
        extra_budget: input.extra_budget,
        reserve: input.reserve,
        mixed_share_bps: input.mixed_share_bps,
        allow_forced_sale: input.allow_forced_sale,
        mixed_coupons_to_loan: input.mixed_coupons_to_loan,
        issues,
        budget_changes: input.budget_changes.clone(),
    };
    Ok((strategy, opening))
}

pub(crate) fn resolve_issues(
    rows: &[BondMortgageIssue],
    start: NaiveDate,
    c: Currency,
) -> Result<Vec<OfzIssue>, CalculationError> {
    let mut seen = BTreeSet::new();
    let mut issues = Vec::new();
    for row in rows {
        if !seen.insert(row.instrument.clone()) {
            return Err(invalid("повтор выпуска"));
        }
        let lot_size = row.definition.lot_size;
        let schedule = build_bond_schedule(&BondScheduleRequest {
            definition: row.definition.clone(),
            as_of: start,
        })?;
        let nominal = schedule
            .current_nominal
            .filter(|m| m.currency == c && m.amount > Decimal::ZERO)
            .ok_or_else(|| invalid("неизвестный или погашенный номинал"))?;
        if !schedule.complete {
            return Err(invalid("неполный график облигации"));
        }
        let mut explicit = match row.withholding.clone() {
            BondMortgageWithholding::BeforeTax => None,
            BondMortgageWithholding::Explicit { per_payment } => Some(per_payment),
        };
        let mut flows = Vec::new();
        for p in schedule.payments {
            let coupon = p
                .amounts
                .coupon_per_unit
                .ok_or_else(|| invalid("неизвестный купон"))?;
            let redemption = p
                .amounts
                .redemption_per_unit
                .ok_or_else(|| invalid("неизвестное погашение"))?;
            if coupon.amount.is_zero() && redemption.amount.is_zero() {
                continue;
            }
            let withholding = if let Some(payments) = explicit.as_mut() {
                payments
                    .remove(&p.date)
                    .ok_or_else(|| invalid("неизвестное удержание"))?
            } else {
                Money::new(Decimal::ZERO, c)
            };
            flows.push(OfzFlow {
                date: p.date,
                coupon_per_unit: coupon,
                redemption_per_unit: redemption,
                withholding_per_unit: withholding,
            });
        }
        if explicit.is_some_and(|payments| !payments.is_empty()) {
            return Err(invalid("лишняя дата удержания"));
        }
        issues.push(OfzIssue {
            id: row.instrument.clone(),
            nominal,
            lot_size,
            flows,
            quotes: row.quotes.clone(),
        });
    }
    Ok(issues)
}
