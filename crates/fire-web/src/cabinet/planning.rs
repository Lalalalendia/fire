use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Json, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::Currency;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::ledger::{Entry, NewOperation, write_operation};
use super::{ApiError, Cabinet, auth, label};

#[derive(Deserialize)]
pub(super) struct NewGoal {
    label: String,
    currency: Currency,
    starts_on: NaiveDate,
    ends_on: NaiveDate,
    target: Decimal,
}

pub(super) async fn add_goal(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<NewGoal>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let label = label(&input.label)?;
    if input.starts_on > input.ends_on
        || input.target <= Decimal::ZERO
        || input.target > Decimal::from(1_000_000_000_000u64)
        || input.target.normalize().scale() > 2
    {
        return Err(ApiError::Bad("Проверьте даты и целевую сумму.".into()));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO income_goals (profile_id,id,label,currency,starts_on,ends_on,target) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(owner).bind(id).bind(label).bind(json!(input.currency).as_str()).bind(input.starts_on).bind(input.ends_on).bind(input.target)
        .execute(&cabinet.pool).await?;
    Ok(Json(json!({"id":id})))
}

pub(super) async fn goals(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows=sqlx::query_scalar::<_,Value>(
        "SELECT to_jsonb(g)-'profile_id' || jsonb_build_object('target',g.target::text,'earned',(
            SELECT coalesce(-sum(e.amount),0)::text
            FROM ledger_entries e JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
            JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
            WHERE e.profile_id=g.profile_id AND a.kind='income' AND a.currency=g.currency
              AND o.happened_on BETWEEN g.starts_on AND least(g.ends_on,$2)
         )) FROM income_goals g WHERE g.profile_id=$1 ORDER BY ends_on,id LIMIT 200"
    ).bind(owner).bind(Utc::now().date_naive()).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub(super) struct ImportInput {
    source: String,
    currency: Currency,
    csv: String,
    commit: bool,
}

#[derive(Deserialize)]
struct CsvRow {
    id: String,
    date: NaiveDate,
    label: String,
    from: String,
    to: String,
    amount: String,
}

pub(super) async fn import_csv(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<ImportInput>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let source = label(&input.source)?;
    let mut tx = cabinet.pool.begin().await?;
    let accounts:Vec<(String,Uuid)>=sqlx::query_as(
        "SELECT label,id FROM ledger_accounts WHERE profile_id=$1 AND currency=$2 AND system_key IS NULL"
    ).bind(owner).bind(json!(input.currency).as_str()).fetch_all(&mut *tx).await?;
    let mut names = BTreeMap::new();
    for (name, id) in accounts {
        names
            .entry(name)
            .and_modify(|candidate| *candidate = None)
            .or_insert(Some(id));
    }
    let account = |name: &str, index| {
        names.get(name).and_then(|id|*id).ok_or_else(||
        ApiError::Bad(format!("Строка {index}: счёт должен существовать под уникальным названием в выбранной валюте.")))
    };
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(b';')
        .trim(csv::Trim::All)
        .from_reader(input.csv.trim_start_matches('\u{feff}').as_bytes());
    let mut operations = Vec::new();
    let mut seen = BTreeSet::new();
    for (index, row) in reader.deserialize::<CsvRow>().enumerate() {
        let line = index + 2;
        if index >= 300 {
            return Err(ApiError::Bad("Импортируйте до 300 операций за раз.".into()));
        }
        let row = row.map_err(|_| {
            ApiError::Bad(format!("Строка {line}: проверьте дату и структуру CSV."))
        })?;
        let amount: Decimal = row
            .amount
            .replace(',', ".")
            .parse()
            .map_err(|_| ApiError::Bad(format!("Строка {line}: проверьте сумму.")))?;
        if amount <= Decimal::ZERO
            || row.id.is_empty()
            || row.id.len() > 120
            || !seen.insert(row.id.clone())
        {
            return Err(ApiError::Bad(format!(
                "Строка {line}: нужен уникальный идентификатор операции и положительная сумма."
            )));
        }
        let id = Uuid::new_v5(
            &Uuid::NAMESPACE_OID,
            &serde_json::to_vec(&(owner, source, row.id)).map_err(|_| ApiError::Internal)?,
        );
        let from = account(&row.from, line)?;
        let to = account(&row.to, line)?;
        write_operation(
            &mut tx,
            owner,
            NewOperation {
                id,
                happened_on: row.date,
                label: row.label.clone(),
                entries: vec![
                    Entry {
                        account_id: from,
                        amount: -amount,
                    },
                    Entry {
                        account_id: to,
                        amount,
                    },
                ],
            },
        )
        .await?;
        operations.push(json!({"id":id,"date":row.date,"label":row.label,"from":row.from,"to":row.to,"amount":amount}));
    }
    if operations.is_empty() {
        return Err(ApiError::Bad("В CSV нет операций.".into()));
    }
    if input.commit {
        tx.commit().await?;
    } else {
        tx.rollback().await?;
    }
    Ok(Json(
        json!({"committed":input.commit,"count":operations.len(),"operations":operations}),
    ))
}
