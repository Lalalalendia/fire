use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FundingRateStatus {
    Unique,
    NoRoot,
    NonConventional,
    OutsideSupportedRange,
    IncompleteHistory,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct FundingRate {
    pub status: FundingRateStatus,
    /// ACT/365 annual effective percent, not a statutory APR or a loan tariff.
    pub annual_percent: Option<f64>,
}

impl FundingRate {
    pub(super) fn unavailable(status: FundingRateStatus) -> Self {
        Self {
            status,
            annual_percent: None,
        }
    }
}

/// Solve only cash flows with one positive-to-negative sign change after
/// same-day netting. Their discounted positive/negative ratio is strictly
/// increasing in log(1+r), so the root is unique. Other patterns may have
/// multiple or no roots; do not select an arbitrary one.
pub(super) fn effective_rate(flows: &BTreeMap<NaiveDate, Decimal>) -> FundingRate {
    use FundingRateStatus::*;
    let Some((&start, _)) = flows.first_key_value() else {
        return FundingRate::unavailable(NoRoot);
    };
    let mut positive = Vec::new();
    let mut negative = Vec::new();
    let mut outflow_seen = false;
    for (&date, amount) in flows {
        if amount.is_zero() {
            continue;
        }
        let Some(value) = amount.abs().to_f64() else {
            return FundingRate::unavailable(OutsideSupportedRange);
        };
        let term = (value.ln(), (date - start).num_days() as f64 / 365.0);
        if amount.is_sign_positive() {
            if outflow_seen {
                return FundingRate::unavailable(NonConventional);
            }
            positive.push(term);
        } else {
            outflow_seen = true;
            negative.push(term);
        }
    }
    if positive.is_empty() || negative.is_empty() {
        return FundingRate::unavailable(NoRoot);
    }
    // Log-sum-exp avoids overflow/underflow even for 50-year schedules.
    let log_pv = |rows: &[(f64, f64)], x: f64| {
        let max = rows
            .iter()
            .map(|(log, years)| log - years * x)
            .fold(f64::NEG_INFINITY, f64::max);
        max + rows
            .iter()
            .map(|(log, years)| (log - years * x - max).exp())
            .sum::<f64>()
            .ln()
    };
    let difference = |x| log_pv(&positive, x) - log_pv(&negative, x);
    let mut low = -16.0;
    let mut high = 16.0;
    if difference(low) > 0.0 || difference(high) < 0.0 {
        return FundingRate::unavailable(OutsideSupportedRange);
    }
    for _ in 0..96 {
        let mid = (low + high) / 2.0;
        if difference(mid) < 0.0 {
            low = mid;
        } else {
            high = mid;
        }
    }
    FundingRate {
        status: Unique,
        annual_percent: Some(((low + high) / 2.0).exp_m1() * 100.0),
    }
}
