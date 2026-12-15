mod data;
mod model;
pub(in super::super) mod scenario;
mod sources;

use std::collections::BTreeMap;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::{Currency, Money};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, Report, Scope, auth, authorize, cash, distributed};

#[derive(Clone, Copy, Deserialize)]
pub(in super::super) struct LiquidityQuery {
    revision: i64,
    as_of: NaiveDate,
    from: NaiveDate,
    through: NaiveDate,
    person_id: Option<Uuid>,
}

pub(in super::super) async fn get(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<LiquidityQuery>,
) -> Result<Json<Value>, ApiError> {
    evaluate(cabinet, headers, id, query, None).await
}

async fn evaluate(
    cabinet: Cabinet,
    headers: HeaderMap,
    id: Uuid,
    query: LiquidityQuery,
    scenario: Option<scenario::Request>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    if query.as_of > Utc::now().date_naive()
        || !(0..=366).contains(&(query.as_of - query.from).num_days())
        || !(0..=366).contains(&(query.through - query.as_of).num_days())
    {
        return Err(ApiError::Bad(
            "Проверьте даты: история и прогноз до 366 дней каждый.".into(),
        ));
    }
    let scope = Scope {
        profile,
        situation: id,
        revision: query.revision,
        date: query.as_of,
        person: query.person_id.unwrap_or(profile),
    };
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (current, start) = authorize(&mut tx, scope).await?;
    if query.from < start {
        return Err(ApiError::Bad("Период раньше начала ситуации.".into()));
    }
    let mut accounts = Vec::new();
    let mut excluded = Vec::new();
    let mut warnings = Vec::new();
    for row in cash::accounts(&mut tx, scope).await? {
        // Economic shares are not unrestricted spending rights. Only an
        // account of the selected person, with no other recorded owner, is
        // admitted to this intentionally conservative liquidity model.
        if !row.exclusive(scope.person) {
            excluded.push(
                json!({"id":row.id,"label":row.label,"currency":row.currency,
                "balance":row.balance,"reason":"not_exclusively_owned"}),
            );
            continue;
        }
        let currency: Currency =
            serde_json::from_value(json!(row.currency)).map_err(|_| ApiError::Internal)?;
        accounts.push(model::Account {
            id: row.id,
            label: row.label,
            opening: Money::new(row.balance, currency),
        });
    }
    if accounts.is_empty() {
        warnings.push("no_eligible_cash_accounts");
    }
    if !excluded.is_empty() {
        warnings.push("shared_or_other_accounts_excluded");
    }
    let ids: Vec<_> = accounts.iter().map(|account| account.id).collect();
    let actual = data::actual(&mut tx, scope, query.from, &ids).await?;
    let plans = data::plans(&mut tx, scope, query.through, &ids).await?;
    let diagnostics = data::diagnostics(&mut tx, scope, query.through, &ids).await?;
    if diagnostics.uncovered_plans > 0 {
        warnings.push("plans_outside_cash_scope");
    }
    if diagnostics.debt_products > 0 {
        warnings.push("contract_payments_require_explicit_plans");
    }
    if diagnostics.distributed_loans > 0 {
        warnings.push("distributed_plans_require_explicit_account_plans");
    }
    if diagnostics.membership_changes > 0 {
        warnings.push("future_membership_not_applied");
    }
    if diagnostics.future_postings > 0 {
        warnings.push("future_ledger_entries_excluded");
    }
    let mut distribution = Report::new(scope);
    let exclusive_accounts = ids.iter().copied().collect();
    distributed::load(&mut tx, &mut distribution, &exclusive_accounts).await?;
    let reserves: BTreeMap<Currency, Decimal> = distribution
        .totals
        .into_iter()
        .filter_map(|(currency, total)| {
            (!total.held_liability.is_zero()).then_some((currency, total.held_liability))
        })
        .collect();
    if !reserves.is_empty() {
        warnings.push("held_funds_conservative_reserve");
    }
    let sources = if scenario.is_some() {
        sources::load(&mut tx, scope, query.through).await?
    } else {
        sources::Sources::default()
    };
    let funding = if let Some(request) = &scenario {
        scenario::prepare_funding(&mut tx, scope, request).await?
    } else {
        None
    };
    tx.commit().await?;
    let projection = model::project(&accounts, &plans, &reserves, scope.date)?;
    let comparison = if let Some(request) = scenario {
        let identity = json!({
            "version":"sit-10-v1","profile":scope.profile,"situation":scope.situation,
            "revision":scope.revision,"current_revision":current,"person":scope.person,
            "as_of":scope.date,"through":query.through,"accounts":accounts,
            "plans":plans,"reserves":reserves,"diagnostics":diagnostics,"existing":sources.existing,"distributions":sources.distributions,
            "warnings":warnings,"distributed_warnings":distribution.warnings,
            "cash_reconciliation":distribution.reconciliation
        });
        let token = scenario::token(&identity)?;
        Some(scenario::compare(
            &request,
            &scenario::Context {
                accounts: &accounts,
                plans: &plans,
                reserves: &reserves,
                date: scope.date,
                through: query.through,
                token,
                existing: &sources.existing,
                distributions: &sources.distributions,
                future_postings: diagnostics.future_postings > 0,
                funding: funding.as_ref(),
            },
        )?)
    } else {
        None
    };
    Ok(Json(json!({
        "revision":scope.revision,"current_revision":current,"person_id":scope.person,
        "as_of":scope.date,"from":query.from,"through":query.through,
        "basis":"fixed_owned_cash_accounts","source_history":"current_sources",
        "complete":warnings.is_empty() && distribution.warnings.is_empty(),
        "warnings":warnings,"distributed_warnings":distribution.warnings,
        "excluded_accounts":excluded,"diagnostics":diagnostics,
        "cash_reconciliation":distribution.reconciliation,
        "actual":actual,"plans":plans,"projection":projection,
        "scenario":comparison
    })))
}
