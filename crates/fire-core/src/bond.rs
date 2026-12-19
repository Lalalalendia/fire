use chrono::NaiveDate;
use rust_decimal::{Decimal, prelude::ToPrimitive};
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_horizon, check_rate, round_money};
use crate::{CalculationError, CashEvent, Flow, Money};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondFlow {
    pub date: NaiveDate,
    pub coupon_per_unit: Money,
    pub redemption_per_unit: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondInput {
    pub settlement: NaiveDate,
    pub nominal: Money,
    pub quantity: u32,
    pub clean_price_percent: Decimal,
    pub commission: Money,
    pub accrued_coupon_per_unit: Money,
    pub flows: Vec<BondFlow>,
    #[serde(default)]
    pub projected_coupon: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BondValuation {
    pub clean_price: Money,
    pub accrued_coupon: Money,
    pub purchase_cost: Money,
    pub coupon_total: Money,
    pub redemption_total: Money,
    pub remaining_nominal: Money,
    /// Net cash flow for the supplied schedule; profit only when fully redeemed.
    pub gross_profit: Money,
    pub annual_yield_percent: Option<Decimal>,
    pub projected_coupon: bool,
    pub cash_events: Vec<CashEvent>,
}

pub(crate) fn purchase_amounts(
    nominal: Decimal,
    clean_price_percent: Decimal,
    quantity: u32,
    accrued_per_unit: Decimal,
    commission: Decimal,
) -> (Decimal, Decimal, Decimal) {
    let quantity = Decimal::from(quantity);
    let accrued = accrued_per_unit * quantity;
    let clean = round_money(nominal * clean_price_percent * quantity / Decimal::ONE_HUNDRED);
    (clean, accrued, clean + accrued + commission)
}

pub fn calculate_bond(input: &BondInput) -> Result<BondValuation, CalculationError> {
    let c = input.nominal.currency;
    let nominal = input.nominal.checked(c, "номинал")?;
    let commission = input.commission.checked(c, "комиссия")?;
    let accrued = input.accrued_coupon_per_unit.checked(c, "НКД на бумагу")?;
    check_rate(input.clean_price_percent, 10_000, "чистая цена")?;
    if nominal.is_zero()
        || !(1..=1_000_000).contains(&input.quantity)
        || input.flows.is_empty()
        || input.flows.len() > 1200
    {
        return Err(CalculationError::InvalidTerms(
            "номинал, количество и график выплат",
        ));
    }
    let (clean, accrued, paid) = purchase_amounts(
        nominal,
        input.clean_price_percent,
        input.quantity,
        accrued,
        commission,
    );
    let quantity = Decimal::from(input.quantity);
    check_amount(paid, "стоимость покупки")?;
    if paid.is_zero() {
        return Err(CalculationError::InvalidAmount("стоимость покупки"));
    }
    let mut coupons = Decimal::ZERO;
    let mut redemption = Decimal::ZERO;
    let mut payments = Vec::new();
    let mut cash_events = vec![CashEvent {
        date: input.settlement,
        amount: Money::new(paid, c),
        direction: Flow::Out,
        label: "Покупка облигаций с НКД и комиссией".into(),
    }];
    for flow in &input.flows {
        check_horizon(input.settlement, flow.date)?;
        let elapsed = (flow.date - input.settlement).num_days();
        if elapsed == 0 {
            return Err(CalculationError::InvalidDate(
                "выплата после расчётов по покупке",
            ));
        }
        let coupon = flow.coupon_per_unit.checked(c, "купон на бумагу")? * quantity;
        let principal = flow.redemption_per_unit.checked(c, "погашение на бумагу")? * quantity;
        check_amount(coupon, "сумма купона")?;
        check_amount(principal, "сумма погашения")?;
        coupons += coupon;
        redemption += principal;
        for (amount, label) in [(coupon, "Купон"), (principal, "Погашение номинала")]
        {
            if !amount.is_zero() {
                cash_events.push(CashEvent {
                    date: flow.date,
                    amount: Money::new(amount, c),
                    direction: Flow::In,
                    label: label.into(),
                });
            }
        }
        if !(coupon + principal).is_zero() {
            // The solver uses dimensionless ratios; all monetary flows stay Decimal.
            let weight = ((coupon + principal) / paid).to_f64().unwrap_or_default();
            payments.push((elapsed as f64 / 365.0, weight));
        }
    }
    let total_nominal = nominal * quantity;
    if redemption > total_nominal {
        return Err(CalculationError::InvalidAmount("погашение номинала"));
    }
    if payments.is_empty() {
        return Err(CalculationError::InvalidTerms("будущие выплаты"));
    }
    let remaining_nominal = total_nominal - redemption;
    let annual_yield_percent = if remaining_nominal.is_zero() {
        yield_percent(&payments)
    } else {
        None
    };
    cash_events.sort_by_key(|event| event.date);
    Ok(BondValuation {
        clean_price: Money::new(clean, c),
        accrued_coupon: Money::new(accrued, c),
        purchase_cost: Money::new(paid, c),
        coupon_total: Money::new(coupons, c),
        redemption_total: Money::new(redemption, c),
        remaining_nominal: Money::new(remaining_nominal, c),
        gross_profit: Money::new(coupons + redemption - paid, c),
        annual_yield_percent,
        projected_coupon: input.projected_coupon,
        cash_events,
    })
}

fn yield_percent(payments: &[(f64, f64)]) -> Option<Decimal> {
    let discounted_ratio = |rate: f64| {
        payments
            .iter()
            .map(|(years, ratio)| ratio / (1.0 + rate).powf(*years))
            .sum::<f64>()
    };
    let mut lo = -0.9999;
    let mut hi = 100.0;
    if discounted_ratio(lo) < 1.0 || discounted_ratio(hi) > 1.0 {
        return None;
    }
    for _ in 0..96 {
        let mid = (lo + hi) / 2.0;
        if discounted_ratio(mid) > 1.0 {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Decimal::from_f64_retain((lo + hi) * 50.0).map(|value| value.round_dp(6))
}
