use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{
    Currency, DatedLoanTerms, InterestDayCount, LoanKind, LoanRateChange, Money,
    ScheduledLoanPrepayment, dated_loan_schedule,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{
    ApiError, Context, Plan, account_currency, check_amount, check_date, check_label, invalid,
};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LoanInput {
    principal: Money,
    annual_percent: Decimal,
    issued_on: NaiveDate,
    first_payment: NaiveDate,
    months: u32,
    #[serde(default)]
    kind: LoanKind,
    #[serde(default)]
    day_count: InterestDayCount,
    #[serde(default)]
    rate_changes: Vec<LoanRateChange>,
    #[serde(default)]
    prepayments: Vec<ScheduledLoanPrepayment>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sale {
    date: NaiveDate,
    proceeds: Money,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Product {
    NewLoan {
        id: Uuid,
        account_id: Uuid,
        label: String,
        terms: LoanInput,
    },
    AssetPurchase {
        id: Uuid,
        account_id: Uuid,
        label: String,
        purchase_on: NaiveDate,
        cost: Money,
        horizon_value: Option<Money>,
        sale: Option<Sale>,
    },
}

#[derive(Default)]
struct Capital {
    cash: Decimal,
    assets: Decimal,
    principal: Decimal,
    interest: Decimal,
}

struct FlowBuilder<'a> {
    id: Uuid,
    account_id: Uuid,
    label: &'a str,
    currency: Currency,
    flows: Vec<Plan>,
}

impl FlowBuilder<'_> {
    fn push(&mut self, date: NaiveDate, signed: Decimal, reason: &str) {
        if signed.is_zero() {
            return;
        }
        let key = format!("sit-07b:{}", self.flows.len());
        self.flows.push(Plan {
            id: Uuid::new_v5(&self.id, key.as_bytes()),
            account_id: self.account_id,
            label: format!("{} · {}", self.label, reason),
            due_on: date,
            currency: self.currency,
            amount: signed,
            remaining: signed.abs(),
        });
    }

    fn result(
        self,
        assets: Decimal,
        principal: Decimal,
        interest: Decimal,
        details: Value,
    ) -> Output {
        let cash = self.flows.iter().map(|plan| plan.amount).sum();
        Output {
            id: self.id,
            label: self.label.into(),
            currency: self.currency,
            cash,
            assets,
            principal,
            interest,
            details,
            flows: self.flows,
        }
    }
}

struct Output {
    id: Uuid,
    label: String,
    currency: Currency,
    cash: Decimal,
    assets: Decimal,
    principal: Decimal,
    interest: Decimal,
    details: Value,
    flows: Vec<Plan>,
}

impl Output {
    fn summary(&self) -> Value {
        let money = |amount| Money::new(amount, self.currency);
        json!({
            "id":self.id,"label":self.label,"cash_effect":money(self.cash),
            "assets_at_horizon":money(self.assets),"principal_at_horizon":money(self.principal),
            "accrued_interest_at_horizon":money(self.interest),
            "capital_effect":money(self.cash+self.assets-self.principal-self.interest),
            "generated_plan_ids":self.flows.iter().map(|plan|plan.id).collect::<Vec<_>>(),
            "details":self.details
        })
    }
}

fn loan(
    input: &LoanInput,
    context: &Context<'_>,
    mut builder: FlowBuilder<'_>,
) -> Result<Output, ApiError> {
    check_date(input.issued_on, context)?;
    check_amount(input.principal, builder.currency)?;
    if input.first_payment <= input.issued_on
        || input.months > 600
        || input.rate_changes.len() > 100
        || input.prepayments.len() > 100
    {
        return Err(invalid("Проверьте сроки и число событий нового кредита."));
    }
    for change in &input.rate_changes {
        check_date(change.effective_on, context)?;
    }
    for extra in &input.prepayments {
        check_date(extra.date, context)?;
        check_amount(extra.amount, builder.currency)?;
    }
    let schedule = dated_loan_schedule(DatedLoanTerms {
        principal: input.principal,
        annual_percent: input.annual_percent,
        rate_changes: input.rate_changes.clone(),
        prepayments: input.prepayments.clone(),
        issued_on: input.issued_on,
        first_payment: input.first_payment,
        payment_day: None,
        months: input.months,
        kind: input.kind,
        day_count: input.day_count,
        as_of: Some(context.through),
        calendar: Default::default(),
    })
    .map_err(|error| invalid(&error.to_string()))?;
    builder.push(input.issued_on, input.principal.amount, "выдача кредита");
    let mut interest_paid = Decimal::ZERO;
    for row in schedule
        .payments
        .iter()
        .filter(|row| row.payment.date <= context.through)
    {
        builder.push(
            row.payment.date,
            -row.payment.payment.amount,
            "плановый платёж",
        );
        interest_paid += row.payment.interest.amount;
    }
    for row in &schedule.prepayments {
        let payment = &row.allocation;
        if !payment.excess.amount.is_zero() {
            return Err(invalid(
                "Досрочный взнос превышает остаток долга с процентами.",
            ));
        }
        if payment.date <= context.through {
            builder.push(payment.date, -payment.amount.amount, "досрочный платёж");
            interest_paid += payment.paid_interest.amount;
        }
    }
    let details = json!({"kind":"new_loan","issued_on":input.issued_on,
        "principal":input.principal,"interest_paid":Money::new(interest_paid,builder.currency),
        "schedule":schedule});
    Ok(builder.result(
        Decimal::ZERO,
        schedule.outstanding_principal.amount,
        schedule.accrued_interest.amount,
        details,
    ))
}

fn asset(
    purchase_on: NaiveDate,
    cost: Money,
    horizon_value: Option<Money>,
    sale: Option<&Sale>,
    context: &Context<'_>,
    mut builder: FlowBuilder<'_>,
) -> Result<Output, ApiError> {
    check_date(purchase_on, context)?;
    check_amount(cost, builder.currency)?;
    builder.push(purchase_on, -cost.amount, "покупка актива");
    let value = match (horizon_value, sale) {
        (Some(value), None) => {
            if !value.amount.is_zero() {
                check_amount(value, builder.currency)?;
            } else if value.currency != builder.currency {
                return Err(invalid("Валюта оценки должна совпадать с валютой счёта."));
            }
            value.amount
        }
        (None, Some(sale)) => {
            check_date(sale.date, context)?;
            if sale.date < purchase_on {
                return Err(invalid("Продажа не может предшествовать покупке."));
            }
            check_amount(sale.proceeds, builder.currency)?;
            builder.push(sale.date, sale.proceeds.amount, "продажа актива");
            Decimal::ZERO
        }
        _ => {
            return Err(invalid(
                "Укажите либо оценку к горизонту, либо полную продажу.",
            ));
        }
    };
    Ok(builder.result(
        value,
        Decimal::ZERO,
        Decimal::ZERO,
        json!({"kind":"asset_purchase","purchase_on":purchase_on,"cost":cost,
            "horizon_value":horizon_value,"sale":sale}),
    ))
}

pub(super) struct ResultSet {
    pub plans: Vec<Plan>,
    pub products: Vec<Value>,
    pub capital_effects: Vec<Value>,
}

pub(super) fn expand(
    products: &[Product],
    context: &Context<'_>,
    used: &mut BTreeSet<Uuid>,
) -> Result<ResultSet, ApiError> {
    if products.len() > 20 {
        return Err(invalid("Не более 20 гипотетических продуктов."));
    }
    let mut result = ResultSet {
        plans: Vec::new(),
        products: Vec::new(),
        capital_effects: Vec::new(),
    };
    let mut totals = BTreeMap::<Currency, Capital>::new();
    for product in products {
        let (id, account_id, label) = match product {
            Product::NewLoan {
                id,
                account_id,
                label,
                ..
            }
            | Product::AssetPurchase {
                id,
                account_id,
                label,
                ..
            } => (*id, *account_id, label),
        };
        if id.is_nil() || !used.insert(id) {
            return Err(invalid("Повторный идентификатор гипотетического продукта."));
        }
        check_label(label)?;
        let currency = account_currency(context, account_id)?;
        let builder = FlowBuilder {
            id,
            account_id,
            label,
            currency,
            flows: Vec::new(),
        };
        let row = match product {
            Product::NewLoan { terms, .. } => loan(terms, context, builder)?,
            Product::AssetPurchase {
                purchase_on,
                cost,
                horizon_value,
                sale,
                ..
            } => asset(
                *purchase_on,
                *cost,
                *horizon_value,
                sale.as_ref(),
                context,
                builder,
            )?,
        };
        for plan in &row.flows {
            if !used.insert(plan.id) {
                return Err(invalid("Конфликт идентификаторов расчётных платежей."));
            }
        }
        let total = totals.entry(currency).or_default();
        total.cash += row.cash;
        total.assets += row.assets;
        total.principal += row.principal;
        total.interest += row.interest;
        result.products.push(row.summary());
        result.plans.extend(row.flows);
    }
    result.capital_effects = totals
        .into_iter()
        .map(|(currency, total)| {
            let money = |amount| Money::new(amount, currency);
            json!({"currency":currency,"cash_effect":money(total.cash),"assets_at_horizon":money(total.assets),
                "principal_at_horizon":money(total.principal),"accrued_interest_at_horizon":money(total.interest),
                "capital_effect":money(total.cash+total.assets-total.principal-total.interest)})
        })
        .collect();
    Ok(result)
}
