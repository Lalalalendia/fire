use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{NaiveDate, Utc};
use fire_core::Currency;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::ledger::{Entry, NewOperation, write_operation_outcome};
use super::{ApiError, Cabinet, auth, label};

mod history;
mod identity;
mod statement;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/goals", get(goals).post(add_goal))
        .route("/api/v1/cabinet/import", post(import_csv))
        .route("/api/v1/cabinet/import/batches", get(history::list))
        .route(
            "/api/v1/cabinet/import/batches/{id}/reverse",
            post(history::reverse),
        )
        .route("/api/v1/cabinet/import/batches/{id}", get(history::detail))
        .route("/api/v1/cabinet/import/reconcile", post(history::reconcile))
        .route("/api/v1/cabinet/import/columns", post(import_columns))
}

#[derive(Deserialize)]
pub(super) struct NewGoal {
    request_id: Option<Uuid>,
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
    let mut tx = cabinet.pool.begin().await?;
    let payload = json!([
        label,
        input.currency,
        input.starts_on,
        input.ends_on,
        input.target.normalize()
    ]);
    if let Some(response) =
        super::journal_receipts::replay(&mut tx, owner, "goal", input.request_id, &payload).await?
    {
        return Ok(Json(response));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO income_goals (profile_id,id,label,currency,starts_on,ends_on,target) VALUES($1,$2,$3,$4,$5,$6,$7)")
        .bind(owner).bind(id).bind(label).bind(json!(input.currency).as_str()).bind(input.starts_on).bind(input.ends_on).bind(input.target)
        .execute(&mut *tx).await?;
    let result = json!({"id":id});
    super::journal_receipts::save(&mut tx, owner, "goal", input.request_id, &payload, &result)
        .await?;
    tx.commit().await?;
    Ok(Json(result))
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
    #[serde(default)]
    preview_token: Option<String>,
    #[serde(default)]
    mapping: Option<statement::Mapping>,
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

struct Account {
    label: String,
    kind: String,
}

struct ResolvedRow {
    id: String,
    date: NaiveDate,
    label: String,
    from: Uuid,
    to: Uuid,
    amount: Decimal,
}

fn legacy_rows(
    csv: &str,
    accounts: &BTreeMap<Uuid, Account>,
) -> Result<Vec<ResolvedRow>, ApiError> {
    let mut names = BTreeMap::new();
    for (id, account) in accounts {
        names
            .entry(account.label.as_str())
            .and_modify(|candidate| *candidate = None)
            .or_insert(Some(*id));
    }
    let account = |name: &str, index| {
        names.get(name).and_then(|id|*id).ok_or_else(||
        ApiError::Bad(format!("Строка {index}: счёт должен существовать под уникальным названием в выбранной валюте.")))
    };
    let mut reader = statement::reader(csv, statement::Delimiter::Semicolon)?;
    let mut rows = Vec::new();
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
        rows.push(ResolvedRow {
            id: row.id,
            date: row.date,
            label: row.label,
            from: account(&row.from, line)?,
            to: account(&row.to, line)?,
            amount,
        });
    }
    Ok(rows)
}

#[derive(Deserialize)]
pub(super) struct ColumnInput {
    csv: String,
    delimiter: statement::Delimiter,
}

pub(super) async fn import_columns(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<ColumnInput>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    auth::profile(&cabinet, &headers).await?;
    let mut reader = statement::reader(&input.csv, input.delimiter)?;
    let columns = statement::columns(&mut reader)?;
    Ok(Json(json!({"columns": columns})))
}

pub(super) async fn import_csv(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<ImportInput>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let source = label(&input.source)?;
    if input.mapping.is_some() && input.commit && input.preview_token.is_none() {
        return Err(ApiError::Bad(
            "Сначала выполните предпросмотр банковской выписки.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    // Different CSV formats may refer to the same bank row via different
    // namespaces. Resolve and write in one transaction per profile.
    sqlx::query("SELECT id FROM profiles WHERE id=$1 FOR NO KEY UPDATE")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    let currency = json!(input.currency);
    let account_rows:Vec<(Uuid,String,String)>=sqlx::query_as(
        "SELECT id,label,kind FROM ledger_accounts WHERE profile_id=$1 AND currency=$2 AND system_key IS NULL"
    ).bind(owner).bind(currency.as_str()).fetch_all(&mut *tx).await?;
    let accounts: BTreeMap<_, _> = account_rows
        .into_iter()
        .map(|(id, label, kind)| (id, Account { label, kind }))
        .collect();
    let rows = match &input.mapping {
        Some(mapping) => statement::rows(
            &input.csv,
            mapping,
            &accounts,
            currency.as_str().unwrap_or_default(),
        )?,
        None => legacy_rows(&input.csv, &accounts)?,
    };
    let mut operations = Vec::new();
    let mut outcomes = Vec::new();
    let mut created_ids = Vec::new();
    let mut seen = BTreeSet::new();
    for (index, row) in rows.into_iter().enumerate() {
        let line = index + 2;
        let amount = row.amount.normalize();
        if amount <= Decimal::ZERO
            || row.id.is_empty()
            || row.id.len() > 120
            || !seen.insert(row.id.clone())
        {
            return Err(ApiError::Bad(format!(
                "Строка {line}: нужен уникальный идентификатор операции и положительная сумма."
            )));
        }
        let id = identity::operation_id(
            &mut tx,
            owner,
            source,
            &row,
            input
                .mapping
                .as_ref()
                .map(|mapping| mapping.statement_account),
        )
        .await?;
        let from = row.from;
        let to = row.to;
        let row_label = label(&row.label)?;
        let created = write_operation_outcome(
            &mut tx,
            owner,
            NewOperation {
                id,
                happened_on: row.date,
                label: row_label.to_owned(),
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
        if !created {
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
            )
            .bind(owner)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
            let reversed: bool = sqlx::query_scalar("SELECT import_operation_reversed($1,$2)")
                .bind(owner)
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
            if reversed {
                return Err(ApiError::Bad(
                    "В выписке есть отменённая операция. Повторный импорт отменённых строк пока не поддерживается.".into(),
                ));
            }
        }
        let mut operation = json!({"id":id,"date":row.date,"label":row_label,"from":accounts[&from].label,"to":accounts[&to].label,"from_id":from,"to_id":to,"amount":amount});
        if input.mapping.is_some() {
            operation["source_id"] = json!(row.id);
        }
        operations.push(operation);
        outcomes.push(created);
        if created {
            created_ids.push(id);
        }
    }
    if operations.is_empty() {
        return Err(ApiError::Bad("В CSV нет операций.".into()));
    }
    // The fingerprint covers the resolved account IDs, not just their labels.
    // Exclude the new/existing flag so a lost commit receipt can be retried safely.
    // It is a consistency check, not an authorization credential.
    let bytes = serde_json::to_vec(&(owner, source, &input.currency, &operations))
        .map_err(|_| ApiError::Internal)?;
    let preview_token = format!("{:x}", Sha256::digest(bytes));
    if input.commit
        && input
            .preview_token
            .as_ref()
            .is_some_and(|expected| expected != &preview_token)
    {
        return Err(ApiError::Bad(
            "Состав импорта изменился. Выполните предпросмотр заново.".into(),
        ));
    }
    // A preview runs the same deferred ledger constraints as a real commit.
    sqlx::query("SET CONSTRAINTS ALL IMMEDIATE")
        .execute(&mut *tx)
        .await?;
    let new_count = outcomes.iter().filter(|created| **created).count();
    let existing_count = operations.len() - new_count;
    for (operation, created) in operations.iter_mut().zip(outcomes) {
        operation["status"] = json!(if created { "new" } else { "existing" });
    }
    let batch_id = if input.commit {
        let batch_id = history::record(
            &mut tx,
            owner,
            source,
            currency.as_str().unwrap_or_default(),
            &preview_token,
            &created_ids,
        )
        .await?;
        tx.commit().await?;
        batch_id
    } else {
        tx.rollback().await?;
        None
    };
    Ok(Json(json!({
        "committed": input.commit,
        "batch_id": batch_id,
        "count": operations.len(),
        "new_count": new_count,
        "existing_count": existing_count,
        "preview_token": preview_token,
        "operations": operations
    })))
}
