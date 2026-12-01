use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{check_horizon, check_rate, round_money};
use crate::{CalculationError, CashEvent, Flow, Forecast, Money, forecast};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Installment {
    pub date: NaiveDate,
    pub amount: Money,
    pub card_due: Option<NaiveDate>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CardMinimum {
    pub statement_due: NaiveDate,
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreditChainInput {
    pub purchase_on: NaiveDate,
    pub principal: Money,
    pub opening: Money,
    pub reserve: Money,
    pub limit: Option<Money>,
    pub card_grace_confirmed: bool,
    #[serde(default)]
    pub financing_fee_percent: Decimal,
    pub installments: Vec<Installment>,
    #[serde(default)]
    pub minimums: Vec<CardMinimum>,
    #[serde(default)]
    pub cash_events: Vec<CashEvent>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChainBalance {
    pub date: NaiveDate,
    pub installment_debt: Money,
    pub card_debt: Money,
    pub combined_debt: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CardBill {
    pub due: NaiveDate,
    pub original_amount: Money,
    pub minimum: Option<CardMinimum>,
    pub final_payment: Money,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CreditChain {
    pub bills: Vec<CardBill>,
    pub debt: Vec<ChainBalance>,
    pub fees: Money,
    pub largest_card_balance: Money,
    pub first_limit_breach: Option<NaiveDate>,
    pub card_terms_confirmed: bool,
    pub forecast: Forecast,
}

#[derive(Default)]
struct DebtChange {
    cash_installment: Decimal,
    financed_installment: Decimal,
    card_payment: Decimal,
}

pub fn calculate_credit_chain(input: &CreditChainInput) -> Result<CreditChain, CalculationError> {
    let c = input.principal.currency;
    let principal = input.principal.checked(c, "стоимость покупки")?;
    check_rate(input.financing_fee_percent, 100, "комиссия финансирования")?;
    input.opening.checked(c, "начальные деньги")?;
    input.reserve.checked(c, "резерв")?;
    let limit = input
        .limit
        .map(|value| value.checked(c, "лимит карты"))
        .transpose()?;
    if input.installments.is_empty()
        || input.installments.len() > 600
        || input.minimums.len() > 600
        || input.cash_events.len() > 512
    {
        return Err(CalculationError::InvalidTerms("график рассрочки"));
    }

    let mut changes = BTreeMap::<NaiveDate, DebtChange>::new();
    changes.entry(input.purchase_on).or_default();
    let mut totals = BTreeMap::<NaiveDate, (NaiveDate, Decimal)>::new();
    let mut events = input.cash_events.clone();
    for event in &events {
        check_horizon(input.purchase_on, event.date)?;
        event.amount.checked(c, "движение денег")?;
    }
    events.push(CashEvent {
        date: input.purchase_on,
        amount: Money::new(Decimal::ZERO, c),
        direction: Flow::In,
        label: "Дата покупки".into(),
    });
    let mut sum = Decimal::ZERO;
    let mut fees = Decimal::ZERO;
    for installment in &input.installments {
        check_horizon(input.purchase_on, installment.date)?;
        let amount = installment.amount.checked(c, "платёж рассрочки")?;
        if amount.is_zero() {
            return Err(CalculationError::InvalidAmount("платёж рассрочки"));
        }
        sum += amount;
        let change = changes.entry(installment.date).or_default();
        if let Some(due) = installment.card_due {
            check_horizon(input.purchase_on, due)?;
            if due < installment.date {
                return Err(CalculationError::InvalidDate("срок платежа по карте"));
            }
            change.financed_installment += amount;
            let fee = round_money(amount * input.financing_fee_percent / Decimal::ONE_HUNDRED);
            fees += fee;
            let bill = totals
                .entry(due)
                .or_insert((installment.date, Decimal::ZERO));
            bill.0 = bill.0.max(installment.date);
            bill.1 += amount;
            if !fee.is_zero() {
                events.push(out(
                    installment.date,
                    Money::new(fee, c),
                    "Комиссия за финансирование",
                ));
            }
        } else {
            change.cash_installment += amount;
            events.push(out(
                installment.date,
                installment.amount,
                "Платёж рассрочки",
            ));
        }
    }
    if sum != principal {
        return Err(CalculationError::InvalidAmount("сумма графика рассрочки"));
    }

    let mut seen = BTreeSet::new();
    for minimum in &input.minimums {
        if !seen.insert(minimum.statement_due) || !totals.contains_key(&minimum.statement_due) {
            return Err(CalculationError::InvalidDate(
                "выписка для минимального платежа",
            ));
        }
    }
    let mut bills = Vec::new();
    for (due, (last_charge, amount)) in totals {
        let minimum = input.minimums.iter().find(|row| row.statement_due == due);
        let mut final_payment = amount;
        if let Some(minimum) = minimum {
            let paid = minimum.amount.checked(c, "минимальный платёж")?;
            if !(last_charge..=due).contains(&minimum.date) {
                return Err(CalculationError::InvalidDate("дата минимального платежа"));
            }
            if paid > amount {
                return Err(CalculationError::InvalidAmount("минимальный платёж"));
            }
            if minimum.date < due && !paid.is_zero() {
                final_payment -= paid;
                changes.entry(minimum.date).or_default().card_payment += paid;
                events.push(out(
                    minimum.date,
                    minimum.amount,
                    "Минимальный платёж карты",
                ));
            }
        }
        changes.entry(due).or_default().card_payment += final_payment;
        if !final_payment.is_zero() {
            events.push(out(
                due,
                Money::new(final_payment, c),
                "Погашение выписки карты",
            ));
        }
        bills.push(CardBill {
            due,
            original_amount: Money::new(amount, c),
            minimum: minimum.cloned(),
            final_payment: Money::new(final_payment, c),
        });
    }

    let mut installment_debt = principal;
    let mut card_debt = Decimal::ZERO;
    let mut largest = Decimal::ZERO;
    let mut first_limit_breach = None;
    let debt = changes
        .into_iter()
        .map(|(date, change)| {
            installment_debt -= change.cash_installment + change.financed_installment;
            card_debt += change.financed_installment;
            largest = largest.max(card_debt);
            if first_limit_breach.is_none() && limit.is_some_and(|limit| card_debt > limit) {
                first_limit_breach = Some(date);
            }
            card_debt -= change.card_payment;
            ChainBalance {
                date,
                installment_debt: Money::new(installment_debt, c),
                card_debt: Money::new(card_debt, c),
                combined_debt: Money::new(installment_debt + card_debt, c),
            }
        })
        .collect();
    let card_terms_confirmed = bills.is_empty() || input.card_grace_confirmed;
    Ok(CreditChain {
        bills,
        debt,
        fees: Money::new(fees, c),
        largest_card_balance: Money::new(largest, c),
        first_limit_breach,
        card_terms_confirmed,
        forecast: forecast(&[input.opening], &[input.reserve], &events)?,
    })
}

fn out(date: NaiveDate, amount: Money, label: &str) -> CashEvent {
    CashEvent {
        date,
        amount,
        direction: Flow::Out,
        label: label.into(),
    }
}
