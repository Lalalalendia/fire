use std::collections::BTreeMap;

use axum::extract::{Json, Query, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::{
    Currency, Money, PortfolioInput, allocate_balance, allocate_money, calculate_portfolio,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::{asset_kind, report_currency};

#[derive(Deserialize)]
pub(super) struct ReportQuery {
    date: NaiveDate,
    person_id: Option<Uuid>,
    currency: Option<Currency>,
    #[serde(default)]
    allow_older: bool,
}

#[derive(sqlx::FromRow)]
struct ObjectRow {
    id: Uuid,
    kind: String,
    label: String,
    settings: Option<Value>,
    portfolio_input: Option<Value>,
    linked_margin: bool,
    valued_on: Option<NaiveDate>,
    amount: Option<Decimal>,
    currency: Option<String>,
    contract_person_id: Uuid,
    shares: Value,
}

#[derive(Deserialize)]
struct Share {
    person_id: Uuid,
    share_bps: u32,
}

#[derive(sqlx::FromRow)]
struct CashRow {
    account_id: Uuid,
    account_label: String,
    currency: String,
    balance: Decimal,
    person_id: Uuid,
    object_id: Option<Uuid>,
    object_label: Option<String>,
    object_kind: Option<String>,
    shares: Option<Value>,
}

#[derive(Default, Serialize)]
pub(super) struct Totals {
    pub(super) cash: Decimal,
    pub(super) assets: Decimal,
    pub(super) debt: Decimal,
    pub(super) contract_debt: Decimal,
}

fn currency(value: &str) -> Result<Currency, ApiError> {
    serde_json::from_value(json!(value)).map_err(|_| ApiError::Internal)
}

fn snapshot(row: &ObjectRow) -> Result<Option<(NaiveDate, Money)>, ApiError> {
    match (&row.valued_on, &row.amount, &row.currency) {
        (Some(date), Some(amount), Some(code)) => {
            Ok(Some((*date, Money::new(*amount, currency(code)?))))
        }
        (None, None, None) => Ok(None),
        _ => Err(ApiError::Internal),
    }
}

/// Initial contract values are user-entered snapshots, not proof that
/// subsequent scheduled payments were made. Never infer actual balances
/// from the forecast; a later explicitly entered valuation wins.
fn initial(row: &ObjectRow) -> Option<(NaiveDate, Money)> {
    let settings = row.settings.as_ref()?;
    let date = match row.kind.as_str() {
        "loan" | "mortgage" => &settings["balance_on"],
        "deposit" | "savings" => &settings["terms"]["start"],
        "margin" => {
            let terms = &settings["terms"];
            return Some((
                serde_json::from_value(terms["start"].clone()).ok()?,
                serde_json::from_value(terms["balances"][0]["debt"].clone()).ok()?,
            ));
        }
        _ => return None,
    };
    Some((
        serde_json::from_value(date.clone()).ok()?,
        serde_json::from_value(settings["terms"]["principal"].clone()).ok()?,
    ))
}

fn value_at(row: &ObjectRow, date: NaiveDate) -> Result<Option<(NaiveDate, Money)>, ApiError> {
    let manual = snapshot(row)?;
    // A linked margin's calculation is a scenario, not a confirmed balance.
    let initial = if row.linked_margin {
        None
    } else {
        initial(row).filter(|(on, _)| *on <= date)
    };
    Ok(match (manual, initial) {
        (Some(manual), Some(initial)) if initial.0 > manual.0 => Some(initial),
        (Some(manual), _) => Some(manual),
        (None, initial) => initial,
    })
}

pub(super) async fn report(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(query): Query<ReportQuery>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if query.date > Utc::now().date_naive() {
        return Err(ApiError::Bad("Оценка доступна на дату факта.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    if let Some(person) = query.person_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_people WHERE profile_id=$1 AND id=$2)",
        )
        .bind(owner)
        .bind(person)
        .fetch_one(&mut *tx)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    let cash = sqlx::query_as::<_, CashRow>(
        "SELECT a.id AS account_id,a.label AS account_label,a.currency,b.balance,
                coalesce(a.person_id,a.profile_id) AS person_id,
                c.object_id,o.label AS object_label,o.kind AS object_kind,own.shares
         FROM ledger_accounts a
         LEFT JOIN financial_cash_objects c
           ON c.profile_id=a.profile_id AND c.account_id=a.id AND c.linked_on<=$2
         LEFT JOIN financial_objects o ON o.profile_id=c.profile_id AND o.id=c.object_id
         CROSS JOIN LATERAL (
             SELECT coalesce(sum(e.amount),0) AS balance FROM ledger_entries e
             JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
             WHERE e.profile_id=a.profile_id AND e.account_id=a.id AND op.happened_on<=$2
         ) b
         LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps)
                              ORDER BY s.person_id) AS shares
             FROM financial_object_shares s
             WHERE s.profile_id=c.profile_id AND s.object_id=c.object_id
               AND s.ownership_revision=(
                   SELECT revision FROM financial_ownership_sets
                   WHERE profile_id=c.profile_id AND object_id=c.object_id AND effective_on<=$2
                   ORDER BY effective_on DESC,revision DESC LIMIT 1)
         ) own ON c.object_id IS NOT NULL
         WHERE a.profile_id=$1 AND a.kind='cash'
           AND ($3::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$3 OR c.object_id IS NOT NULL)
         ORDER BY a.id",
    ).bind(owner).bind(query.date).bind(query.person_id).fetch_all(&mut *tx).await?;
    let rows = sqlx::query_as::<_, ObjectRow>(
        "SELECT o.id,o.kind,o.label,o.settings,p.input AS portfolio_input,(m.margin_id IS NOT NULL) AS linked_margin,v.valued_on,v.amount,v.currency,own.contract_person_id,
             (SELECT jsonb_agg(jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps)
                 ORDER BY s.person_id) FROM financial_object_shares s WHERE s.profile_id=o.profile_id
                   AND s.object_id=coalesce(m.portfolio_object_id,o.id) AND s.ownership_revision=own.revision) AS shares
         FROM financial_objects o
         LEFT JOIN financial_margin_links m ON m.profile_id=o.profile_id AND m.margin_id=o.id
         LEFT JOIN financial_portfolio_objects l ON l.profile_id=o.profile_id AND l.object_id=o.id
         LEFT JOIN private_portfolios p ON p.profile_id=l.profile_id AND p.id=l.portfolio_id
         JOIN LATERAL (SELECT revision,contract_person_id FROM financial_ownership_sets
             WHERE profile_id=o.profile_id AND object_id=coalesce(m.portfolio_object_id,o.id) AND effective_on<=$2
             ORDER BY effective_on DESC,revision DESC LIMIT 1) own ON true
         LEFT JOIN LATERAL (SELECT valued_on,amount,currency FROM eligible_financial_object_valuations
             WHERE profile_id=o.profile_id AND object_id=o.id AND valued_on<=$2
             ORDER BY valued_on DESC LIMIT 1) v ON true
         WHERE o.profile_id=$1 AND NOT coalesce((
             SELECT archived FROM financial_object_archive_days
             WHERE profile_id=o.profile_id AND object_id=o.id AND effective_on<=$2
             ORDER BY effective_on DESC LIMIT 1
         ),false)
           AND coalesce(o.settings->>'type','') <> 'daily_savings'
           AND CASE WHEN o.kind IN ('loan','mortgage') AND o.settings->>'loan_origin'='original'
               THEN coalesce((o.settings->>'balance_on')::date<=$2,true) ELSE true END
           AND o.kind IN ('property','deposit','savings','portfolio','loan','mortgage','credit_card','installment','margin')
         ORDER BY o.id LIMIT 1001",
    ).bind(owner).bind(query.date).fetch_all(&mut *tx).await?;
    let legacy: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ledger_accounts a WHERE a.profile_id=$1 AND a.kind IN ('asset','debt')
         AND (a.system_key IS NULL OR a.system_key NOT LIKE 'portfolio:%')
         AND ($3::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$3)
         AND EXISTS (SELECT 1 FROM ledger_entries e JOIN ledger_operations o
             ON o.profile_id=e.profile_id AND o.id=e.operation_id
             WHERE e.profile_id=a.profile_id AND e.account_id=a.id AND o.happened_on <= $2)",
    )
    .bind(owner)
    .bind(query.date)
    .bind(query.person_id)
    .fetch_one(&mut *tx)
    .await?;
    let rates = if let Some(currency) = query.currency {
        Some(
            report_currency::load_rates(&mut tx, owner, query.date, currency, query.allow_older)
                .await?,
        )
    } else {
        None
    };
    tx.commit().await?;
    if rows.len() > 1000 {
        return Err(ApiError::Bad(
            "Слишком много объектов для одной сводки.".into(),
        ));
    }
    let mut totals: BTreeMap<Currency, Totals> = BTreeMap::new();
    let mut details = Vec::new();
    for row in cash {
        let value = Money::new(row.balance, currency(&row.currency)?);
        let liquid = query.person_id.is_none_or(|person| person == row.person_id);
        let allocated = cash_share(&row, query.person_id, value)?;
        if !liquid && allocated.is_none() {
            continue;
        }
        let amount = allocated.unwrap_or_default();
        let entry = totals.entry(value.currency).or_default();
        if liquid {
            entry.cash += row.balance;
        }
        if amount.is_sign_negative() {
            entry.debt -= amount;
        } else {
            entry.assets += amount;
        }
        if let (Some(id), Some(label)) = (row.object_id, row.object_label) {
            details.push(json!({"id":id,"kind":row.object_kind.as_deref().unwrap_or("cash"),"label":label,"value":value,
                "allocated":Money::new(amount,value.currency),"valued_on":query.date,
                "partial":false,"contract_debt":null}));
        } else if !amount.is_zero() {
            // A movement may legitimately precede the cash object's link date.
            // Retain its historical balance under the underlying ledger account.
            details.push(
                json!({"id":row.account_id,"kind":"cash","label":row.account_label,"value":value,
                "allocated":Money::new(amount,value.currency),"valued_on":query.date,
                "partial":false,"contract_debt":null,"unlinked_account":true}),
            );
        }
    }
    let mut missing = 0;
    let mut stale = 0;
    for row in rows {
        let debt = asset_kind(&row.kind).ok_or(ApiError::Internal)?;
        let shares: Vec<Share> =
            serde_json::from_value(row.shares.clone()).map_err(|_| ApiError::Internal)?;
        let in_share = query
            .person_id
            .is_none_or(|person| shares.iter().any(|share| share.person_id == person));
        let contract = debt
            && query
                .person_id
                .is_none_or(|person| row.contract_person_id == person);
        if !in_share && !contract {
            continue;
        }
        let (values, unvalued, partial) = if let Some(input) = &row.portfolio_input {
            let mut input: PortfolioInput =
                serde_json::from_value(input.clone()).map_err(|_| ApiError::Internal)?;
            input.as_of = input.as_of.min(query.date);
            let result =
                calculate_portfolio(&input).map_err(|error| ApiError::Bad(error.to_string()))?;
            if result.positions.is_empty() {
                details.push(json!({"id":row.id,"kind":row.kind,"label":row.label,"value":null,
                    "allocated":null,"contract_debt":null,"valued_on":input.as_of,"partial":false,"empty_portfolio":true}));
                continue;
            }
            let coverage = result.market_coverage();
            let missing: Vec<_> = coverage
                .iter()
                .filter(|(_, (date, count))| *count > 0 && date.is_none())
                .map(|(currency, _)| *currency)
                .collect();
            let values = result
                .valued_market_by_currency
                .into_values()
                .filter_map(|value| {
                    let (date, count) = coverage.get(&value.currency).copied().unwrap_or_default();
                    if count > 0 && date.is_none() {
                        return None;
                    }
                    Some((date.unwrap_or(input.as_of), value, count > 0))
                })
                .collect::<Vec<_>>();
            (values, missing, result.missing_marks > 0)
        } else {
            (
                value_at(&row, query.date)?
                    .into_iter()
                    .map(|(date, value)| (date, value, false))
                    .collect(),
                Vec::new(),
                false,
            )
        };
        if partial && !values.is_empty() {
            missing += 1;
        }
        for currency in &unvalued {
            details.push(json!({"id":row.id,"kind":row.kind,"label":row.label,"value":null,
                "allocated":null,"contract_debt":null,"valued_on":null,"partial":true,"currency":currency}));
        }
        if values.is_empty() {
            missing += 1;
            if !unvalued.is_empty() {
                continue;
            }
            details.push(
                json!({"id":row.id,"kind":row.kind,"label":row.label,"value":null,
                "allocated":null,"contract_debt":null,"valued_on":null,"partial":partial}),
            );
            continue;
        }
        if values.iter().any(|(date, _, _)| *date < query.date) {
            stale += 1;
        }
        let weights: Vec<_> = shares.iter().map(|share| share.share_bps).collect();
        for (date, value, partial) in values {
            let parts = allocate_money(value, &weights)
                .map_err(|error| ApiError::Bad(error.to_string()))?;
            let amount: Decimal = shares
                .iter()
                .zip(parts)
                .filter(|(share, _)| {
                    query
                        .person_id
                        .is_none_or(|person| share.person_id == person)
                })
                .map(|(_, part)| part.amount)
                .sum();
            let entry = totals.entry(value.currency).or_default();
            if debt {
                entry.debt += amount;
            } else {
                entry.assets += amount;
            }
            if contract {
                entry.contract_debt += value.amount;
            }
            details.push(
                json!({"id":row.id,"kind":row.kind,"label":row.label,"value":value,
            "allocated":Money::new(amount,value.currency),"valued_on":date,"partial":partial,
            "contract_debt":contract.then_some(value)}),
            );
        }
    }
    let converted = rates.map(|rates| rates.report(&totals)).transpose()?;
    let totals: Vec<_> = totals
        .into_iter()
        .map(|(currency, total)| {
            json!({"currency":currency,"cash":total.cash,"assets":total.assets,
                "debt":total.debt,"net":total.assets-total.debt,"contract_debt":total.contract_debt})
        })
        .collect();
    Ok(Json(
        json!({"date":query.date,"person_id":query.person_id,"totals":totals,
        "details":details,"missing":missing,"stale":stale,"legacy_non_cash_accounts":legacy,
        "report_currency":converted}),
    ))
}

fn cash_share(
    row: &CashRow,
    person: Option<Uuid>,
    value: Money,
) -> Result<Option<Decimal>, ApiError> {
    let Some(person) = person else {
        return Ok(Some(value.amount));
    };
    let Some(shares) = &row.shares else {
        return Ok((person == row.person_id).then_some(value.amount));
    };
    let shares: Vec<Share> =
        serde_json::from_value(shares.clone()).map_err(|_| ApiError::Internal)?;
    let Some(index) = shares.iter().position(|share| share.person_id == person) else {
        return Ok(None);
    };
    let weights: Vec<_> = shares.iter().map(|share| share.share_bps).collect();
    let parts =
        allocate_balance(value, &weights).map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Some(parts[index].amount))
}
