mod cash;
mod funding;

use std::collections::BTreeSet;

use chrono::NaiveDate;
use fire_core::{
    Currency, MarginInput, Money, PortfolioInput, PortfolioScenarioInput, PortfolioScenarioPath,
    calculate_portfolio, compare_portfolio_scenarios,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::super::super::Scope;
use super::{ApiError, Change, Context, Effect, Plan, account_currency, invalid};

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Source {
    pub(super) id: Uuid,
    pub(super) label: String,
    pub(super) revision: i64,
    object_revision: i64,
    portfolio_id: Uuid,
    input: Json<PortfolioInput>,
    account_id: Uuid,
    broker_account: String,
    currency: String,
    margin_id: Option<Uuid>,
    margin_revision: Option<i64>,
    margin_value: Option<Decimal>,
    margin_terms: Option<Json<MarginInput>>,
}

impl Source {
    pub(super) fn currency(&self) -> Result<Currency, ApiError> {
        serde_json::from_value(json!(self.currency)).map_err(|_| ApiError::Internal)
    }
}

pub(super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
) -> Result<Vec<Source>, ApiError> {
    let rows: Vec<Source> = sqlx::query_as(include_str!("market.sql"))
        .bind(scope.profile)
        .bind(scope.situation)
        .bind(scope.revision)
        .bind(scope.date)
        .bind(through)
        .bind(scope.person)
        .fetch_all(&mut **tx)
        .await?;
    let mut result = Vec::new();
    for row in rows {
        let c = row.currency()?;
        let input = &row.input.0;
        if input.as_of != scope.date
            || input.trades.iter().any(|trade| {
                trade.date > scope.date
                    || trade.account != row.broker_account
                    || trade.price.currency != c
                    || trade.fee.currency != c
            })
            || input
                .marks
                .iter()
                .any(|mark| mark.date > scope.date || mark.price.currency != c)
            || row
                .margin_terms
                .as_ref()
                .is_some_and(|terms| terms.0.currency != c)
        {
            continue;
        }
        let Ok(value) = calculate_portfolio(input) else {
            continue;
        };
        if value.missing_marks > 0
            || value.positions.iter().any(|position| {
                !position.quantity.is_zero() && position.mark_date != Some(scope.date)
            })
        {
            continue;
        }
        result.push(row);
    }
    Ok(result)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in super::super) struct Amendment {
    pub(super) baseline: PortfolioScenarioPath,
    pub(super) alternative: PortfolioScenarioPath,
    margin: Option<funding::Amendment>,
}

pub(super) fn catalog(context: &Context<'_>) -> Vec<Value> {
    if context.future_postings || context.date >= context.through {
        return Vec::new();
    }
    context.existing.market.iter().filter_map(|row| {
        let currency = row.currency().ok()?;
        if account_currency(context, row.account_id).ok() != Some(currency) {
            return None;
        }
        let value = calculate_portfolio(&row.input.0).ok()?;
        let margin = match (row.margin_id, row.margin_value, &row.margin_terms) {
            (Some(id), Some(amount), Some(terms)) => {
                let tariffs = funding::tariffs(&terms.0, context, &[]).ok()?;
                Some(json!({"id":id,"confirmed_debt":Money::new(amount,currency),"tariffs":tariffs}))
            }
            (None, None, None) => None,
            _ => return None,
        };
        Some(json!({"id":row.id,"label":row.label,"revision":row.revision,"currency":currency,
            "account_id":row.account_id,"broker_account":row.broker_account,
            "positions":value.positions,"margin":margin}))
    }).collect()
}

fn validate_path(
    source: &Source,
    path: &PortfolioScenarioPath,
    currency: Currency,
) -> Result<(), ApiError> {
    if path.trades.iter().any(|trade| {
        trade.account != source.broker_account
            || trade.price.currency != currency
            || trade.fee.currency != currency
    }) || path
        .marks
        .iter()
        .any(|mark| mark.price.currency != currency)
    {
        return Err(invalid(
            "Сделки должны относиться к выбранному брокерскому счёту и валюте.",
        ));
    }
    Ok(())
}

pub(super) fn apply(
    source: &Source,
    amendment: &Amendment,
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Effect, ApiError> {
    let currency = source.currency()?;
    if context.future_postings || account_currency(context, source.account_id)? != currency {
        return Err(invalid(
            "Нужен доступный брокерский счёт без будущих фактических проводок.",
        ));
    }
    validate_path(source, &amendment.baseline, currency)?;
    validate_path(source, &amendment.alternative, currency)?;
    let result = compare_portfolio_scenarios(&PortfolioScenarioInput {
        opening: source.input.0.clone(),
        through: context.through,
        baseline: amendment.baseline.clone(),
        alternative: amendment.alternative.clone(),
    })
    .map_err(|error| invalid(&error.to_string()))?;
    let mut baseline = cash::portfolio_legs(&result.baseline);
    let mut alternative = cash::portfolio_legs(&result.alternative);
    let margin = match (
        source.margin_id,
        source.margin_value,
        &source.margin_terms,
        &amendment.margin,
    ) {
        (None, None, None, None) => None,
        (Some(_), Some(amount), Some(terms), Some(request)) => {
            let comparison =
                funding::compare(amount, &terms.0, request, &result, context, currency)?;
            cash::add_margin(&mut baseline, &request.baseline_movements);
            cash::add_margin(&mut alternative, &request.alternative_movements);
            Some(comparison)
        }
        _ => {
            return Err(invalid(
                "Укажите отдельный остаток начисленных процентов для связанной маржи.",
            ));
        }
    };
    let market = result.deltas.iter().find(|row| row.currency == currency);
    let assets = market.map_or(Decimal::ZERO, |row| row.market_delta.amount);
    let portfolio_cash = market.map_or(Decimal::ZERO, |row| row.cash_delta.amount);
    let debt = margin
        .as_ref()
        .map_or(Decimal::ZERO, |row| row.debt_delta.amount);
    let funding_cash = margin
        .as_ref()
        .map_or(Decimal::ZERO, |row| row.broker_cash_delta.amount);
    let cash_delta = cash::signed(&alternative) - cash::signed(&baseline);
    if cash_delta != portfolio_cash + funding_cash {
        return Err(ApiError::Internal);
    }
    let replaced = cash::replace(
        source,
        &baseline,
        &alternative,
        changes,
        context,
        plans,
        used,
    )?;
    Ok(Effect {
        cash: cash_delta,
        assets,
        debt,
        detail: json!({"kind":"market","account_id":source.account_id,"portfolio":result,
            "margin_id":source.margin_id,"margin":margin,"replaced_plan_ids":replaced,
            "coverage_basis":"explicit_portfolio_collateral_assumption"}),
    })
}
