//! Read-only, revision-bound scenario inputs from private saved objects.
mod coverage;
mod history;
mod target;

use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{NaiveDate, Utc};
use fire_core::{
    BondDefinition, BondIncomeHolding, BondMortgageInput, BondMortgageIssue,
    BondMortgageWithholding, Currency, DatedLoanTerms, Money, OfzBudgetChange, OfzQuote,
    PortfolioInput, calculate_portfolio, compare_bond_mortgage,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use crate::tools::BOND_SCENARIO_SLOTS;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/bond-mortgage-loans", get(loans))
        .route(
            "/api/v1/cabinet/portfolios/{id}/bond-mortgage",
            get(load).post(compare),
        )
        .route(
            "/api/v1/cabinet/portfolios/{id}/bond-coverage",
            post(coverage::cover),
        )
        .route(
            "/api/v1/cabinet/portfolios/{id}/bond-target",
            post(target::target),
        )
}

#[derive(Deserialize)]
pub(super) struct Selection {
    loan: Uuid,
    as_of: Option<NaiveDate>,
    candidates: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct DefinitionRow {
    id: Uuid,
    revision: i64,
    archived: bool,
    definition: sqlx::types::Json<BondDefinition>,
}

#[derive(Serialize, Deserialize)]
struct CashRow {
    broker_account: String,
    cash_account_id: Uuid,
    balance: Money,
}

#[derive(Serialize)]
struct Sources {
    portfolio_id: Uuid,
    portfolio_label: String,
    portfolio_revision: i64,
    loan_id: Uuid,
    loan_label: String,
    loan_revision: i64,
    as_of: NaiveDate,
    loan: DatedLoanTerms,
    opening_principal: Money,
    opening_accrued_interest: Money,
    verified_payment_dates: usize,
    holdings: Vec<BondIncomeHolding>,
    definitions: Vec<DefinitionRow>,
    candidate_ids: Vec<Uuid>,
    cash_accounts: Vec<CashRow>,
    unbound_accounts: Vec<(String, Currency)>,
    other_positions: usize,
    margin_linked: bool,
}

impl Sources {
    fn token(&self) -> Result<String, ApiError> {
        let bytes = serde_json::to_vec(self).map_err(|_| ApiError::Internal)?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }
}

fn bad(message: &str) -> ApiError {
    ApiError::Bad(message.into())
}

pub(super) async fn loans(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'label',label,'revision',revision,
            'balance_on',settings->'balance_on','principal',settings#>'{terms,principal}')
         FROM financial_objects WHERE profile_id=$1 AND NOT archived
         AND kind IN ('loan','mortgage') AND settings->>'type'='dated_loan'
         ORDER BY label,id LIMIT 200",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

async fn sources(
    cabinet: &Cabinet,
    owner: Uuid,
    id: Uuid,
    loan_id: Uuid,
    requested_date: Option<NaiveDate>,
    candidates: &[Uuid],
) -> Result<Sources, ApiError> {
    if candidates.len() > 16 {
        return Err(bad("Не более 16 дополнительных выпусков."));
    }
    let candidate_ids: BTreeSet<_> = candidates.iter().copied().collect();
    if candidate_ids.len() != candidates.len() {
        return Err(bad("Повтор дополнительного выпуска."));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (portfolio_label, mut portfolio, portfolio_revision): (
        String,
        sqlx::types::Json<PortfolioInput>,
        i64,
    ) = sqlx::query_as(
        "SELECT label,input,revision FROM private_portfolios WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let (loan_label, settings, loan_revision): (String, Value, i64) = sqlx::query_as(
        "SELECT label,settings,revision FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND NOT archived AND kind IN ('loan','mortgage')
         AND settings->>'type'='dated_loan'",
    )
    .bind(owner)
    .bind(loan_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let mut loan: DatedLoanTerms =
        serde_json::from_value(settings["terms"].clone()).map_err(|_| ApiError::Internal)?;
    let as_of = requested_date.unwrap_or(loan.issued_on);
    if as_of < loan.issued_on || (as_of > loan.issued_on && as_of > Utc::now().date_naive()) {
        return Err(bad("Дата сценария вне подтверждаемого периода кредита."));
    }
    if as_of > loan.issued_on && portfolio.0.as_of < as_of {
        return Err(bad(
            "Сначала обновите дату оценки сохранённого портфеля до даты сценария.",
        ));
    }
    loan.as_of = Some(as_of);
    if loan.principal.currency != Currency::Rub {
        return Err(bad("Сравнение пока поддерживает только рублёвые кредиты."));
    }
    let (opening_principal, opening_accrued_interest, verified_payment_dates) =
        history::verify(&mut tx, owner, loan_id, &settings, &loan, as_of).await?;
    portfolio.0.as_of = as_of;
    let value =
        calculate_portfolio(&portfolio.0).map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut holdings = Vec::new();
    let mut accounts = BTreeSet::new();
    let mut other_positions = 0;
    for position in value.positions {
        if position.quantity.is_zero() {
            continue;
        }
        if !position.instrument.starts_with("bond:") {
            other_positions += 1;
            continue;
        }
        accounts.insert((position.account, position.currency));
        holdings.push(BondIncomeHolding {
            instrument: position.instrument,
            currency: position.currency,
            quantity: position.quantity,
        });
    }
    let mut ids: BTreeSet<_> = holdings
        .iter()
        .filter_map(|row| Uuid::parse_str(row.instrument.strip_prefix("bond:")?).ok())
        .collect();
    ids.extend(candidate_ids.iter().copied());
    if ids.len() > 16 {
        return Err(bad(
            "Для сравнения выберите портфель не более чем из 16 выпусков.",
        ));
    }
    let ids: Vec<_> = ids.into_iter().collect();
    let definitions: Vec<DefinitionRow> = sqlx::query_as(
        "SELECT DISTINCT ON (id) id,revision,archived,definition FROM private_bond_definitions
         WHERE profile_id=$1 AND id=ANY($2) ORDER BY id,revision DESC",
    )
    .bind(owner)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    if definitions.len() != ids.len() {
        return Err(ApiError::NotFound);
    }
    if definitions
        .iter()
        .any(|row| row.archived && candidate_ids.contains(&row.id))
    {
        return Err(bad("Архивный выпуск нельзя выбрать для новой покупки."));
    }
    let cash: Vec<sqlx::types::Json<CashRow>> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'broker_account',b.broker_account,'cash_account_id',b.cash_account_id,
            'balance',jsonb_build_object('amount',
               coalesce(sum(e.amount) FILTER (WHERE o.happened_on<=$3),0)::text,
               'currency',b.currency))
         FROM portfolio_cash_accounts b
         LEFT JOIN ledger_entries e ON e.profile_id=b.profile_id AND e.account_id=b.cash_account_id
         LEFT JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         WHERE b.profile_id=$1 AND b.portfolio_id=$2
         GROUP BY b.broker_account,b.currency,b.cash_account_id
         ORDER BY b.broker_account,b.currency,b.cash_account_id",
    )
    .bind(owner)
    .bind(id)
    .bind(as_of)
    .fetch_all(&mut *tx)
    .await?;
    let cash_accounts: Vec<_> = cash.into_iter().map(|row| row.0).collect();
    let unbound_accounts = accounts
        .into_iter()
        .filter(|(account, currency)| {
            !cash_accounts
                .iter()
                .any(|row| &row.broker_account == account && row.balance.currency == *currency)
        })
        .collect();
    let margin_linked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_margin_links m
         JOIN financial_portfolio_objects l ON l.profile_id=m.profile_id
             AND l.object_id=m.portfolio_object_id
         WHERE l.profile_id=$1 AND l.portfolio_id=$2)",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Sources {
        portfolio_id: id,
        portfolio_label,
        portfolio_revision,
        loan_id,
        loan_label,
        loan_revision,
        as_of,
        loan,
        opening_principal,
        opening_accrued_interest,
        verified_payment_dates,
        holdings,
        definitions,
        candidate_ids: candidate_ids.into_iter().collect(),
        cash_accounts,
        unbound_accounts,
        other_positions,
        margin_linked,
    })
}

pub(super) async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(selection): Query<Selection>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let candidates = selection
        .candidates
        .as_deref()
        .filter(|value| !value.is_empty())
        .map(|value| {
            value
                .split(',')
                .map(|id| Uuid::parse_str(id).map_err(|_| bad("Код выпуска.")))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    let source = sources(
        &cabinet,
        owner,
        id,
        selection.loan,
        selection.as_of,
        &candidates,
    )
    .await?;
    Ok(Json(json!({"token":source.token()?,"source":source})))
}

#[derive(Deserialize)]
struct Assumption {
    instrument: String,
    quotes: Vec<OfzQuote>,
    withholding: BondMortgageWithholding,
}

#[derive(Deserialize)]
pub(super) struct Compare {
    loan: Uuid,
    as_of: Option<NaiveDate>,
    token: String,
    #[serde(default)]
    candidates: Vec<Uuid>,
    horizon_months: u32,
    extra_budget: Money,
    reserve: Money,
    mixed_share_bps: u32,
    include_cash: bool,
    #[serde(default)]
    allow_bond_only: bool,
    #[serde(default)]
    allow_forced_sale: bool,
    #[serde(default)]
    mixed_coupons_to_loan: bool,
    #[serde(default)]
    budget_changes: Vec<OfzBudgetChange>,
    issues: Vec<Assumption>,
}

pub(super) async fn compare(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Compare>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let slot = BOND_SCENARIO_SLOTS
        .try_acquire()
        .map_err(|_| ApiError::ScenarioBusy)?;
    let source = sources(
        &cabinet,
        owner,
        id,
        request.loan,
        request.as_of,
        &request.candidates,
    )
    .await?;
    let token = source.token()?;
    if token != request.token {
        return Err(ApiError::Conflict);
    }
    let total_cash = selected_cash(&source, request.include_cash, request.allow_bond_only)?;
    let c = source.loan.principal.currency;
    if request.reserve.currency != c
        || request.reserve.amount.is_sign_negative()
        || request.reserve.amount > total_cash
    {
        return Err(bad(
            "Резерв должен быть частью выбранного денежного остатка.",
        ));
    }
    let issues = resolve_assumptions(&source, request.issues)?;
    let input = BondMortgageInput {
        loan: source.loan.clone(),
        horizon_months: request.horizon_months,
        extra_budget: request.extra_budget,
        opening_cash: Money::new(total_cash - request.reserve.amount, c),
        reserve: request.reserve,
        mixed_share_bps: request.mixed_share_bps,
        allow_forced_sale: request.allow_forced_sale,
        mixed_coupons_to_loan: request.mixed_coupons_to_loan,
        budget_changes: request.budget_changes,
        holdings: source.holdings.clone(),
        issues,
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        compare_bond_mortgage(input)
    })
    .await
    .map_err(|_| ApiError::Internal)?
    .map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Json(json!({
        "token":token,"source":source,"included_cash":Money::new(total_cash,c),
        "reserve":request.reserve,"result":result,
    })))
}

fn selected_cash(
    source: &Sources,
    include_cash: bool,
    allow_bond_only: bool,
) -> Result<Decimal, ApiError> {
    if source.margin_linked {
        return Err(bad(
            "Сначала отделите портфель с маржинальным долгом от сценария.",
        ));
    }
    if source.other_positions != 0 && !allow_bond_only {
        return Err(bad(
            "Подтвердите исключение из сценария других ценных бумаг.",
        ));
    }
    let c = source.loan.principal.currency;
    let total_cash = if include_cash {
        if !source.unbound_accounts.is_empty() {
            return Err(bad(
                "Остатки брокерских счетов неизвестны: привяжите деньги или явно исключите их.",
            ));
        }
        if source
            .cash_accounts
            .iter()
            .any(|row| row.balance.currency != c || row.balance.amount.is_sign_negative())
        {
            return Err(bad("Нужны неотрицательные рублёвые денежные остатки."));
        }
        source
            .cash_accounts
            .iter()
            .map(|row| row.balance.amount)
            .sum()
    } else {
        Decimal::ZERO
    };
    Ok(total_cash)
}

fn resolve_assumptions(
    source: &Sources,
    rows: Vec<Assumption>,
) -> Result<Vec<BondMortgageIssue>, ApiError> {
    if rows.len() > 16 {
        return Err(bad("Не более 16 выпусков."));
    }
    let mut assumptions = BTreeMap::new();
    for row in rows {
        if assumptions.insert(row.instrument.clone(), row).is_some() {
            return Err(bad("Повтор предпосылок выпуска."));
        }
    }
    let mut issues = Vec::new();
    for row in &source.definitions {
        let instrument = format!("bond:{}", row.id);
        let assumption = assumptions
            .remove(&instrument)
            .ok_or_else(|| bad("Укажите предпосылки цены и удержаний для каждого выпуска."))?;
        issues.push(BondMortgageIssue {
            instrument,
            definition: row.definition.0.clone(),
            quotes: assumption.quotes,
            withholding: assumption.withholding,
        });
    }
    if !assumptions.is_empty() {
        return Err(bad("Выпуск не входит в сохранённый снимок."));
    }
    Ok(issues)
}
