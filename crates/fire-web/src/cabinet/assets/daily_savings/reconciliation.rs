use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{Datelike, NaiveDate, Utc};
use fire_core::{Money, SavingsCredit, SavingsPayment};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth};
use super::{Terms, settings_terms};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/objects/{id}/daily-savings/interest",
            get(candidates).post(link),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/daily-savings/interest/{operation}/remove",
            post(unlink),
        )
}

#[derive(sqlx::FromRow, Serialize)]
pub(super) struct Payment {
    operation_id: Uuid,
    period_end: NaiveDate,
    happened_on: NaiveDate,
    label: String,
    amount: Decimal,
    account_id: Uuid,
    account_label: String,
}

pub(super) async fn payments(
    conn: &mut PgConnection,
    owner: Uuid,
    object: Uuid,
) -> Result<Vec<Payment>, ApiError> {
    let rows = sqlx::query_as(
        "SELECT s.operation_id,s.period_end,o.happened_on,o.label,e.amount,s.account_id,a.label AS account_label
         FROM savings_interest_links s
         JOIN ledger_operations o ON o.profile_id=s.profile_id AND o.id=s.operation_id
         JOIN ledger_entries e ON e.profile_id=s.profile_id AND e.operation_id=s.operation_id AND e.account_id=s.account_id
         JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
         WHERE s.profile_id=$1 AND s.object_id=$2 ORDER BY s.period_end,o.happened_on,o.id LIMIT 4097"
    ).bind(owner).bind(object).fetch_all(conn).await?;
    if rows.len() > 4096 {
        return Err(ApiError::Bad("Слишком много подтверждённых выплат.".into()));
    }
    Ok(rows)
}

pub(super) fn summarize(expected: &[SavingsCredit], payments: &[Payment]) -> Vec<Value> {
    expected.iter().map(|credit| {
        let receipts: Vec<_> = payments.iter().filter(|row| row.period_end == credit.date).collect();
        let paid: Decimal = receipts.iter().map(|row| row.amount).sum();
        let currency = credit.interest.currency;
        let status = if receipts.is_empty() {
            if credit.interest.amount.is_zero() { "no_accrual" } else { "unconfirmed" }
        } else if paid == credit.interest.amount {
            "matched"
        } else if paid < credit.interest.amount { "under" } else { "over" };
        json!({"period_end":credit.date,"expected":credit.interest,
            "paid":Money::new(paid,currency),"difference":(!receipts.is_empty()).then(|| Money::new(paid-credit.interest.amount,currency)),
            "status":status,"receipts":receipts})
    }).collect()
}

pub(super) async fn guard_terms(
    conn: &mut PgConnection,
    owner: Uuid,
    object: Uuid,
    terms: &Terms,
) -> Result<(), ApiError> {
    let incompatible: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM savings_interest_links s
          JOIN financial_cash_objects c ON c.profile_id=s.profile_id AND c.object_id=s.object_id
          WHERE s.profile_id=$1 AND s.object_id=$2
          AND (s.period_end <= $3 OR ($4 AND s.account_id<>c.account_id)))",
    )
    .bind(owner)
    .bind(object)
    .bind(terms.balance_on)
    .bind(terms.payment == SavingsPayment::MonthlyCapitalization)
    .fetch_one(conn)
    .await?;
    if incompatible {
        return Err(ApiError::Bad("Новые условия исключают уже сверенный период или счёт выплаты. Сначала уточните сверку.".into()));
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Scope {
    settings: Value,
    account_id: Uuid,
    archived: bool,
}

async fn scope(
    conn: &mut PgConnection,
    owner: Uuid,
    object: Uuid,
    lock: bool,
) -> Result<Scope, ApiError> {
    let query = if lock {
        "SELECT o.settings,c.account_id,o.archived FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='savings' AND o.settings->>'type'='daily_savings' FOR UPDATE OF o"
    } else {
        "SELECT o.settings,c.account_id,o.archived FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='savings' AND o.settings->>'type'='daily_savings'"
    };
    sqlx::query_as(query)
        .bind(owner)
        .bind(object)
        .fetch_optional(conn)
        .await?
        .ok_or(ApiError::NotFound)
}

// Receipts must be real income (two legs), not cash transfers, opening
// balances, securities sales, FX conversions or a second use of a receipt.
const RECEIPT_FILTER: &str = "e.amount>0 AND a.kind='cash' AND a.system_key IS NULL AND a.currency=$4
    AND NOT EXISTS(SELECT 1 FROM portfolio_cash_accounts b WHERE b.profile_id=a.profile_id AND b.cash_account_id=a.id)
    AND coalesce(a.person_id,a.profile_id)=$5
    AND (SELECT count(*) FROM ledger_entries x WHERE x.profile_id=e.profile_id AND x.operation_id=e.operation_id)=2
    AND EXISTS(SELECT 1 FROM ledger_entries x JOIN ledger_accounts i
       ON i.profile_id=x.profile_id AND i.id=x.account_id
       WHERE x.profile_id=e.profile_id AND x.operation_id=e.operation_id AND i.kind='income'
         AND x.currency=e.currency AND x.amount=-e.amount)
    AND NOT EXISTS(SELECT 1 FROM portfolio_trade_postings p WHERE p.profile_id=e.profile_id
       AND (p.operation_id=e.operation_id OR p.reversal_operation_id=e.operation_id))
    AND NOT import_operation_reversed(e.profile_id,e.operation_id)
    AND NOT EXISTS(SELECT 1 FROM portfolio_ledger_links p WHERE p.profile_id=e.profile_id AND p.operation_id=e.operation_id)";

#[derive(sqlx::FromRow)]
struct Account {
    currency: String,
    person_id: Uuid,
}

async fn account(conn: &mut PgConnection, owner: Uuid, id: Uuid) -> Result<Account, ApiError> {
    sqlx::query_as(
        "SELECT currency,coalesce(person_id,profile_id) AS person_id FROM ledger_accounts
         WHERE profile_id=$1 AND id=$2 AND kind='cash'",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(conn)
    .await
    .map_err(ApiError::from)
}

#[derive(Deserialize)]
struct Filter {
    period_end: NaiveDate,
    received_on: Option<NaiveDate>,
}

fn valid_period(date: NaiveDate, start: NaiveDate) -> bool {
    date > start
        && date <= Utc::now().date_naive()
        && date.succ_opt().is_some_and(|next| next.day() == 1)
}

async fn candidates(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Query(filter): Query<Filter>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let scope = scope(&mut tx, owner, object, false).await?;
    let terms = settings_terms(scope.settings)?;
    let account = account(&mut tx, owner, scope.account_id).await?;
    if !valid_period(filter.period_end, terms.balance_on)
        || filter
            .received_on
            .is_some_and(|date| date < filter.period_end || date > Utc::now().date_naive())
    {
        return Err(ApiError::Bad(
            "Проверьте месяц начисления и дату поступления.".into(),
        ));
    }
    let query = format!("SELECT jsonb_build_object('operation_id',o.id,'date',o.happened_on,'label',o.label,
            'account_id',a.id,'account',a.label,'value',jsonb_build_object('amount',e.amount::text,'currency',e.currency))
        FROM ledger_entries e JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
        JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
        WHERE e.profile_id=$1 AND o.happened_on>=$2 AND ($3::uuid IS NULL OR a.id=$3)
          AND ($6::date IS NULL OR o.happened_on=$6)
          AND {RECEIPT_FILTER}
          AND NOT EXISTS(SELECT 1 FROM savings_interest_links s WHERE s.profile_id=e.profile_id AND s.operation_id=e.operation_id)
        ORDER BY o.happened_on,o.id LIMIT 201");
    let restrict =
        (terms.payment == SavingsPayment::MonthlyCapitalization).then_some(scope.account_id);
    let mut rows: Vec<Value> = sqlx::query_scalar(&query)
        .bind(owner)
        .bind(filter.period_end)
        .bind(restrict)
        .bind(account.currency)
        .bind(account.person_id)
        .bind(filter.received_on)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    let truncated = rows.len() > 200;
    rows.truncate(200);
    Ok(Json(
        json!({"available":if scope.archived { vec![] } else { rows },"truncated":truncated}),
    ))
}

#[derive(Deserialize)]
struct Link {
    operation_id: Uuid,
    account_id: Uuid,
    period_end: NaiveDate,
}

async fn lock_operation(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    operation: Uuid,
) -> Result<NaiveDate, ApiError> {
    sqlx::query_scalar(
        "SELECT happened_on FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(operation)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn link(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<Link>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let scope = scope(&mut tx, owner, object, true).await?;
    let terms = settings_terms(scope.settings)?;
    let account = account(&mut tx, owner, scope.account_id).await?;
    if scope.archived {
        return Err(ApiError::Conflict);
    }
    let happened_on = lock_operation(&mut tx, owner, request.operation_id).await?;
    let date = request.period_end;
    if !valid_period(date, terms.balance_on)
        || happened_on < date
        || happened_on > Utc::now().date_naive()
        || (terms.payment == SavingsPayment::MonthlyCapitalization
            && request.account_id != scope.account_id)
    {
        return Err(ApiError::Bad(
            "Проверьте месяц начисления, дату выплаты и счёт зачисления.".into(),
        ));
    }
    let existing: Option<(Uuid,Uuid,NaiveDate)> = sqlx::query_as(
        "SELECT object_id,account_id,period_end FROM savings_interest_links WHERE profile_id=$1 AND operation_id=$2"
    ).bind(owner).bind(request.operation_id).fetch_optional(&mut *tx).await?;
    if let Some(row) = existing {
        return if row == (object, request.account_id, date) {
            Ok(Json(
                json!({"operation_id":request.operation_id,"period_end":date}),
            ))
        } else {
            Err(ApiError::Conflict)
        };
    }
    let query = format!(
        "SELECT EXISTS(SELECT 1 FROM ledger_entries e JOIN ledger_accounts a
        ON a.profile_id=e.profile_id AND a.id=e.account_id
        WHERE e.profile_id=$1 AND e.operation_id=$2 AND e.account_id=$3 AND {RECEIPT_FILTER})"
    );
    let eligible: bool = sqlx::query_scalar(&query)
        .bind(owner)
        .bind(request.operation_id)
        .bind(request.account_id)
        .bind(account.currency)
        .bind(account.person_id)
        .fetch_one(&mut *tx)
        .await?;
    if !eligible {
        return Err(ApiError::Bad(
            "Выберите отдельное поступление процентов в той же валюте и у того же владельца."
                .into(),
        ));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM savings_interest_links WHERE profile_id=$1 AND object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&mut *tx)
    .await?;
    if count >= 4096 {
        return Err(ApiError::Bad("Слишком много подтверждённых выплат.".into()));
    }
    sqlx::query("INSERT INTO savings_interest_links(profile_id,object_id,operation_id,account_id,period_end) VALUES($1,$2,$3,$4,$5)")
        .bind(owner).bind(object).bind(request.operation_id).bind(request.account_id).bind(date).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"operation_id":request.operation_id,"period_end":date}),
    ))
}

async fn unlink(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object, operation)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let scope = scope(&mut tx, owner, object, true).await?;
    if scope.archived {
        return Err(ApiError::Conflict);
    }
    lock_operation(&mut tx, owner, operation).await?;
    let linked: Option<Uuid> = sqlx::query_scalar(
        "SELECT object_id FROM savings_interest_links WHERE profile_id=$1 AND operation_id=$2",
    )
    .bind(owner)
    .bind(operation)
    .fetch_optional(&mut *tx)
    .await?;
    if linked.is_some_and(|id| id != object) {
        return Err(ApiError::NotFound);
    }
    sqlx::query("DELETE FROM savings_interest_links WHERE profile_id=$1 AND object_id=$2 AND operation_id=$3")
        .bind(owner).bind(object).bind(operation).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"operation_id":operation})))
}
