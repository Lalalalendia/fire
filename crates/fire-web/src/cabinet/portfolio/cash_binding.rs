use fire_core::Trade;
use serde::Serialize;
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::super::ApiError;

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
