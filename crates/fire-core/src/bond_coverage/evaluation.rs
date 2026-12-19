use std::collections::BTreeMap;

use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::Serialize;

use super::BondCoverageGoal;
use crate::money::check_amount;
use crate::{CalculationError, CashEvent, Currency, Flow, Forecast, Money, OfzIssue, forecast};

#[derive(Default)]
pub(super) struct Day {
    pub due: Decimal,
    coupon: Decimal,
    redemption: Decimal,
    step_coupon: Decimal,
    step_redemption: Decimal,
}

pub(super) struct Assumptions {
    pub start: NaiveDate,
    pub c: Currency,
    pub cash: Decimal,
    pub reserve: Decimal,
    pub target_total: Decimal,
    pub include_redemption: bool,
    pub goal: BondCoverageGoal,
}

#[derive(Clone, Debug, Serialize)]
pub struct Evaluation {
    pub net_coupon: Money,
    pub net_redemption: Money,
    pub coupon_gap: Money,
    pub additional_cash_required: Money,
    pub coupon_total_met: bool,
    pub timing_met: bool,
    pub goal_met: bool,
    pub first_deficit: Option<NaiveDate>,
    pub calendar: Forecast,
}

pub(super) fn add_flows(
    days: &mut BTreeMap<NaiveDate, Day>,
    issue: &OfzIssue,
    quantity: u64,
    through: NaiveDate,
    step: bool,
) {
    if quantity == 0 {
        return;
    }
    let n = Decimal::from(quantity);
    for flow in issue.flows.iter().filter(|flow| flow.date <= through) {
        let withholding = flow.withholding_per_unit.amount;
        let coupon = flow.coupon_per_unit.amount;
        let net_coupon = (coupon - withholding).max(Decimal::ZERO) * n;
        let net_redemption =
            (flow.redemption_per_unit.amount - (withholding - coupon).max(Decimal::ZERO)) * n;
        let day = days.entry(flow.date).or_default();
        if step {
            day.step_coupon += net_coupon;
            day.step_redemption += net_redemption;
        } else {
            day.coupon += net_coupon;
            day.redemption += net_redemption;
        }
    }
}

/// Nonnegative incoming flows make the fixed-basket constraints monotonic.
/// All payments precede incoming funds on the same day.
pub(super) fn minimum_steps(
    days: &BTreeMap<NaiveDate, Day>,
    a: &Assumptions,
) -> (Option<u64>, Option<NaiveDate>) {
    let zero = Decimal::ZERO;
    let coupon_goal = matches!(
        a.goal,
        BondCoverageGoal::CouponTotal | BondCoverageGoal::Both
    );
    let time_goal = matches!(a.goal, BondCoverageGoal::Timely | BondCoverageGoal::Both);
    let mut required = 0;
    let needed = |gap: Decimal, incoming: Decimal| {
        if gap <= zero {
            Some(0)
        } else if incoming > zero {
            (gap / incoming).ceil().to_u64()
        } else {
            None
        }
    };
    if coupon_goal {
        let coupon: Decimal = days.values().map(|day| day.coupon).sum();
        let step: Decimal = days.values().map(|day| day.step_coupon).sum();
        let Some(count) = needed(a.target_total - coupon, step) else {
            return (None, None);
        };
        required = count;
    }
    if time_goal {
        let mut cash = a.cash;
        let mut step = zero;
        if cash < a.reserve {
            return (None, Some(a.start));
        }
        for (&date, day) in days {
            cash -= day.due;
            let Some(count) = needed(a.reserve - cash, step) else {
                return (None, Some(date));
            };
            required = required.max(count);
            cash += day.coupon;
            step += day.step_coupon;
            if a.include_redemption {
                cash += day.redemption;
                step += day.step_redemption;
            }
        }
    }
    (Some(required), None)
}

pub(super) fn evaluate(
    days: &BTreeMap<NaiveDate, Day>,
    a: &Assumptions,
    steps: u32,
) -> Result<Evaluation, CalculationError> {
    let n = Decimal::from(steps);
    let money = |v| Money::new(v, a.c);
    let mut events = Vec::new();
    let mut coupon_total = Decimal::ZERO;
    let mut redemption_total = Decimal::ZERO;
    for (&date, day) in days {
        let coupon = day.coupon + n * day.step_coupon;
        let redemption = day.redemption + n * day.step_redemption;
        coupon_total += coupon;
        redemption_total += redemption;
        for (amount, direction, label) in [
            (day.due, Flow::Out, "Целевая доля платежа"),
            (coupon, Flow::In, "Чистый купон"),
            (
                if a.include_redemption {
                    redemption
                } else {
                    Decimal::ZERO
                },
                Flow::In,
                "Возврат номинала",
            ),
        ] {
            if !amount.is_zero() {
                events.push(CashEvent {
                    date,
                    direction,
                    amount: money(amount),
                    label: label.into(),
                });
            }
        }
    }
    check_amount(coupon_total, "чистые купоны")?;
    check_amount(redemption_total, "возврат номинала")?;
    let calendar = forecast(&[money(a.cash)], &[money(a.reserve)], &events)?;
    let lowest = calendar.minimum[&a.c].amount;
    let deficit = (a.reserve - lowest).max(Decimal::ZERO);
    let coupon_gap = (a.target_total - coupon_total).max(Decimal::ZERO);
    let timing_met = deficit.is_zero();
    let coupon_total_met = coupon_gap.is_zero();
    let goal_met = match a.goal {
        BondCoverageGoal::CouponTotal => coupon_total_met,
        BondCoverageGoal::Timely => timing_met,
        BondCoverageGoal::Both => timing_met && coupon_total_met,
    };
    Ok(Evaluation {
        net_coupon: money(coupon_total),
        net_redemption: money(redemption_total),
        coupon_gap: money(coupon_gap),
        additional_cash_required: money(deficit),
        coupon_total_met,
        timing_met,
        goal_met,
        first_deficit: if a.cash < a.reserve {
            Some(a.start)
        } else {
            calendar.first_below_reserve.get(&a.c).copied()
        },
        calendar,
    })
}
