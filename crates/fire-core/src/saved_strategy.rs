use chrono::{Days, NaiveDate};
use rust_decimal::Decimal;
use serde::Serialize;

use crate::money::check_horizon;
use crate::{
    CalculationError, CashEvent, DatedLoanTerms, DepositTerms, Flow, Forecast, Money,
    PrepaymentMode, ScheduledLoanPrepayment, Strategy, dated_loan_schedule, forecast,
    value_deposit,
};

#[derive(Serialize)]
pub struct SavedStrategyInput {
    pub as_of: NaiveDate,
    pub horizon: NaiveDate,
    pub opening: Money,
    pub reserve: Money,
    pub allocation: Money,
    pub loan: DatedLoanTerms,
    pub deposit_template: DepositTerms,
    pub other_plans: Vec<CashEvent>,
}

#[derive(Serialize)]
pub struct SavedStrategyResult {
    pub calculation_version: &'static str,
    pub as_of: NaiveDate,
    pub decision_on: NaiveDate,
    pub horizon: NaiveDate,
    pub opening: Money,
    pub variants: Vec<SavedVariant>,
}

#[derive(Serialize)]
pub struct SavedVariant {
    pub strategy: Strategy,
    pub cash: Money,
    pub debt: Money,
    pub locked_deposit: Money,
    pub net: Money,
    pub forecast: Forecast,
}

pub fn compare_saved(input: &SavedStrategyInput) -> Result<SavedStrategyResult, CalculationError> {
    let c = input.opening.currency;
    input.reserve.checked(c, "резерв")?;
    input.loan.principal.checked(c, "кредит")?;
    input.deposit_template.principal.checked(c, "вклад")?;
    let amount = input.allocation.checked(c, "сумма сравнения")?;
    if amount.is_zero() || amount > input.opening.amount {
        return Err(CalculationError::InvalidAmount("сумма сравнения"));
    }
    check_horizon(input.as_of, input.horizon)?;
    let decision_on = input
        .as_of
        .checked_add_days(Days::new(1))
        .filter(|day| *day <= input.horizon)
        .ok_or(CalculationError::InvalidDate("горизонт после даты факта"))?;
    if input.loan.issued_on > input.as_of {
        return Err(CalculationError::InvalidDate("дата исходного долга"));
    }
    for plan in &input.other_plans {
        plan.amount.checked(c, "сумма плана")?;
        if !(decision_on..=input.horizon).contains(&plan.date) {
            return Err(CalculationError::InvalidDate("дата плана"));
        }
    }

    let variants = [
        Strategy::Baseline,
        Strategy::ReduceTerm,
        Strategy::ReducePayment,
        Strategy::Deposit,
    ]
    .into_iter()
    .map(|strategy| variant(input, decision_on, strategy))
    .collect::<Result<Vec<_>, _>>()?;
    Ok(SavedStrategyResult {
        calculation_version: "saved-strategy-v1",
        as_of: input.as_of,
        decision_on,
        horizon: input.horizon,
        opening: input.opening,
        variants,
    })
}

fn variant(
    input: &SavedStrategyInput,
    decision_on: NaiveDate,
    strategy: Strategy,
) -> Result<SavedVariant, CalculationError> {
    let c = input.opening.currency;
    let money = |amount| Money::new(amount, c);
    let mut loan = input.loan.clone();
    loan.as_of = Some(input.horizon);
    let mode = match strategy {
        Strategy::ReduceTerm => Some(PrepaymentMode::ReduceTerm),
        Strategy::ReducePayment => Some(PrepaymentMode::ReducePayment),
        _ => None,
    };
    if let Some(mode) = mode {
        loan.prepayments.push(ScheduledLoanPrepayment {
            date: decision_on,
            amount: input.allocation,
            mode,
        });
    }
    let loan = dated_loan_schedule(loan)?;
    let mut events = input.other_plans.clone();
    events.push(CashEvent {
        date: input.as_of,
        direction: Flow::In,
        amount: money(Decimal::ZERO),
        label: "Остаток по журналу".into(),
    });
    let is_forecast = |date| (decision_on..=input.horizon).contains(&date);
    events.extend(
        loan.payments
            .iter()
            .filter(|row| is_forecast(row.payment.date))
            .map(|row| CashEvent {
                date: row.payment.date,
                amount: row.payment.payment,
                direction: Flow::Out,
                label: "Платёж по кредиту".into(),
            }),
    );
    events.extend(
        loan.prepayments
            .iter()
            .filter(|row| is_forecast(row.allocation.date))
            .filter_map(|row| {
                let used = row.allocation.amount.amount - row.allocation.excess.amount;
                (used > Decimal::ZERO).then(|| CashEvent {
                    date: row.allocation.date,
                    amount: money(used),
                    direction: Flow::Out,
                    label: "Досрочный платёж".into(),
                })
            }),
    );
    let locked_deposit = if strategy == Strategy::Deposit {
        let template = input.deposit_template;
        let span = (template.maturity - template.start).num_days();
        let maturity = u64::try_from(span)
            .ok()
            .and_then(|days| decision_on.checked_add_days(Days::new(days)))
            .ok_or(CalculationError::InvalidDate("срок сохранённого вклада"))?;
        let deposit = value_deposit(
            DepositTerms {
                principal: input.allocation,
                start: decision_on,
                maturity,
                ..template
            },
            input.horizon,
        )?;
        events.push(CashEvent {
            date: decision_on,
            direction: Flow::Out,
            amount: input.allocation,
            label: "Открытие вклада".into(),
        });
        events.extend(deposit.payouts.into_iter().map(|(date, amount)| CashEvent {
            date,
            amount,
            direction: Flow::In,
            label: "Выплата по вкладу".into(),
        }));
        deposit.locked_value
    } else {
        money(Decimal::ZERO)
    };
    let forecast = forecast(&[input.opening], &[input.reserve], &events)?;
    let cash = forecast.closing[&c];
    let debt = money(loan.outstanding_principal.amount + loan.accrued_interest.amount);
    let net = money(cash.amount + locked_deposit.amount - debt.amount);
    Ok(SavedVariant {
        strategy,
        cash,
        debt,
        locked_deposit,
        net,
        forecast,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Currency, InterestDayCount, InterestPayment, LoanKind, LoanPaymentCalendar};

    #[test]
    fn compares_the_same_horizon_and_keeps_unrelated_plans_in_each_variant() {
        let date = |text: &str| text.parse::<NaiveDate>().unwrap();
        let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
        let as_of = date("2024-02-28");
        let input = SavedStrategyInput {
            as_of,
            horizon: date("2024-03-31"),
            opening: money(100_000),
            reserve: money(50_000),
            allocation: money(20_000),
            loan: DatedLoanTerms {
                principal: money(120_000),
                annual_percent: Decimal::ZERO,
                rate_changes: vec![],
                prepayments: vec![],
                issued_on: as_of,
                first_payment: date("2024-03-30"),
                payment_day: Some(30),
                months: 12,
                kind: LoanKind::Annuity,
                day_count: InterestDayCount::ActualByCalendarYear,
                as_of: None,
                calendar: LoanPaymentCalendar::default(),
            },
            deposit_template: DepositTerms {
                principal: money(50_000),
                annual_percent: Decimal::ZERO,
                start: date("2023-08-01"),
                maturity: date("2024-02-01"),
                payment: InterestPayment::AtMaturity,
                day_count: InterestDayCount::ActualByCalendarYear,
            },
            other_plans: vec![CashEvent {
                date: date("2024-03-28"),
                amount: money(35_000),
                direction: Flow::Out,
                label: "Аренда".into(),
            }],
        };
        let result = compare_saved(&input).unwrap();
        assert_eq!(result.decision_on, date("2024-02-29"));
        assert_eq!(result.horizon, input.horizon);
        assert!(input.loan.prepayments.is_empty());
        assert_eq!(result.variants[0].cash, money(55_000));
        assert_eq!(result.variants[0].debt, money(110_000));
        assert_eq!(result.variants[1].cash, money(35_000));
        assert_eq!(result.variants[1].debt, money(90_000));
        assert_eq!(result.variants[3].locked_deposit, money(20_000));
        for variant in result.variants {
            assert_eq!(variant.net, money(-55_000));
            assert!(
                variant
                    .forecast
                    .days
                    .iter()
                    .any(|day| day.date == date("2024-03-28"))
            );
        }
    }

    #[test]
    fn a_higher_net_value_can_leave_a_cash_shortfall_before_income() {
        let date = |text: &str| text.parse::<NaiveDate>().unwrap();
        let money = |cents| Money::new(Decimal::new(cents, 2), Currency::Rub);
        let as_of = date("2024-02-28");
        let bill_date = date("2024-03-10");
        let input = SavedStrategyInput {
            as_of,
            horizon: date("2024-03-31"),
            opening: money(100_000),
            reserve: money(5_000),
            allocation: money(70_000),
            loan: DatedLoanTerms {
                principal: money(100_000),
                annual_percent: Decimal::ZERO,
                rate_changes: vec![],
                prepayments: vec![],
                issued_on: as_of,
                first_payment: date("2024-04-01"),
                payment_day: Some(1),
                months: 12,
                kind: LoanKind::Annuity,
                day_count: InterestDayCount::ActualByCalendarYear,
                as_of: None,
                calendar: LoanPaymentCalendar::default(),
            },
            deposit_template: DepositTerms {
                principal: money(50_000),
                annual_percent: Decimal::from(12),
                start: date("2023-08-01"),
                maturity: date("2023-09-10"),
                payment: InterestPayment::AtMaturity,
                day_count: InterestDayCount::ActualByCalendarYear,
            },
            other_plans: vec![
                CashEvent {
                    date: bill_date,
                    amount: money(60_000),
                    direction: Flow::Out,
                    label: "Обязательный платёж".into(),
                },
                CashEvent {
                    date: date("2024-03-20"),
                    amount: money(50_000),
                    direction: Flow::In,
                    label: "Поступление".into(),
                },
            ],
        };
        let result = compare_saved(&input).unwrap();
        let baseline = &result.variants[0];
        let deposit = &result.variants[3];
        // An independent calculation in cents gives 70_000 * 12% * 31 / 366 = 711.475... .
        assert_eq!(deposit.locked_deposit, money(70_711));
        assert_eq!(deposit.net, money(-9_289));
        assert_eq!(baseline.net, money(-10_000));
        assert_eq!(deposit.cash, money(20_000));
        assert_eq!(deposit.forecast.minimum[&Currency::Rub], money(-30_000));
        assert_eq!(deposit.forecast.first_shortfall[&Currency::Rub], bill_date);
        assert!(baseline.forecast.first_shortfall.is_empty());
    }
}
