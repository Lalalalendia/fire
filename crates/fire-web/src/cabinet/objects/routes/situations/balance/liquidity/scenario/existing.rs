pub(in super::super) mod funding;
mod loan;
mod market;
mod statement;

use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{Currency, LoanRateChange, Money, ScheduledLoanPrepayment};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::super::Scope;
use super::{ApiError, Change, Context, Plan, account_currency, check_amount, check_date, invalid};

#[derive(Deserialize, Serialize)]
struct LinkedPlan {
    id: Uuid,
    account_id: Uuid,
    due_on: NaiveDate,
    amount: Decimal,
    generated: bool,
    matched_at_fact: Decimal,
    matched_total: Decimal,
}

#[derive(sqlx::FromRow)]
struct RawSource {
    id: Uuid,
    kind: String,
    label: String,
    revision: i64,
    amount: Decimal,
    currency: String,
    settings: Option<Value>,
    binding_account: Option<Uuid>,
    collateral: bool,
    future_actuals: bool,
    linked_plans: Json<Vec<LinkedPlan>>,
}

#[derive(Serialize)]
pub(in super::super) struct Source {
    id: Uuid,
    kind: String,
    label: String,
    revision: i64,
    value: Money,
    settings: Option<Value>,
    binding_account: Option<Uuid>,
    collateral: bool,
    future_actuals: bool,
    linked_plans: Vec<LinkedPlan>,
}

#[derive(Default, Serialize)]
pub(in super::super) struct Sources {
    contracts: Vec<Source>,
    market: Vec<market::Source>,
}

pub(in super::super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
) -> Result<Sources, ApiError> {
    let rows: Vec<RawSource> = sqlx::query_as(include_str!("existing.sql"))
        .bind(scope.profile)
        .bind(scope.situation)
        .bind(scope.revision)
        .bind(scope.date)
        .bind(through)
        .bind(scope.person)
        .fetch_all(&mut **tx)
        .await?;
    let contracts = rows
        .into_iter()
        .map(|row| {
            let currency: Currency =
                serde_json::from_value(json!(row.currency)).map_err(|_| ApiError::Internal)?;
            Ok(Source {
                id: row.id,
                kind: row.kind,
                label: row.label,
                revision: row.revision,
                value: Money::new(row.amount, currency),
                settings: row.settings,
                binding_account: row.binding_account,
                collateral: row.collateral,
                future_actuals: row.future_actuals,
                linked_plans: row.linked_plans.0,
            })
        })
        .collect::<Result<Vec<_>, ApiError>>()?;
    Ok(Sources {
        contracts,
        market: market::load(tx, scope, through).await?,
    })
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sale {
    account_id: Uuid,
    date: NaiveDate,
    proceeds: Money,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Amendment {
    Loan {
        object_id: Uuid,
        #[serde(default)]
        rate_changes: Vec<LoanRateChange>,
        #[serde(default)]
        prepayments: Vec<ScheduledLoanPrepayment>,
    },
    Property {
        object_id: Uuid,
        horizon_value: Option<Money>,
        sale: Option<Sale>,
    },
    Market {
        object_id: Uuid,
        market: Box<market::Amendment>,
    },
    StatementDebt {
        object_id: Uuid,
        statement: Box<statement::Request>,
    },
}

impl Amendment {
    pub(super) fn object_id(&self) -> Uuid {
        match self {
            Self::Loan { object_id, .. }
            | Self::Property { object_id, .. }
            | Self::Market { object_id, .. }
            | Self::StatementDebt { object_id, .. } => *object_id,
        }
    }
}

struct Effect {
    cash: Decimal,
    assets: Decimal,
    debt: Decimal,
    detail: Value,
}

#[derive(Default)]
struct Totals {
    cash: Decimal,
    assets: Decimal,
    debt: Decimal,
}

pub(super) fn catalog(context: &Context<'_>) -> Vec<Value> {
    context.existing.contracts.iter().map(|source| {
        let statement_debt = statement::eligible(source);
        let eligible_account = !statement_debt && source.binding_account.is_some_and(|id|
            account_currency(context, id).ok() == Some(source.value.currency));
        let statement_plans: Vec<_> = source.linked_plans.iter().filter(|row|
            statement_debt && row.due_on > context.date).collect();
        json!({"id":source.id,"kind":source.kind,"label":source.label,"revision":source.revision,
            "value":source.value,"binding_account":source.binding_account,
            "loan_account_eligible":eligible_account,"sale_blocked":sale_blocked(source),
            "statement_debt_eligible":statement_debt,"statement_debt_plans":statement_plans,
            "future_actuals":source.future_actuals})
    }).collect()
}

pub(super) fn market_catalog(context: &Context<'_>) -> Vec<Value> {
    market::catalog(context)
}

fn sale_blocked(source: &Source) -> bool {
    source.collateral
        || source.future_actuals
        || source.linked_plans.iter().any(|plan| {
            plan.matched_at_fact < plan.amount.abs() || plan.matched_total != plan.matched_at_fact
        })
}

fn future(date: NaiveDate, context: &Context<'_>) -> Result<(), ApiError> {
    check_date(date, context)?;
    if date <= context.date {
        return Err(invalid(
            "Изменение существующего продукта должно быть после даты факта.",
        ));
    }
    Ok(())
}

fn generated(
    source: &Source,
    account_id: Uuid,
    date: NaiveDate,
    amount: Decimal,
    reason: &str,
    used: &mut BTreeSet<Uuid>,
) -> Result<Plan, ApiError> {
    let key = format!("sit-07d:{reason}:{date}");
    let id = Uuid::new_v5(&source.id, key.as_bytes());
    if !used.insert(id) {
        return Err(invalid(
            "Конфликт идентификаторов платежей существующего продукта.",
        ));
    }
    Ok(Plan {
        id,
        account_id,
        label: format!("{} · {}", source.label, reason),
        due_on: date,
        currency: source.value.currency,
        amount,
        remaining: amount.abs(),
    })
}

fn property(
    source: &Source,
    horizon_value: Option<Money>,
    sale: Option<&Sale>,
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Effect, ApiError> {
    if source.kind != "property" || source.future_actuals {
        return Err(invalid("Недвижимость недоступна для изменения в сценарии."));
    }
    let currency = source.value.currency;
    let (cash, end) = match (horizon_value, sale) {
        (Some(value), None) => {
            if value.amount.is_zero() {
                if value.currency != currency {
                    return Err(invalid("Валюта оценки должна совпадать с исходной."));
                }
            } else {
                check_amount(value, currency)?;
            }
            (Decimal::ZERO, value.amount)
        }
        (None, Some(sale)) => {
            if sale_blocked(source) {
                return Err(invalid(
                    "Продажа недоступна: есть залог, будущие операции или неисполненные планы.",
                ));
            }
            future(sale.date, context)?;
            check_amount(sale.proceeds, currency)?;
            if account_currency(context, sale.account_id)? != currency {
                return Err(invalid(
                    "Валюта денежного счёта должна совпадать с валютой актива.",
                ));
            }
            plans.push(generated(
                source,
                sale.account_id,
                sale.date,
                sale.proceeds.amount,
                "продажа",
                used,
            )?);
            (sale.proceeds.amount, Decimal::ZERO)
        }
        _ => return Err(invalid("Укажите либо новую оценку, либо полную продажу.")),
    };
    Ok(Effect {
        cash,
        assets: end - source.value.amount,
        debt: Decimal::ZERO,
        detail: json!({"kind":"property","opening_value":source.value,
            "baseline_value":source.value,"alternative_value":Money::new(end,currency),"sale":sale}),
    })
}

pub(super) fn apply(
    amendments: &[Amendment],
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    if amendments.len() > 20 {
        return Err(invalid("Не более 20 изменяемых существующих продуктов."));
    }
    let mut objects = BTreeSet::new();
    let mut results = Vec::new();
    let mut totals = BTreeMap::<Currency, Totals>::new();
    for amendment in amendments {
        let id = amendment.object_id();
        if !objects.insert(id) {
            return Err(invalid("Повтор изменения существующего продукта."));
        }
        let (label, revision, currency, effect) = match amendment {
            Amendment::Market { market, .. } => {
                let source = context
                    .existing
                    .market
                    .iter()
                    .find(|source| source.id == id)
                    .ok_or_else(|| invalid("Портфель не входит в подтверждённый контур."))?;
                let effect = market::apply(source, market, changes, context, plans, used)?;
                (
                    source.label.as_str(),
                    source.revision,
                    source.currency()?,
                    effect,
                )
            }
            _ => {
                let source = context
                    .existing
                    .contracts
                    .iter()
                    .find(|source| source.id == id)
                    .ok_or_else(|| invalid("Нужен собственный продукт с оценкой на дату факта."))?;
                let effect = match amendment {
                    Amendment::Loan {
                        rate_changes,
                        prepayments,
                        ..
                    } => loan::apply(
                        source,
                        rate_changes,
                        prepayments,
                        changes,
                        context,
                        plans,
                        used,
                    )?,
                    Amendment::Property {
                        horizon_value,
                        sale,
                        ..
                    } => property(source, *horizon_value, sale.as_ref(), context, plans, used)?,
                    Amendment::StatementDebt { statement, .. } => statement::apply(
                        source, statement, changes, context, plans, used,
                    )?,
                    Amendment::Market { .. } => return Err(ApiError::Internal),
                };
                (
                    source.label.as_str(),
                    source.revision,
                    source.value.currency,
                    effect,
                )
            }
        };
        let money = |amount| Money::new(amount, currency);
        let total = totals.entry(currency).or_default();
        total.cash += effect.cash;
        total.assets += effect.assets;
        total.debt += effect.debt;
        results.push(json!({"object_id":id,"label":label,"revision":revision,
            "cash_delta":money(effect.cash),"assets_delta":money(effect.assets),
            "debt_delta":money(effect.debt),
            "capital_delta":money(effect.cash+effect.assets-effect.debt),"details":effect.detail}));
    }
    let totals = totals.into_iter().map(|(currency,total)| {
        let money = |amount| Money::new(amount,currency);
        json!({"currency":currency,"cash_delta":money(total.cash),"assets_delta":money(total.assets),
            "debt_delta":money(total.debt),"capital_delta":money(total.cash+total.assets-total.debt)})
    }).collect();
    Ok((results, totals))
}
