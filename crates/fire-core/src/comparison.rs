use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::{
    BondInput, CalculationError, CashEvent, DepositTerms, Flow, Forecast, InterestDayCount,
    InterestPayment, LoanPayment, LoanTerms, Money, Prepayment, PrepaymentMode, calculate_bond,
    forecast, loan_schedule, value_deposit,
};
use crate::{loan::accrued_interest, money::check_horizon};

pub const CALCULATION_VERSION: &str = "2026-12-01.4";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ComparisonInput {
    pub start: NaiveDate,
    pub horizon: NaiveDate,
    pub opening: Money,
    pub reserve: Money,
    pub allocation: Money,
    pub loan: LoanTerms,
    pub deposit_annual_percent: Decimal,
    pub deposit_maturity: NaiveDate,
    #[serde(default)]
    pub deposit_payment: InterestPayment,
    #[serde(default)]
    pub deposit_day_count: InterestDayCount,
    #[serde(default)]
    pub cash_events: Vec<CashEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bond: Option<BondInput>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Strategy {
    Baseline,
    ReduceTerm,
    ReducePayment,
    Deposit,
    Bond,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Variant {
    pub strategy: Strategy,
    pub loan_schedule: Vec<LoanPayment>,
    /// Outstanding principal on the horizon date.
    pub outstanding_debt: Money,
    pub loan_interest: Money,
    /// Unpaid interest for the current payment period. Absent in older snapshots.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accrued_loan_interest: Option<Money>,
    pub deposit_interest: Money,
    pub locked_assets: Money,
    pub net_worth: Money,
    pub conditional: bool,
    pub forecast: Forecast,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Comparison {
    pub calculation_version: String,
    pub variants: Vec<Variant>,
}

pub fn compare(input: &ComparisonInput) -> Result<Comparison, CalculationError> {
    let currency = input.opening.currency;
    let opening = input.opening.checked(currency, "начальный остаток")?;
    input.reserve.checked(currency, "резерв")?;
    let principal = input.loan.principal.checked(currency, "остаток кредита")?;
    let allocation = input.allocation.checked(currency, "сумма для сравнения")?;
    if allocation > opening {
        return Err(CalculationError::AllocationExceeds("свободные деньги"));
    }
    if allocation > principal {
        return Err(CalculationError::AllocationExceeds("остаток кредита"));
    }
    check_horizon(input.start, input.horizon)?;
    if !(1..=31).contains(&(input.loan.first_payment - input.start).num_days()) {
        return Err(CalculationError::InvalidDate("первый месячный платёж"));
    }
    if input.cash_events.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }
    for event in &input.cash_events {
        event.amount.checked(currency, "сумма события")?;
        if !(input.start..=input.horizon).contains(&event.date) {
            return Err(CalculationError::InvalidDate("дата события"));
        }
    }

    let mut variants = [
        Strategy::Baseline,
        Strategy::ReduceTerm,
        Strategy::ReducePayment,
        Strategy::Deposit,
    ]
    .into_iter()
    .map(|strategy| variant(input, strategy, &[]))
    .collect::<Result<Vec<_>, _>>()?;

    if let Some(bond) = &input.bond {
        let valuation = calculate_bond(bond)?;
        if valuation.purchase_cost.currency != currency {
            return Err(CalculationError::CurrencyMismatch);
        }
        if valuation.purchase_cost.amount != allocation {
            return Err(CalculationError::InvalidAmount(
                "сумма сравнения должна равняться стоимости облигаций с НКД и комиссией",
            ));
        }
        if bond.settlement != input.start
            || valuation
                .cash_events
                .iter()
                .any(|event| event.date > input.horizon)
        {
            return Err(CalculationError::InvalidDate(
                "горизонт должен включать покупку и погашение облигаций",
            ));
        }
        if valuation.redemption_total.amount != bond.nominal.amount * Decimal::from(bond.quantity) {
            return Err(CalculationError::InvalidAmount(
                "график облигации должен включать полное погашение номинала",
            ));
        }
        variants.push(variant(input, Strategy::Bond, &valuation.cash_events)?);
    }

    Ok(Comparison {
        calculation_version: CALCULATION_VERSION.into(),
        variants,
    })
}

fn variant(
    input: &ComparisonInput,
    strategy: Strategy,
    specific_events: &[CashEvent],
) -> Result<Variant, CalculationError> {
    let currency = input.opening.currency;
    let prepayment = match strategy {
        Strategy::ReduceTerm => Some(PrepaymentMode::ReduceTerm),
        Strategy::ReducePayment => Some(PrepaymentMode::ReducePayment),
        _ => None,
    };
    let loan_schedule = loan_schedule(
        input.loan,
        prepayment.map(|mode| Prepayment {
            amount: input.allocation,
            mode,
        }),
    )?;
    let mut debt = input.loan.principal.amount;
    let mut loan_interest = Decimal::ZERO;
    let mut deposit_interest = Decimal::ZERO;
    let mut locked_assets = Decimal::ZERO;
    let mut events = input.cash_events.clone();
    events.extend_from_slice(specific_events);
    if prepayment.is_some() {
        debt -= input.allocation.amount;
        events.push(CashEvent {
            date: input.start,
            direction: Flow::Out,
            amount: input.allocation,
            label: "Досрочное погашение".into(),
        });
    }

    events.push(CashEvent {
        date: input.start,
        direction: Flow::In,
        amount: Money::new(Decimal::ZERO, currency),
        label: "Дата начала расчёта".into(),
    });
    let (due, future) = loan_schedule
        .split_at(loan_schedule.partition_point(|payment| payment.date <= input.horizon));
    for payment in due {
        debt = payment.remaining.amount;
        loan_interest += payment.interest.amount;
        events.push(CashEvent {
            date: payment.date,
            direction: Flow::Out,
            amount: payment.payment,
            label: "Платёж по кредиту".into(),
        });
    }

    let unpaid_interest = future.first().map_or(Decimal::ZERO, |next| {
        let period_start = due.last().map_or(input.start, |payment| payment.date);
        accrued_interest(
            debt,
            input.loan.annual_percent,
            period_start,
            input.horizon,
            next.date,
        )
    });

    if strategy == Strategy::Deposit {
        let value = value_deposit(
            DepositTerms {
                principal: input.allocation,
                annual_percent: input.deposit_annual_percent,
                start: input.start,
                maturity: input.deposit_maturity,
                payment: input.deposit_payment,
                day_count: input.deposit_day_count,
            },
            input.horizon,
        )?;
        locked_assets = value.locked_value.amount;
        deposit_interest = value.interest_earned.amount;
        events.push(CashEvent {
            date: input.start,
            direction: Flow::Out,
            amount: input.allocation,
            label: "Открытие вклада".into(),
        });
        events.extend(value.payouts.into_iter().map(|(date, amount)| CashEvent {
            date,
            direction: Flow::In,
            amount,
            label: "Выплата по вкладу".into(),
        }));
    }

    let forecast = forecast(&[input.opening], &[input.reserve], &events)?;
    let free_cash = forecast.closing[&currency].amount;
    Ok(Variant {
        strategy,
        loan_schedule,
        outstanding_debt: Money::new(debt, currency),
        loan_interest: Money::new(loan_interest, currency),
        accrued_loan_interest: Some(Money::new(unpaid_interest, currency)),
        deposit_interest: Money::new(deposit_interest, currency),
        locked_assets: Money::new(locked_assets, currency),
        net_worth: Money::new(free_cash + locked_assets - debt - unpaid_interest, currency),
        conditional: !forecast.first_shortfall.is_empty(),
        forecast,
    })
}
