use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{Currency, Money, PortfolioInput, calculate_portfolio};
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::distributed::Coverage;
use super::{ApiError, Component, Line, Report, Share, Source, share};

#[derive(sqlx::FromRow)]
struct Object {
    id: Uuid,
    kind: String,
    label: String,
    revision: i64,
    archived: bool,
    settings: Option<Value>,
    portfolio_input: Option<Json<PortfolioInput>>,
    portfolio_revision: Option<i64>,
    valued_on: Option<NaiveDate>,
    amount: Option<Decimal>,
    currency: Option<String>,
    contract_person_id: Option<Uuid>,
    shares: Option<Json<Vec<Share>>>,
    linked_loan: Option<Uuid>,
    omitted_margins: i64,
}

fn debt(kind: &str) -> bool {
    matches!(
        kind,
        "loan" | "mortgage" | "margin" | "credit_card" | "installment"
    )
}

fn manual(row: &Object) -> Result<Option<(NaiveDate, Money)>, ApiError> {
    match (row.valued_on, row.amount, &row.currency) {
        (Some(date), Some(amount), Some(code)) => {
            let currency: Currency =
                serde_json::from_value(json!(code)).map_err(|_| ApiError::Internal)?;
            Ok(Some((date, Money::new(amount, currency))))
        }
        (None, None, None) => Ok(None),
        _ => Err(ApiError::Internal),
    }
}

// As in the existing capital summary, contract opening values are not
// evidence of later payments. Margin model balances are not confirmations.
fn initial(row: &Object, on: NaiveDate) -> Option<(NaiveDate, Money)> {
    let settings = row.settings.as_ref()?;
    let date = match row.kind.as_str() {
        "loan" | "mortgage" => &settings["balance_on"],
        "deposit" | "savings" => &settings["terms"]["start"],
        _ => return None,
    };
    let date: NaiveDate = serde_json::from_value(date.clone()).ok()?;
    let value = serde_json::from_value(settings["terms"]["principal"].clone()).ok()?;
    (date <= on).then_some((date, value))
}

fn add_value(
    report: &mut Report,
    row: &Object,
    source: &Source,
    date: NaiveDate,
    value: Money,
    basis: &'static str,
) -> Result<(), ApiError> {
    let Some(shares) = &row.shares else {
        report.warn(source, "missing_ownership");
        return Ok(());
    };
    let economic = share(value, &shares.0, report.scope.person)?;
    let liability = debt(&row.kind);
    let included = if liability {
        Money::new(
            if row.contract_person_id == Some(report.scope.person) {
                value.amount
            } else {
                Decimal::ZERO
            },
            value.currency,
        )
    } else {
        economic
    };
    report.push(Line {
        source: source.clone(),
        component: if liability {
            Component::BankDebt
        } else {
            Component::Asset
        },
        valued_on: date,
        basis,
        gross: value,
        included,
        economic_bank_debt: liability.then_some(economic),
        counterparty_id: if liability {
            row.contract_person_id
        } else {
            None
        },
    })
}

fn portfolio(
    report: &mut Report,
    row: &Object,
    source: &Source,
    input: &PortfolioInput,
    cash_objects: &BTreeSet<Uuid>,
) -> Result<(), ApiError> {
    let mut input = input.clone();
    input.as_of = input.as_of.min(report.scope.date);
    let result = calculate_portfolio(&input).map_err(|_| ApiError::Internal)?;
    if result.missing_marks > 0 {
        report.warn(source, "missing_portfolio_marks");
    }
    if !cash_objects.contains(&row.id) && !input.trades.is_empty() {
        report.warn(source, "portfolio_cash_not_linked");
    }
    let coverage = result.market_coverage();
    if result.valued_market_by_currency.keys().any(|currency| {
        coverage
            .get(currency)
            .and_then(|(date, _)| *date)
            .unwrap_or(input.as_of)
            < report.scope.date
    }) {
        report.warn(source, "stale_portfolio_valuation");
    }
    for value in result.valued_market_by_currency.into_values() {
        let date = coverage
            .get(&value.currency)
            .and_then(|(date, _)| *date)
            .unwrap_or(input.as_of);
        add_value(report, row, source, date, value, "portfolio_marks")?;
    }
    Ok(())
}

pub(super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    report: &mut Report,
    coverage: &BTreeMap<Uuid, Coverage>,
    cash_objects: &BTreeSet<Uuid>,
) -> Result<(), ApiError> {
    let scope = report.scope;
    let rows: Vec<Object> = sqlx::query_as(include_str!("objects.sql"))
        .bind(scope.profile)
        .bind(scope.situation)
        .bind(scope.revision)
        .bind(scope.date)
        .fetch_all(&mut **tx)
        .await?;
    for row in rows {
        let source = Source {
            kind: "object",
            id: row.id,
            label: row.label.clone(),
            revision: Some(row.portfolio_revision.unwrap_or(row.revision)),
        };
        if let Some(bank) = coverage.get(&row.id) {
            report.exclude(
                &source,
                "bank_contract_deduplicated",
                json!({
                    "distributed_loan_id":bank.loan_id,"valued_on":bank.date,
                    "principal":bank.principal,"interest":bank.interest
                }),
            );
            if let Some((date, value)) = manual(&row)?
                && date == bank.date
                && (value.currency != bank.principal.currency
                    || (value.amount != bank.principal.amount
                        && value.amount != bank.principal.amount + bank.interest.amount))
            {
                report.warn(&source, "bank_valuation_disagrees");
            }
            continue;
        }
        if row.archived {
            // Membership, not today's archive flag, determines scope.
            report.warn(&source, "source_archived");
        }
        if row.linked_loan.is_some() {
            report.warn(&source, "distributed_loan_not_in_scope");
        }
        if row.omitted_margins > 0 {
            report.warn(&source, "margin_debt_not_in_scope");
        }
        let daily_savings = row
            .settings
            .as_ref()
            .is_some_and(|settings| settings["type"] == "daily_savings");
        if row.kind == "cash" || daily_savings {
            if !cash_objects.contains(&row.id) {
                report.warn(&source, "cash_account_missing");
            }
            if daily_savings {
                report.warn(&source, "uncredited_savings_interest_excluded");
            }
            continue;
        }
        if let Some(input) = &row.portfolio_input {
            portfolio(report, &row, &source, &input.0, cash_objects)?;
            continue;
        }
        if !debt(&row.kind)
            && !matches!(
                row.kind.as_str(),
                "property" | "deposit" | "savings" | "portfolio"
            )
        {
            report.exclude(&source, "not_a_balance_product", json!(null));
            continue;
        }
        let manual = manual(&row)?;
        let opening = initial(&row, scope.date);
        let (selected, basis) = match (manual, opening) {
            (Some(manual), Some(opening)) if opening.0 > manual.0 => {
                (Some(opening), "opening_balance")
            }
            (Some(manual), _) => (Some(manual), "manual_valuation"),
            (None, opening) => (opening, "opening_balance"),
        };
        if let Some((date, value)) = selected {
            if date < scope.date {
                report.warn(&source, "stale_valuation");
            }
            add_value(report, &row, &source, date, value, basis)?;
        } else {
            report.warn(&source, "missing_valuation");
        }
    }
    Ok(())
}
