mod cash;
mod distributed;
pub(super) mod liquidity;
mod objects;

use std::collections::BTreeMap;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::{Currency, Money};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct BalanceQuery {
    revision: i64,
    on: NaiveDate,
    person_id: Option<Uuid>,
}

#[derive(Clone, Copy)]
struct Scope {
    profile: Uuid,
    situation: Uuid,
    revision: i64,
    date: NaiveDate,
    person: Uuid,
}

#[derive(Clone, Serialize)]
struct Source {
    kind: &'static str,
    id: Uuid,
    label: String,
    revision: Option<i64>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum Component {
    Cash,
    Asset,
    BankDebt,
    Receivable,
    PersonalDebt,
    HeldLiability,
}

#[derive(Serialize)]
struct Line {
    source: Source,
    component: Component,
    valued_on: NaiveDate,
    basis: &'static str,
    gross: Money,
    included: Money,
    // Economic bank share is informative, never subtracted a second time.
    economic_bank_debt: Option<Money>,
    counterparty_id: Option<Uuid>,
}

#[derive(Default, Serialize)]
struct Totals {
    cash: Decimal,
    assets: Decimal,
    bank_debt: Decimal,
    receivables: Decimal,
    personal_debt: Decimal,
    held_liability: Decimal,
    economic_bank_debt: Decimal,
}

struct Report {
    scope: Scope,
    lines: Vec<Line>,
    warnings: Vec<Value>,
    excluded: Vec<Value>,
    reconciliation: Vec<Value>,
    totals: BTreeMap<Currency, Totals>,
}

impl Report {
    fn new(scope: Scope) -> Self {
        Self {
            scope,
            lines: Vec::new(),
            warnings: Vec::new(),
            excluded: Vec::new(),
            reconciliation: Vec::new(),
            totals: BTreeMap::new(),
        }
    }

    fn warn(&mut self, source: &Source, code: &'static str) {
        self.warnings.push(json!({"source":source,"code":code}));
    }

    fn exclude(&mut self, source: &Source, code: &'static str, details: Value) {
        self.excluded
            .push(json!({"source":source,"code":code,"details":details}));
    }

    fn push(&mut self, line: Line) -> Result<(), ApiError> {
        let total = self.totals.entry(line.included.currency).or_default();
        let target = match line.component {
            Component::Cash => &mut total.cash,
            Component::Asset => &mut total.assets,
            Component::BankDebt => &mut total.bank_debt,
            Component::Receivable => &mut total.receivables,
            Component::PersonalDebt => &mut total.personal_debt,
            Component::HeldLiability => &mut total.held_liability,
        };
        *target = target
            .checked_add(line.included.amount)
            .ok_or(ApiError::Internal)?;
        if let Some(economic) = line.economic_bank_debt {
            total.economic_bank_debt = total
                .economic_bank_debt
                .checked_add(economic.amount)
                .ok_or(ApiError::Internal)?;
        }
        self.lines.push(line);
        Ok(())
    }

    fn finish(self, current_revision: i64) -> Result<Json<Value>, ApiError> {
        let mut totals = Vec::new();
        for (currency, total) in self.totals {
            let net = total
                .cash
                .checked_add(total.assets)
                .and_then(|value| value.checked_add(total.receivables))
                .and_then(|value| value.checked_sub(total.bank_debt))
                .and_then(|value| value.checked_sub(total.personal_debt))
                .and_then(|value| value.checked_sub(total.held_liability))
                .ok_or(ApiError::Internal)?;
            totals.push(
                json!({"currency":currency,"cash":total.cash,"assets":total.assets,
                "receivables":total.receivables,"bank_debt":total.bank_debt,
                "economic_bank_debt":total.economic_bank_debt,"personal_debt":total.personal_debt,
                "held_liability":total.held_liability,"net":net}),
            );
        }
        Ok(Json(json!({
            "revision":self.scope.revision,"current_revision":current_revision,
            "on":self.scope.date,"person_id":self.scope.person,
            "basis":"personal_legal_net","source_history":"current_sources",
            "complete":self.warnings.is_empty(),"totals":totals,"lines":self.lines,
            "warnings":self.warnings,"excluded":self.excluded,
            "cash_reconciliation":self.reconciliation
        })))
    }
}

#[derive(Deserialize)]
struct Share {
    person_id: Uuid,
    share_bps: u32,
}

fn share(value: Money, shares: &[Share], person: Uuid) -> Result<Money, ApiError> {
    let weights: Vec<_> = shares.iter().map(|row| row.share_bps).collect();
    let parts = fire_core::allocate_balance(value, &weights).map_err(|_| ApiError::Internal)?;
    Ok(shares
        .iter()
        .zip(parts)
        .find_map(|(row, part)| (row.person_id == person).then_some(part))
        .unwrap_or(Money::new(Decimal::ZERO, value.currency)))
}

async fn authorize(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: Scope,
) -> Result<(i64, NaiveDate), ApiError> {
    let (current, start): (i64, NaiveDate) = sqlx::query_as(
        "SELECT s.revision,r.starts_on FROM financial_situations s
         JOIN financial_situation_revisions r
           ON r.profile_id=s.profile_id AND r.situation_id=s.id AND r.revision=$3
         WHERE s.profile_id=$1 AND s.id=$2",
    )
    .bind(scope.profile)
    .bind(scope.situation)
    .bind(scope.revision)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if scope.date < start {
        return Err(ApiError::Bad("Дата раньше начала ситуации.".into()));
    }
    if scope.person != scope.profile {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_situation_members
             WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
               AND kind='person' AND member_id=$4 AND valid_from<=$5
               AND (valid_until IS NULL OR $5<valid_until))",
        )
        .bind(scope.profile)
        .bind(scope.situation)
        .bind(scope.revision)
        .bind(scope.person)
        .bind(scope.date)
        .fetch_one(&mut **tx)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    Ok((current, start))
}

pub(super) fn routes() -> axum::Router<Cabinet> {
    axum::Router::new()
        .route(
            "/api/v1/cabinet/situations/{id}/balance",
            axum::routing::get(get),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/liquidity",
            axum::routing::get(liquidity::get),
        )
        .merge(liquidity::scenario::routes())
        .merge(liquidity::scenario::saved::routes())
}

async fn get(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(query): Query<BalanceQuery>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    if query.on > Utc::now().date_naive() {
        return Err(ApiError::Bad("Выберите дату не позже сегодняшней.".into()));
    }
    let scope = Scope {
        profile,
        situation: id,
        revision: query.revision,
        date: query.on,
        person: query.person_id.unwrap_or(profile),
    };
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let result = calculate_report(&mut tx, scope).await?;
    tx.commit().await?;
    Ok(result)
}

async fn calculate_report(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    scope: Scope,
) -> Result<Json<Value>, ApiError> {
    let (current, _) = authorize(tx, scope).await?;
    let mut report = Report::new(scope);
    let (cash_objects, exclusive_accounts) = cash::load(tx, &mut report).await?;
    let coverage = distributed::load(tx, &mut report, &exclusive_accounts).await?;
    objects::load(tx, &mut report, &coverage, &cash_objects).await?;
    report.finish(current)
}

pub(super) async fn owned_snapshot(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    profile: Uuid,
    situation: Uuid,
    revision: i64,
    date: NaiveDate,
) -> Result<Value, ApiError> {
    let Json(report) = calculate_report(
        tx,
        Scope {
            profile,
            situation,
            revision,
            date,
            person: profile,
        },
    )
    .await?;
    Ok(report)
}
