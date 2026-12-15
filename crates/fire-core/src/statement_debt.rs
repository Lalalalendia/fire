use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_amount, check_rate, round_money};
use crate::{CalculationError, InterestDayCount, Money};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementDebtRate {
    pub annual_percent: Decimal,
    pub effective_on: NaiveDate,
    pub day_count: InterestDayCount,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementDebtStep {
    pub date: NaiveDate,
    pub interest: Money,
    pub fees: Money,
    pub payment: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementDebtPath {
    pub rate: Option<StatementDebtRate>,
    pub steps: Vec<StatementDebtStep>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grace: Option<StatementGrace>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub minimums: Vec<StatementMinimum>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementGrace {
    pub pay_by: NaiveDate,
    pub required_payment: Money,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum StatementMinimumRule {
    Fixed {
        amount: Money,
    },
    PercentOfStatement {
        statement_balance: Money,
        percent_bps: u32,
        floor: Money,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementMinimum {
    pub after: NaiveDate,
    pub due_on: NaiveDate,
    pub rule: StatementMinimumRule,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatementGraceReport {
    pub pay_by: NaiveDate,
    pub required_payment: Money,
    pub paid: Money,
    pub met: bool,
    pub interest_from: Option<NaiveDate>,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatementMinimumReport {
    pub after: NaiveDate,
    pub due_on: NaiveDate,
    pub required: Money,
    pub paid: Money,
    pub shortfall: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementDebtInput {
    pub as_of: NaiveDate,
    pub through: NaiveDate,
    pub opening_principal: Money,
    pub opening_charges: Money,
    pub baseline: StatementDebtPath,
    pub alternative: StatementDebtPath,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatementDebtPoint {
    pub date: NaiveDate,
    pub interest: Money,
    pub fees: Money,
    pub payment: Money,
    pub principal_paid: Money,
    pub charges_paid: Money,
    pub principal: Money,
    pub unpaid_charges: Money,
    pub debt: Money,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatementDebtProjection {
    pub opening_debt: Money,
    pub closing_principal: Money,
    pub closing_charges: Money,
    pub closing_debt: Money,
    pub interest: Money,
    pub fees: Money,
    pub payments: Money,
    pub points: Vec<StatementDebtPoint>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub grace: Option<StatementGraceReport>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub minimums: Vec<StatementMinimumReport>,
}

#[derive(Clone, Debug, Serialize)]
pub struct StatementDebtComparison {
    pub baseline: StatementDebtProjection,
    pub alternative: StatementDebtProjection,
    pub cash_delta: Money,
    pub debt_delta: Money,
    pub capital_delta: Money,
}

struct Balance {
    principal: Decimal,
    charges: Decimal,
    interest: Decimal,
    fees: Decimal,
    payments: Decimal,
}

impl Balance {
    fn apply(&mut self, step: &StatementDebtStep) -> Result<StatementDebtPoint, CalculationError> {
        let c = step.payment.currency;
        let money = |amount| Money::new(amount, c);
        self.interest += step.interest.amount;
        self.fees += step.fees.amount;
        self.charges += step.interest.amount + step.fees.amount;
        check_amount(self.principal + self.charges, "сумма задолженности")?;
        if step.payment.amount > self.principal + self.charges {
            return Err(CalculationError::InvalidAmount(
                "платёж сверх задолженности",
            ));
        }
        let charges_paid = self.charges.min(step.payment.amount);
        let principal_paid = step.payment.amount - charges_paid;
        self.charges -= charges_paid;
        self.principal -= principal_paid;
        self.payments += step.payment.amount;
        Ok(StatementDebtPoint {
            date: step.date,
            interest: step.interest,
            fees: step.fees,
            payment: step.payment,
            principal_paid: money(principal_paid),
            charges_paid: money(charges_paid),
            principal: money(self.principal),
            unpaid_charges: money(self.charges),
            debt: money(self.principal + self.charges),
        })
    }
}

// The required grace payment is explicitly supplied from a known
// statement. No new borrowing or unmodeled principal tranche exists.
fn effective_rate(
    input: &StatementDebtInput,
    path: &StatementDebtPath,
    opening: Decimal,
) -> Result<(Option<StatementDebtRate>, Option<StatementGraceReport>), CalculationError> {
    let Some(grace) = path.grace else {
        return Ok((path.rate, None));
    };
    let mut rate = path.rate.ok_or(CalculationError::InvalidTerms(
        "льготный период требует условной ставки",
    ))?;
    let c = input.opening_principal.currency;
    let required = grace
        .required_payment
        .checked(c, "сумма для льготного периода")?;
    if grace.pay_by <= input.as_of
        || grace.pay_by > input.through
        || required.is_zero()
        || required > opening
    {
        return Err(CalculationError::InvalidTerms(
            "сумма или срок льготного периода",
        ));
    }
    let paid: Decimal = path
        .steps
        .iter()
        .filter(|row| row.date <= grace.pay_by)
        .map(|row| row.payment.amount)
        .sum();
    let met = paid >= required;
    let effective = if met && grace.pay_by == input.through {
        None
    } else {
        if met {
            rate.effective_on = rate.effective_on.max(
                grace
                    .pay_by
                    .succ_opt()
                    .ok_or(CalculationError::InvalidDate("конец льготного периода"))?,
            );
        }
        Some(rate)
    };
    Ok((
        effective,
        Some(StatementGraceReport {
            pay_by: grace.pay_by,
            required_payment: grace.required_payment,
            paid: Money::new(paid, c),
            met,
            interest_from: effective.map(|row| row.effective_on),
        }),
    ))
}

fn minimum_reports(
    input: &StatementDebtInput,
    path: &StatementDebtPath,
) -> Result<Vec<StatementMinimumReport>, CalculationError> {
    if path.minimums.len() > 24 {
        return Err(CalculationError::TooManyEvents);
    }
    let c = input.opening_principal.currency;
    let money = |amount| Money::new(amount, c);
    let mut windows = path.minimums.clone();
    windows.sort_by_key(|row| (row.after, row.due_on));
    let mut previous = input.as_of;
    let mut result = Vec::new();
    for row in windows {
        if row.after < previous || row.due_on <= row.after || row.due_on > input.through {
            return Err(CalculationError::InvalidDate(
                "непересекающиеся периоды минимальных платежей",
            ));
        }
        let required = match row.rule {
            StatementMinimumRule::Fixed { amount } => amount.checked(c, "минимальный платёж")?,
            StatementMinimumRule::PercentOfStatement {
                statement_balance,
                percent_bps,
                floor,
            } => {
                let balance = statement_balance.checked(c, "остаток по выписке")?;
                let floor = floor.checked(c, "нижний предел минимального платежа")?;
                if percent_bps > 10_000 {
                    return Err(CalculationError::InvalidTerms(
                        "процент минимального платежа",
                    ));
                }
                round_money(balance * Decimal::from(percent_bps) / Decimal::from(10_000))
                    .max(floor)
                    .min(balance)
            }
        };
        let paid: Decimal = path
            .steps
            .iter()
            .filter(|step| row.after < step.date && step.date <= row.due_on)
            .map(|step| step.payment.amount)
            .sum();
        result.push(StatementMinimumReport {
            after: row.after,
            due_on: row.due_on,
            required: money(required),
            paid: money(paid),
            shortfall: money((required - paid).max(Decimal::ZERO)),
        });
        previous = row.due_on;
    }
    Ok(result)
}

fn project(
    input: &StatementDebtInput,
    path: &StatementDebtPath,
) -> Result<StatementDebtProjection, CalculationError> {
    let c = input.opening_principal.currency;
    let money = |amount| Money::new(amount, c);
    let zero = money(Decimal::ZERO);
    let mut balance = Balance {
        principal: input.opening_principal.checked(c, "основной долг")?,
        charges: input
            .opening_charges
            .checked(c, "непогашенные начисления")?,
        interest: Decimal::ZERO,
        fees: Decimal::ZERO,
        payments: Decimal::ZERO,
    };
    let opening = balance.principal + balance.charges;
    check_amount(opening, "исходная задолженность")?;
    if path.steps.len() > 366 {
        return Err(CalculationError::TooManyEvents);
    }
    if let Some(rate) = path.rate {
        check_rate(rate.annual_percent, 200, "условная процентная ставка")?;
        if rate.effective_on <= input.as_of || rate.effective_on > input.through {
            return Err(CalculationError::InvalidDate("начало условной ставки"));
        }
    }
    let mut steps = path.steps.clone();
    steps.sort_by_key(|step| step.date);
    let mut previous = input.as_of;
    for step in &steps {
        if step.date <= previous || step.date > input.through {
            return Err(CalculationError::InvalidDate("даты платежей и начислений"));
        }
        step.interest.checked(c, "начисленные проценты")?;
        step.fees.checked(c, "начисленные комиссии")?;
        step.payment.checked(c, "погашение задолженности")?;
        if path.rate.is_some() && !step.interest.amount.is_zero() {
            return Err(CalculationError::InvalidTerms(
                "явные проценты вместе с условной ставкой",
            ));
        }
        previous = step.date;
    }
    let (rate, grace) = effective_rate(input, path, opening)?;
    let minimums = minimum_reports(input, path)?;
    let mut previous = input.as_of;
    let mut points = Vec::new();
    if steps.last().is_none_or(|step| step.date < input.through) {
        steps.push(StatementDebtStep {
            date: input.through,
            interest: zero,
            fees: zero,
            payment: zero,
        });
    }
    for mut step in steps {
        if let Some(rate) = rate {
            if step.date >= rate.effective_on {
                // Interest accrues over (from, through], including the rate's effective date.
                let from = previous.max(
                    rate.effective_on
                        .pred_opt()
                        .ok_or(CalculationError::InvalidDate("начало условной ставки"))?,
                );
                step.interest = money(rate.day_count.interest(
                    balance.principal,
                    rate.annual_percent,
                    from,
                    step.date,
                ));
            }
        }
        points.push(balance.apply(&step)?);
        previous = step.date;
    }
    Ok(StatementDebtProjection {
        opening_debt: money(opening),
        closing_principal: money(balance.principal),
        closing_charges: money(balance.charges),
        closing_debt: money(balance.principal + balance.charges),
        interest: money(balance.interest),
        fees: money(balance.fees),
        payments: money(balance.payments),
        points,
        grace,
        minimums,
    })
}

/// A repayment-only, no-new-borrowing scenario. Charges are paid before
/// principal, with no interest capitalization. Optional simple interest
/// is an explicit assumption, not an inferred bank grace or billing rule.
pub fn compare_statement_debt(
    input: &StatementDebtInput,
) -> Result<StatementDebtComparison, CalculationError> {
    if !(1..=366).contains(&(input.through - input.as_of).num_days()) {
        return Err(CalculationError::InvalidDate("горизонт долга до 366 дней"));
    }
    let baseline = project(input, &input.baseline)?;
    let alternative = project(input, &input.alternative)?;
    let c = input.opening_principal.currency;
    let cash = baseline.payments.amount - alternative.payments.amount;
    let debt = alternative.closing_debt.amount - baseline.closing_debt.amount;
    Ok(StatementDebtComparison {
        baseline,
        alternative,
        cash_delta: Money::new(cash, c),
        debt_delta: Money::new(debt, c),
        capital_delta: Money::new(cash - debt, c),
    })
}
