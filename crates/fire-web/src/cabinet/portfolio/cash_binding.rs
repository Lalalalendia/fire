use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use fire_core::{Currency, Trade};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::reconciliation::saved_portfolio;

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct Binding {
    broker_account: String,
    currency: String,
    cash_account_id: Uuid,
}

pub(super) async fn list(
    conn: &mut PgConnection,
    owner: Uuid,
    portfolio: Uuid,
) -> Result<Vec<Binding>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT broker_account,currency,cash_account_id FROM portfolio_cash_accounts
         WHERE profile_id=$1 AND portfolio_id=$2 ORDER BY broker_account,currency",
    )
    .bind(owner)
    .bind(portfolio)
    .fetch_all(conn)
    .await?)
}

pub(super) async fn check_match(
    conn: &mut PgConnection,
    owner: Uuid,
    portfolio: Uuid,
    trade: &Trade,
    account: Uuid,
) -> Result<(), ApiError> {
    let code = serde_json::json!(trade.price.currency);
    let incompatible: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM portfolio_cash_accounts WHERE profile_id=$1
            AND ((portfolio_id=$2 AND broker_account=$3 AND currency=$4 AND cash_account_id<>$5)
                OR (cash_account_id=$5 AND (portfolio_id<>$2 OR broker_account<>$3 OR currency<>$4))))
            OR EXISTS(SELECT 1 FROM financial_cash_objects c
                JOIN financial_objects o ON o.profile_id=c.profile_id AND o.id=c.object_id
                WHERE c.profile_id=$1 AND c.account_id=$5 AND o.settings->>'type'='daily_savings')",
    )
    .bind(owner)
    .bind(portfolio)
    .bind(&trade.account)
    .bind(code.as_str())
    .bind(account)
    .fetch_one(conn)
    .await?;
    if incompatible {
        return Err(ApiError::Bad(
            "Денежный счёт уже закреплён за другим брокерским счётом или валютой.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn bind(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    portfolio: Uuid,
    trade: &Trade,
    account: Uuid,
    currency: &str,
) -> Result<(), ApiError> {
    check_match(tx, owner, portfolio, trade, account).await?;
    let conflict: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=$1
            AND ((portfolio_id=$2 AND trade->>'account'=$3
                AND trade->'price'->>'currency'=$4 AND cash_account_id<>$5)
              OR (cash_account_id=$5 AND
                  (portfolio_id<>$2 OR trade->>'account'<>$3 OR trade->'price'->>'currency'<>$4))))",
    )
    .bind(owner)
    .bind(portfolio)
    .bind(&trade.account)
    .bind(currency)
    .bind(account)
    .fetch_one(&mut **tx)
    .await?;
    if conflict {
        return Err(ApiError::Bad(
            "Сначала согласуйте существующие денежные привязки этого счёта.".into(),
        ));
    }
    sqlx::query(
        "INSERT INTO portfolio_cash_accounts(profile_id,portfolio_id,broker_account,currency,cash_account_id)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    )
    .bind(owner)
    .bind(portfolio)
    .bind(&trade.account)
    .bind(currency)
    .bind(account)
    .execute(&mut **tx)
    .await?;
    check_match(tx, owner, portfolio, trade, account).await?;
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Attach {
    revision: i64,
    broker_account: String,
    currency: Currency,
    cash_account_id: Uuid,
}

/// Attach real brokerage cash without inventing a purchase or a deposit.
pub(super) async fn attach(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Attach>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (input, revision) = saved_portfolio(&mut tx, owner, id).await?;
    if request.revision != revision {
        return Err(ApiError::Conflict);
    }
    let trade = input
        .trades
        .iter()
        .find(|trade| {
            trade.date <= input.as_of
                && trade.account == request.broker_account
                && trade.price.currency == request.currency
        })
        .ok_or_else(|| ApiError::Bad("Нет такого брокерского счёта в портфеле.".into()))?;
    let currency: String = sqlx::query_scalar(
        "SELECT currency FROM ledger_accounts WHERE profile_id=$1 AND id=$2
         AND kind='cash' AND system_key IS NULL FOR NO KEY UPDATE",
    )
    .bind(owner)
    .bind(request.cash_account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if json!(request.currency).as_str() != Some(currency.as_str()) {
        return Err(ApiError::Bad("Валюта денежного счёта не совпадает.".into()));
    }
    bind(
        &mut tx,
        owner,
        id,
        trade,
        request.cash_account_id,
        &currency,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"cash_account_id":request.cash_account_id})))
}
