pub(super) mod distribution;
pub(super) mod existing;
mod products;
pub(in super::super) mod saved;

use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use fire_core::{Currency, Flow, Money};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{ApiError, Cabinet, LiquidityQuery, data::Plan, evaluate, model};

const MAX_CHANGES: usize = 100;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in super::super::super) struct Request {
    revision: i64,
    as_of: NaiveDate,
    through: NaiveDate,
    person_id: Option<Uuid>,
    baseline_token: Option<String>,
    #[serde(default)]
    changes: Vec<Change>,
    #[serde(default)]
    products: Vec<products::Product>,
    #[serde(default)]
    amendments: Vec<existing::Amendment>,
    #[serde(default)]
    distributed_amendments: Vec<distribution::Amendment>,
    #[serde(default)]
    stress_cases: Vec<model::StressCase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    funding: Option<existing::funding::Request>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    ReplacePlan {
        plan_id: Uuid,
        due_on: NaiveDate,
        remaining: Money,
    },
    OmitPlan {
        plan_id: Uuid,
    },
    AddFlow {
        id: Uuid,
        account_id: Uuid,
        date: NaiveDate,
        direction: Flow,
        amount: Money,
        label: String,
    },
    Transfer {
        id: Uuid,
        from_account_id: Uuid,
        to_account_id: Uuid,
        date: NaiveDate,
        amount: Money,
        label: String,
    },
}

pub(super) struct Context<'a> {
    pub accounts: &'a [model::Account],
    pub plans: &'a [Plan],
    pub reserves: &'a BTreeMap<Currency, Decimal>,
    pub date: NaiveDate,
    pub through: NaiveDate,
    pub token: String,
    pub existing: &'a existing::Sources,
    pub distributions: &'a [distribution::Source],
    pub future_postings: bool,
    pub funding: Option<&'a existing::funding::Prepared>,
}

pub(in super::super::super) fn routes() -> axum::Router<Cabinet> {
    axum::Router::new().route(
        "/api/v1/cabinet/situations/{id}/scenario-preview",
        axum::routing::post(preview),
    )
}

async fn preview(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    calculate_preview(cabinet, headers, id, request).await
}

async fn calculate_preview(
    cabinet: Cabinet,
    headers: HeaderMap,
    id: Uuid,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    let query = LiquidityQuery {
        revision: request.revision,
        as_of: request.as_of,
        from: request.as_of,
        through: request.through,
        person_id: request.person_id,
    };
    evaluate(cabinet, headers, id, query, Some(request)).await
}

pub(super) async fn prepare_funding(
    conn: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: super::Scope,
    request: &Request,
) -> Result<Option<existing::funding::Prepared>, ApiError> {
    let Some(funding) = &request.funding else {
        return Ok(None);
    };
    if scope.person != scope.profile || !request.changes.is_empty() || !request.products.is_empty()
    {
        return Err(invalid(
            "CFIN допускает отдельные существующие продукты, но не ручную замену планов или новые продукты. Нужен собственный денежный контур.",
        ));
    }
    Ok(Some(
        existing::funding::prepare(
            conn,
            scope.profile,
            scope.situation,
            scope.revision,
            scope.date,
            funding,
        )
        .await?,
    ))
}

pub(super) fn token(value: &Value) -> Result<String, ApiError> {
    let bytes = serde_json::to_vec(value).map_err(|_| ApiError::Internal)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn invalid(message: &str) -> ApiError {
    ApiError::Bad(message.into())
}

fn check_amount(value: Money, currency: Currency) -> Result<(), ApiError> {
    if value.currency != currency
        || value.amount <= Decimal::ZERO
        || value.amount > Decimal::from(1_000_000_000_000u64)
        || value.amount.normalize().scale() > 2
    {
        return Err(invalid("Проверьте сумму и валюту изменения."));
    }
    Ok(())
}

fn check_date(date: NaiveDate, context: &Context<'_>) -> Result<(), ApiError> {
    if !(context.date..=context.through).contains(&date) {
        return Err(invalid("Дата изменения вне горизонта сценария."));
    }
    Ok(())
}

fn check_label(label: &str) -> Result<(), ApiError> {
    if label.trim().is_empty() || label.chars().count() > 120 || label.contains('\0') {
        return Err(invalid("Проверьте название события сценария."));
    }
    Ok(())
}

fn account_currency(context: &Context<'_>, id: Uuid) -> Result<Currency, ApiError> {
    context
        .accounts
        .iter()
        .find(|account| account.id == id)
        .map(|account| account.opening.currency)
        .ok_or_else(|| invalid("Счёт не входит в доступный денежный контур."))
}

fn claim_id(
    used: &mut BTreeSet<Uuid>,
    existing: &BTreeSet<Uuid>,
    id: Uuid,
    must_exist: bool,
) -> Result<(), ApiError> {
    if id.is_nil() || existing.contains(&id) != must_exist || !used.insert(id) {
        return Err(invalid(
            "Неизвестный или повторный идентификатор изменения.",
        ));
    }
    Ok(())
}

fn apply(
    changes: &[Change],
    context: &Context<'_>,
) -> Result<(Vec<Plan>, Vec<model::Transfer>), ApiError> {
    let existing: BTreeSet<_> = context.plans.iter().map(|plan| plan.id).collect();
    let mut used = BTreeSet::new();
    let mut plans: BTreeMap<_, _> = context
        .plans
        .iter()
        .cloned()
        .map(|plan| (plan.id, plan))
        .collect();
    let mut transfers = Vec::new();
    for change in changes {
        match change {
            Change::ReplacePlan {
                plan_id,
                due_on,
                remaining,
            } => {
                claim_id(&mut used, &existing, *plan_id, true)?;
                check_date(*due_on, context)?;
                let plan = plans.get_mut(plan_id).ok_or(ApiError::Internal)?;
                check_amount(*remaining, plan.currency)?;
                // Replace only the unpaid amount, preserve the account and direction.
                plan.due_on = *due_on;
                plan.remaining = remaining.amount;
                plan.amount = if plan.amount.is_sign_negative() {
                    -remaining.amount
                } else {
                    remaining.amount
                };
            }
            Change::OmitPlan { plan_id } => {
                claim_id(&mut used, &existing, *plan_id, true)?;
                plans.remove(plan_id);
            }
            Change::AddFlow {
                id,
                account_id,
                date,
                direction,
                amount,
                label,
            } => {
                claim_id(&mut used, &existing, *id, false)?;
                check_date(*date, context)?;
                check_label(label)?;
                check_amount(*amount, account_currency(context, *account_id)?)?;
                plans.insert(
                    *id,
                    Plan {
                        id: *id,
                        account_id: *account_id,
                        label: label.clone(),
                        due_on: *date,
                        currency: amount.currency,
                        amount: if *direction == Flow::Out {
                            -amount.amount
                        } else {
                            amount.amount
                        },
                        remaining: amount.amount,
                    },
                );
            }
            Change::Transfer {
                id,
                from_account_id,
                to_account_id,
                date,
                amount,
                label,
            } => {
                claim_id(&mut used, &existing, *id, false)?;
                check_date(*date, context)?;
                check_label(label)?;
                if from_account_id == to_account_id {
                    return Err(invalid("Выберите два разных счёта."));
                }
                check_amount(*amount, account_currency(context, *from_account_id)?)?;
                check_amount(*amount, account_currency(context, *to_account_id)?)?;
                transfers.push(model::Transfer {
                    id: *id,
                    from_account_id: *from_account_id,
                    to_account_id: *to_account_id,
                    date: *date,
                    amount: *amount,
                    label: label.clone(),
                });
            }
        }
    }
    let mut plans: Vec<_> = plans.into_values().collect();
    plans.sort_by_key(|plan| (plan.due_on, plan.id));
    Ok((plans, transfers))
}

pub(super) fn compare(request: &Request, context: &Context<'_>) -> Result<Value, ApiError> {
    if request.changes.len() > MAX_CHANGES {
        return Err(invalid("Не более 100 изменений в сценарии."));
    }
    if (!request.changes.is_empty()
        || !request.products.is_empty()
        || !request.amendments.is_empty()
        || !request.distributed_amendments.is_empty()
        || !request.stress_cases.is_empty()
        || request.funding.is_some()
        || request.baseline_token.is_some())
        && request.baseline_token.as_deref() != Some(context.token.as_str())
    {
        return Err(ApiError::Conflict);
    }
    let (mut plans, transfers) = apply(&request.changes, context)?;
    let mut used: BTreeSet<_> = context
        .plans
        .iter()
        .chain(&plans)
        .map(|row| row.id)
        .collect();
    used.extend(transfers.iter().map(|row| row.id));
    let products = products::expand(&request.products, context, &mut used)?;
    plans.extend(products.plans);
    let (existing_effects, existing_totals) = existing::apply(
        &request.amendments,
        &request.changes,
        context,
        &mut plans,
        &mut used,
    )?;
    let distributed = distribution::apply(
        &request.distributed_amendments,
        &request.changes,
        context,
        &mut plans,
        &mut used,
    )?;
    let funding_effect = context
        .funding
        .map(|prepared| {
            existing::funding::apply(
                prepared,
                &request.amendments,
                context,
                &mut plans,
                &mut used,
            )
        })
        .transpose()?;
    let distributed_baseline = if distributed.effects.is_empty() {
        None
    } else {
        Some(model::project(
            context.accounts,
            context.plans,
            &distributed.baseline_reserves,
            context.date,
        )?)
    };
    plans.sort_by_key(|row| (row.due_on, row.id));
    let alternative = model::project_with_transfers(
        context.accounts,
        &plans,
        &distributed.alternative_reserves,
        context.date,
        &transfers,
    )?;
    let stress = model::stress(
        &request.stress_cases,
        context.accounts,
        &plans,
        &distributed.alternative_reserves,
        context.date,
        context.through,
        &transfers,
    )?;
    Ok(json!({
        "baseline_token":context.token,"accounts":context.accounts,
        "stress_cases":stress,
        "changes":request.changes,"alternative_plans":plans,"transfers":transfers,
        "alternative":alternative,"saved":false,"contract_effects":false,
        "funding_effect":funding_effect,"funding":request.funding,
        "scope":if request.funding.is_some() && (!request.amendments.is_empty() || !request.distributed_amendments.is_empty()) {"cash_and_combined_products"} else if request.funding.is_some() {"cash_and_combined_financing"} else if !request.distributed_amendments.is_empty() {"cash_and_distributed_products"} else if !request.amendments.is_empty() {"cash_and_existing_products"} else if request.products.is_empty() {"cash_only"} else {"cash_and_new_products"},
        "distributed_sources":distribution::catalog(context)?,
        "distributed_amendments":request.distributed_amendments,
        "distributed_effects":distributed.effects,"distributed_baseline":distributed_baseline,
        "existing_sources":existing::catalog(context),"market_sources":existing::market_catalog(context),"amendments":request.amendments,
        "existing_effects":existing_effects,"existing_totals":existing_totals,
        "product_assumptions":request.products,"products":products.products,
        "capital_effects":products.capital_effects,"capital_basis":"incremental_new_products_only"
    }))
}
