use std::collections::{BTreeMap, BTreeSet};

use chrono::{Datelike, NaiveDate};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_horizon, check_rate, round_money};
use crate::{CalculationError, Currency, LoanRateChange, Money};

use super::{FundingEventKind, FundingInput, FundingProjection, calculate_combined_financing};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FundingRateShock {
    pub contract_ids: Vec<String>,
    pub effective_on: NaiveDate,
    /// Add to the nominal percentage rate, including subsequent rate changes.
    pub increase_bps: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingRateStressCurrency {
    pub currency: Currency,
    pub baseline_remaining_payments: Money,
    pub stressed_remaining_payments: Money,
    pub payment_delta: Money,
    pub baseline_remaining_interest: Money,
    pub stressed_remaining_interest: Money,
    pub interest_delta: Money,
    pub baseline_peak_monthly_payment: Money,
    pub stressed_peak_monthly_payment: Money,
    pub baseline_last_payment: Option<NaiveDate>,
    pub stressed_last_payment: Option<NaiveDate>,
}

fn peak(projection: &FundingProjection, currency: Currency) -> Decimal {
    let mut months = BTreeMap::<(i32, u32), Decimal>::new();
    for row in projection.events.iter().filter(|row| {
        row.date > projection.as_of
            && row.cash.currency == currency
            && row.cash.amount.is_sign_negative()
    }) {
        *months
            .entry((row.date.year(), row.date.month()))
            .or_default() -= row.cash.amount;
    }
    months.into_values().max().unwrap_or_default()
}

/// Explicit persistent uplift for selected contractual rates. This is
/// sensitivity, not a forecast of the central bank or a floating-rate index.
pub fn calculate_funding_rate_stress(
    input: &FundingInput,
    shock: &FundingRateShock,
) -> Result<Vec<FundingRateStressCurrency>, CalculationError> {
    let baseline = calculate_combined_financing(input)?;
    let ids: BTreeSet<_> = shock.contract_ids.iter().map(String::as_str).collect();
    if ids.is_empty()
        || ids.len() != shock.contract_ids.len()
        || ids.len() > 32
        || !(1..=10_000).contains(&shock.increase_bps)
        || shock.effective_on <= input.as_of
    {
        return Err(CalculationError::InvalidTerms("стресс процентной ставки"));
    }
    let increase = Decimal::from(shock.increase_bps) / Decimal::ONE_HUNDRED;
    let mut next = input.clone();
    for id in &ids {
        let contract = next
            .contracts
            .iter_mut()
            .find(|row| row.id == *id)
            .ok_or(CalculationError::InvalidTerms("договор стресс-теста"))?;
        if shock.effective_on <= contract.terms.issued_on
            || !baseline.events.iter().any(|row| {
                row.contract_id == *id
                    && row.date >= shock.effective_on
                    && matches!(
                        row.kind,
                        FundingEventKind::RegularPayment | FundingEventKind::Prepayment
                    )
            })
        {
            return Err(CalculationError::InvalidDate(
                "стресс вне срока действия договора",
            ));
        }
        check_horizon(contract.terms.issued_on, shock.effective_on)?;
        let rate = contract
            .terms
            .rate_changes
            .iter()
            .filter(|row| row.effective_on <= shock.effective_on)
            .max_by_key(|row| row.effective_on)
            .map_or(contract.terms.annual_percent, |row| row.annual_percent);
        for row in &mut contract.terms.rate_changes {
            if row.effective_on >= shock.effective_on {
                row.annual_percent += increase;
                check_rate(row.annual_percent, 200, "стрессовая ставка")?;
            }
        }
        if !contract
            .terms
            .rate_changes
            .iter()
            .any(|row| row.effective_on == shock.effective_on)
        {
            let annual_percent = rate + increase;
            check_rate(annual_percent, 200, "стрессовая ставка")?;
            contract.terms.rate_changes.push(LoanRateChange {
                effective_on: shock.effective_on,
                annual_percent,
            });
        }
    }
    let stressed = calculate_combined_financing(&next)?;
    if !baseline
        .events
        .iter()
        .filter(|row| row.date < shock.effective_on)
        .eq(stressed
            .events
            .iter()
            .filter(|row| row.date < shock.effective_on))
        || baseline
            .contracts
            .iter()
            .zip(&stressed.contracts)
            .any(|(a, b)| {
                a.principal != b.principal
                    || a.accrued_interest != b.accrued_interest
                    || a.annual_percent != b.annual_percent
            })
    {
        return Err(CalculationError::InvalidTerms(
            "стресс изменяет предшествующий график",
        ));
    }
    Ok(baseline
        .totals
        .iter()
        .zip(&stressed.totals)
        .map(|(a, b)| {
            let money = |amount| Money::new(amount, a.currency);
            FundingRateStressCurrency {
                currency: a.currency,
                baseline_remaining_payments: a.remaining_payments,
                stressed_remaining_payments: b.remaining_payments,
                payment_delta: money(b.remaining_payments.amount - a.remaining_payments.amount),
                baseline_remaining_interest: a.remaining_interest,
                stressed_remaining_interest: b.remaining_interest,
                interest_delta: money(b.remaining_interest.amount - a.remaining_interest.amount),
                baseline_peak_monthly_payment: money(peak(&baseline, a.currency)),
                stressed_peak_monthly_payment: money(peak(&stressed, a.currency)),
                baseline_last_payment: a.last_payment,
                stressed_last_payment: b.last_payment,
            }
        })
        .collect())
}

#[derive(Clone, Debug, Serialize)]
pub struct FundingAssetStress {
    pub drop_bps: u32,
    pub value: Money,
    pub stressed_value: Money,
    pub bank_debt: Money,
    pub equity: Money,
    pub stressed_equity: Money,
    pub debt_to_value_percent: Option<Decimal>,
    pub stressed_debt_to_value_percent: Option<Decimal>,
}

/// Static sensitivity of selected same-date asset marks to a uniform
/// decline, not a margin call, liquidation rule or net-worth forecast.
pub fn calculate_funding_asset_stress(
    assets: &[Money],
    bank_debt: Money,
    drop_bps: u32,
) -> Result<FundingAssetStress, CalculationError> {
    let currency = bank_debt.currency;
    if assets.is_empty()
        || assets.len() > 32
        || drop_bps > 10_000
        || bank_debt.amount.is_sign_negative()
        || bank_debt.amount.normalize().scale() > 2
        || bank_debt.amount > Decimal::from(64_000_000_000_000_u64)
    {
        return Err(CalculationError::InvalidTerms("стресс стоимости активов"));
    }
    let fraction = Decimal::from(10_000 - drop_bps) / Decimal::from(10_000);
    let mut value = Decimal::ZERO;
    let mut stressed = Decimal::ZERO;
    for asset in assets {
        let amount = asset.checked(currency, "оценка актива")?;
        value += amount;
        stressed += round_money(amount * fraction);
    }
    let money = |amount| Money::new(amount, currency);
    let ratio = |amount: Decimal| {
        (!amount.is_zero()).then(|| (bank_debt.amount / amount * Decimal::ONE_HUNDRED).round_dp(4))
    };
    Ok(FundingAssetStress {
        drop_bps,
        value: money(value),
        stressed_value: money(stressed),
        bank_debt,
        equity: money(value - bank_debt.amount),
        stressed_equity: money(stressed - bank_debt.amount),
        debt_to_value_percent: ratio(value),
        stressed_debt_to_value_percent: ratio(stressed),
    })
}
