use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, Query, State};
use axum::http::HeaderMap;
use axum::routing::post;
use chrono::{NaiveDate, Utc};
use fire_core::Currency;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::Json as DbJson};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

mod reversal;

pub(super) fn reversal_routes() -> Router<Cabinet> {
    Router::new().route(
        "/api/v1/cabinet/operations/{id}/reverse",
        post(reversal::reverse),
    )
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Cash,
    Asset,
    Debt,
    Income,
    Expense,
    Equity,
}

#[derive(Deserialize)]
pub(super) struct NewAccount {
    pub(super) label: String,
    pub(super) currency: Currency,
    pub(super) kind: Kind,
    pub(super) person_id: Option<Uuid>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Entry {
    pub(super) account_id: Uuid,
    pub(super) amount: Decimal,
}

#[derive(Deserialize)]
pub(super) struct NewOperation {
    pub(super) id: Uuid,
    pub(super) happened_on: NaiveDate,
    pub(super) label: String,
    pub(super) entries: Vec<Entry>,
}

pub(super) async fn accounts(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(row) FROM (
            SELECT a.id, a.label, a.kind, a.currency, coalesce(a.person_id,a.profile_id) AS person_id,
                coalesce(sum(e.amount), 0)::text AS balance
            FROM ledger_accounts a
            LEFT JOIN ledger_entries e ON e.profile_id = a.profile_id AND e.account_id = a.id
            WHERE a.profile_id = $1 AND a.system_key IS NULL GROUP BY a.id, a.profile_id
            ORDER BY a.kind, a.label, a.id
        ) row",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

#[derive(Deserialize)]
pub(super) struct AccountRequest {
    request_id: Option<Uuid>,
    #[serde(flatten)]
    account: NewAccount,
}

pub(super) async fn create_account(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<AccountRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let r = request.account;
    let payload = json!([
        r.label.trim(),
        r.currency,
        r.kind,
        r.person_id.unwrap_or(owner)
    ]);
    if let Some(response) =
        super::journal_receipts::replay(&mut tx, owner, "account", request.request_id, &payload)
            .await?
    {
        return Ok(Json(response));
    }
    let account = insert_account(&mut tx, owner, r).await?;
    super::journal_receipts::save(
        &mut tx,
        owner,
        "account",
        request.request_id,
        &payload,
        &account,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(account))
}

pub(super) async fn insert_account(
    conn: &mut PgConnection,
    owner: Uuid,
    request: NewAccount,
) -> Result<Value, ApiError> {
    let label = label(&request.label)?;
    let currency = json!(request.currency);
    let kind = json!(request.kind);
    let id = Uuid::new_v4();
    let person = request.person_id.unwrap_or(owner);
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM financial_people WHERE profile_id=$1 AND id=$2 AND NOT archived FOR SHARE",
    )
    .bind(owner)
    .bind(person)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    sqlx::query("INSERT INTO ledger_accounts (profile_id, id, label, currency, kind, person_id) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(owner).bind(id).bind(label).bind(currency.as_str()).bind(kind.as_str()).bind(person)
        .execute(conn).await?;
    Ok(
        json!({"id": id, "label": label, "currency": currency, "kind": kind, "balance": "0", "person_id":person}),
    )
}

#[derive(Deserialize)]
pub(super) struct JournalPage {
    before: Option<Uuid>,
}

pub(super) async fn operations(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<JournalPage>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "WITH journal_page AS (
            SELECT x.* FROM ledger_operations x WHERE x.profile_id=$1 AND
            ($2::uuid IS NULL OR (x.happened_on,x.created_at,x.id) < (
                SELECT c.happened_on,c.created_at,c.id FROM ledger_operations c
                WHERE c.profile_id=$1 AND c.id=$2
            ))
            ORDER BY x.happened_on DESC,x.created_at DESC,x.id DESC LIMIT 200
        ) SELECT (to_jsonb(o) - 'profile_id' - 'request') || jsonb_build_object(
            'reversed', import_operation_reversed(o.profile_id,o.id) OR EXISTS(SELECT 1 FROM portfolio_trade_postings p WHERE p.profile_id=o.profile_id
                AND p.reversal_operation_id IS NOT NULL AND (p.operation_id=o.id OR p.reversal_operation_id=o.id)),
            'is_compensation', EXISTS(SELECT 1 FROM manual_journal_reversals r WHERE r.profile_id=o.profile_id AND r.reversal_operation_id=o.id)
                OR EXISTS(SELECT 1 FROM import_batch_operations r WHERE r.profile_id=o.profile_id AND r.reversal_operation_id=o.id)
                OR EXISTS(SELECT 1 FROM portfolio_trade_postings r WHERE r.profile_id=o.profile_id AND r.reversal_operation_id=o.id),
            'can_reverse', journal_operation_can_reverse(o.profile_id,o.id)
                OR exchange_operation_can_reverse(o.profile_id,o.id),
            'entries', (
            SELECT jsonb_agg(jsonb_build_object('label', a.label, 'currency', e.currency,
                'amount', e.amount::text, 'account_id', e.account_id,
                'unmatched_amount', greatest(0, abs(e.amount) - coalesce(matched.amount, 0))::text,
                'matched_plan_ids', coalesce(matched.plans, '{}'::uuid[])) ORDER BY a.label, a.id)
            FROM ledger_entries e JOIN ledger_accounts a ON a.profile_id = e.profile_id AND a.id = e.account_id
            LEFT JOIN LATERAL (
                SELECT sum(m.amount) AS amount, array_agg(m.plan_id ORDER BY m.plan_id) AS plans
                FROM plan_matches m JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
                WHERE m.profile_id=e.profile_id AND m.operation_id=e.operation_id AND p.account_id=e.account_id
            ) matched ON true
            WHERE e.profile_id = o.profile_id AND e.operation_id = o.id
        )) FROM journal_page o ORDER BY o.happened_on DESC,o.created_at DESC,o.id DESC",
    ).bind(owner).bind(page.before).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn post_operation(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewOperation>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let id = request.id;
    let mut tx = cabinet.pool.begin().await?;
    let accounts: Vec<_> = request
        .entries
        .iter()
        .map(|entry| entry.account_id)
        .collect();
    let protected: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE profile_id=$1 AND id=ANY($2) AND system_key LIKE 'portfolio:%')",
    ).bind(owner).bind(&accounts).fetch_one(&mut *tx).await?;
    if protected {
        return Err(ApiError::Bad(
            "Проводки по служебным счетам портфеля создаются из портфеля.".into(),
        ));
    }
    write_operation(&mut tx, owner, request).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

pub(super) async fn write_operation(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    request: NewOperation,
) -> Result<(), ApiError> {
    write_operation_outcome(tx, owner, request)
        .await
        .map(|_| ())
}

/// True only when this transaction inserts the canonical operation.
/// An identical operation ID and payload is an idempotent success, not a new posting.
pub(super) async fn write_operation_outcome(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    mut request: NewOperation,
) -> Result<bool, ApiError> {
    let label = label(&request.label)?;
    if request.happened_on > Utc::now().date_naive() {
        return Err(ApiError::Bad(
            "Для фактической операции укажите прошедшую или сегодняшнюю дату.".into(),
        ));
    }
    if !(2..=20).contains(&request.entries.len()) {
        return Err(ApiError::Bad("Нужно от двух до двадцати проводок.".into()));
    }
    let mut ids = BTreeSet::new();
    for entry in &mut request.entries {
        entry.amount = entry.amount.normalize();
        if entry.amount.is_zero()
            || entry.amount.scale() > 2
            || entry.amount.abs() > Decimal::from(1_000_000_000_000u64)
            || !ids.insert(entry.account_id)
        {
            return Err(ApiError::Bad(
                "Укажите отдельный счёт для каждой проводки и сумму с точностью до двух знаков."
                    .into(),
            ));
        }
    }

    request.entries.sort_by_key(|entry| entry.account_id);
    let canonical =
        json!({"label": label, "happened_on": request.happened_on, "entries": request.entries});
    let id = request.id;
    let updated = sqlx::query("INSERT INTO ledger_operations (profile_id, id, happened_on, label, request) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
        .bind(owner).bind(id).bind(request.happened_on).bind(label).bind(DbJson(&canonical))
        .execute(&mut **tx).await?.rows_affected();
    if updated == 0 {
        let saved: Value = sqlx::query_scalar(
            "SELECT request FROM ledger_operations WHERE profile_id = $1 AND id = $2",
        )
        .bind(owner)
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
        if saved != canonical {
            return Err(ApiError::Conflict);
        }
        return Ok(false);
    }
    let ids = ids.into_iter().collect::<Vec<_>>();
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, currency FROM ledger_accounts WHERE profile_id = $1 AND id = ANY($2)",
    )
    .bind(owner)
    .bind(&ids)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() != ids.len() {
        return Err(ApiError::NotFound);
    }
    let currencies: BTreeMap<_, _> = rows.into_iter().collect();
    let mut totals: BTreeMap<_, Decimal> = BTreeMap::new();
    for entry in request.entries {
        let currency = &currencies[&entry.account_id];
        *totals.entry(currency).or_default() += entry.amount;
        sqlx::query("INSERT INTO ledger_entries (profile_id, operation_id, account_id, currency, amount) VALUES ($1,$2,$3,$4,$5)")
            .bind(owner).bind(id).bind(entry.account_id).bind(currency).bind(entry.amount)
            .execute(&mut **tx).await?;
    }
    if totals.values().any(|total| !total.is_zero()) {
        return Err(ApiError::Bad(
            "Сумма проводок по каждой валюте должна равняться нулю.".into(),
        ));
    }
    Ok(true)
}

pub(super) async fn system_account(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    currency: &str,
    key: &str,
    kind: &str,
    label: &str,
) -> Result<Uuid, ApiError> {
    sqlx::query_scalar(
        "INSERT INTO ledger_accounts(profile_id,id,label,currency,kind,system_key) VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(profile_id,currency,system_key) WHERE system_key IS NOT NULL DO UPDATE SET system_key=EXCLUDED.system_key
         RETURNING id",
    ).bind(owner).bind(Uuid::new_v4()).bind(label).bind(currency).bind(kind).bind(key)
    .fetch_one(&mut **tx).await.map_err(ApiError::from)
}
