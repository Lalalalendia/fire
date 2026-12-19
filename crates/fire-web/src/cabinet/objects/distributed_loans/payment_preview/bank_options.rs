use axum::Router;
use axum::extract::{Json, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::NaiveDate;
use fire_core::{
    DatedLoanTerms, DistributedLoanTerms, InterestDayCount, LoanRateChange, LoanTerms, Money,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, Page, auth};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BankSettings {
    Loan {
        terms: LoanTerms,
        balance_on: NaiveDate,
    },
    DatedLoan {
        terms: DatedLoanTerms,
    },
}

#[derive(Serialize)]
struct Opening {
    principal: Money,
    balance_on: NaiveDate,
    annual_percent: Decimal,
    day_count: Option<InterestDayCount>,
    rate_changes: Vec<LoanRateChange>,
}

fn opening(settings: Option<&Value>) -> Result<Option<Opening>, ApiError> {
    let Some(settings) = settings else {
        return Ok(None);
    };
    let settings = serde_json::from_value::<BankSettings>(settings.clone())
        .map_err(|_| ApiError::Bad("Не удалось прочитать условия банковского кредита.".into()))?;
    Ok(Some(match settings {
        BankSettings::Loan { terms, balance_on } => Opening {
            principal: terms.principal,
            annual_percent: terms.annual_percent,
            balance_on,
            day_count: None,
            rate_changes: Vec::new(),
        },
        BankSettings::DatedLoan { terms } => Opening {
            principal: terms.principal,
            annual_percent: terms.annual_percent,
            balance_on: terms.issued_on,
            day_count: Some(terms.day_count),
            rate_changes: terms.rate_changes,
        },
    }))
}

pub(super) fn check(
    settings: Option<&Value>,
    terms: &DistributedLoanTerms,
) -> Result<(), ApiError> {
    let Some(mut bank) = opening(settings)? else {
        // The card has no saved terms; there is nothing to compare against yet.
        return Ok(());
    };
    let mut rates = terms.rate_changes.clone();
    bank.rate_changes
        .sort_unstable_by_key(|row| row.effective_on);
    rates.sort_unstable_by_key(|row| row.effective_on);
    if bank.principal != terms.principal
        || bank.balance_on != terms.balance_on
        || bank.annual_percent != terms.annual_percent
        || bank.day_count.is_some_and(|basis| basis != terms.day_count)
        || bank.rate_changes != rates
    {
        return Err(ApiError::Bad(
            "Сумма, валюта, дата начала и ставки распределения должны совпадать с банковским договором.".into(),
        ));
    }
    Ok(())
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new().route("/api/v1/cabinet/distributed-loans/bank-options", get(list))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<(Uuid, String, Option<DbJson<Value>>)> = sqlx::query_as(
        "SELECT o.id,o.label,o.settings FROM financial_objects o
         WHERE o.profile_id=$1 AND NOT o.archived AND o.kind IN ('loan','mortgage')
           AND ($2::uuid IS NULL OR o.id>$2)
           AND NOT EXISTS (SELECT 1 FROM distributed_loan_contracts d
                           WHERE d.profile_id=o.profile_id AND d.bank_object_id=o.id)
         ORDER BY o.id LIMIT 101",
    )
    .bind(profile)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().map(|row| row.0)
    } else {
        None
    };
    let banks: Vec<Value> = rows
        .into_iter()
        .map(|(id, label, settings)| {
            let terms = opening(settings.as_ref().map(|json| &json.0))?;
            Ok(json!({"id":id,"label":label,"opening":terms}))
        })
        .collect::<Result<_, ApiError>>()?;
    Ok(Json(json!({"banks":banks,"next_cursor":next})))
}
