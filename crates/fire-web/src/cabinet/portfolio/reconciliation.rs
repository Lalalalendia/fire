use std::collections::BTreeMap;

use axum::extract::{Json, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use fire_core::{Money, PortfolioInput, Trade, TradeAccounting, portfolio_trade_accounting};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::cash_binding;

#[derive(Serialize, sqlx::FromRow)]
pub(super) struct LedgerMatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    link_id: Option<Uuid>,
    operation_id: Uuid,
    cash_account_id: Uuid,
    operation_label: String,
    cash_account_label: String,
    generated: bool,
}

#[derive(Serialize)]
pub(super) struct Reconciliation {
    revision: i64,
    trades: Vec<TradeMovement>,
    cash_bindings: Vec<cash_binding::Binding>,
}

#[derive(Serialize)]
struct TradeMovement {
    trade_index: usize,
    trade: Trade,
    cash_change: Money,
    accounting: TradeAccounting,
    linked: Option<LedgerMatch>,
}

#[derive(Deserialize)]
pub(super) struct Revision {
    revision: i64,
}

#[derive(Deserialize)]
pub(super) struct LinkRequest {
    revision: i64,
    operation_id: Uuid,
    cash_account_id: Uuid,
}

#[derive(Deserialize)]
pub(super) struct UnlinkRequest {
    pub(super) revision: i64,
    pub(super) link_id: Uuid,
}

/// Called while the portfolio is locked, so no concurrent link can be lost.
pub(super) async fn protect_trades(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
    input: &PortfolioInput,
) -> Result<(), ApiError> {
    let linked: Vec<(i32, DbJson<Trade>)> = sqlx::query_as(
        "SELECT trade_index,trade FROM portfolio_ledger_links WHERE profile_id=$1 AND portfolio_id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(conn)
    .await?;
    if linked.into_iter().any(|(index, trade)| {
        input.trades.get(index as usize) != Some(&trade.0) || trade.date > input.as_of
    }) {
        return Err(ApiError::Bad(
            "Сначала снимите связь с журналом у изменённых строк портфеля.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn saved_portfolio(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
) -> Result<(DbJson<PortfolioInput>, i64), ApiError> {
    // All link changes and edits to a saved portfolio serialize on this row.
    sqlx::query_as(
        "SELECT input,revision FROM private_portfolios WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or(ApiError::NotFound)
}

fn cash_change(trade: &Trade) -> Result<Money, ApiError> {
    if trade.is_opening() {
        return Err(ApiError::Bad(
            "Начальная позиция не является денежной операцией.".into(),
        ));
    }
    trade
        .cash_change()
        .map_err(|error| ApiError::Bad(error.to_string()))
}

pub(super) fn effective_trade(input: &PortfolioInput, index: i32) -> Result<&Trade, ApiError> {
    usize::try_from(index)
        .ok()
        .and_then(|index| input.trades.get(index))
        .filter(|trade| trade.date <= input.as_of)
        .ok_or(ApiError::NotFound)
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Reconciliation>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (input, revision) = saved_portfolio(&mut tx, owner, id).await?;
    let rows: Vec<(i32, Uuid, Uuid, Uuid, String, String, bool)> = sqlx::query_as(
        "SELECT l.trade_index,l.link_id,l.operation_id,l.cash_account_id,o.label,a.label,p.operation_id IS NOT NULL
         FROM portfolio_ledger_links l
         JOIN ledger_operations o ON o.profile_id=l.profile_id AND o.id=l.operation_id
         JOIN ledger_accounts a ON a.profile_id=l.profile_id AND a.id=l.cash_account_id
         LEFT JOIN portfolio_trade_postings p ON p.profile_id=l.profile_id AND p.link_id=l.link_id
         WHERE l.profile_id=$1 AND l.portfolio_id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let cash_bindings = cash_binding::list(&mut tx, owner, id).await?;
    tx.commit().await?;
    let mut links: BTreeMap<_, _> = rows
        .into_iter()
        .map(
            |(
                index,
                link_id,
                operation_id,
                cash_account_id,
                operation_label,
                cash_account_label,
                generated,
            )| {
                (
                    index as usize,
                    LedgerMatch {
                        link_id: Some(link_id),
                        operation_id,
                        cash_account_id,
                        operation_label,
                        cash_account_label,
                        generated,
                    },
                )
            },
        )
        .collect();
    let mut accounting =
        portfolio_trade_accounting(&input).map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut trades = Vec::new();
    let PortfolioInput {
        as_of,
        trades: saved_trades,
        ..
    } = input.0;
    for (trade_index, trade) in saved_trades.into_iter().enumerate() {
        if trade.date > as_of {
            continue;
        }
        let entry = accounting.remove(&trade_index).ok_or(ApiError::Internal)?;
        let cash_change = entry.cash;
        if !cash_change.amount.is_zero() {
            trades.push(TradeMovement {
                trade_index,
                trade,
                cash_change,
                accounting: entry,
                linked: links.remove(&trade_index),
            });
        }
    }
    Ok(Json(Reconciliation {
        revision,
        trades,
        cash_bindings,
    }))
}

pub(super) async fn candidates(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, index)): Path<(Uuid, i32)>,
    Query(query): Query<Revision>,
) -> Result<Json<Vec<LedgerMatch>>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (input, revision) = saved_portfolio(&mut tx, owner, id).await?;
    if revision != query.revision {
        return Err(ApiError::Conflict);
    }
    let trade = effective_trade(&input, index)?;
    let cash = cash_change(trade)?;
    let rows = sqlx::query_as(
        "SELECT NULL::uuid AS link_id,e.operation_id,e.account_id AS cash_account_id,o.label AS operation_label,a.label AS cash_account_label,false AS generated
         FROM ledger_operations o
         JOIN ledger_entries e ON e.profile_id=o.profile_id AND e.operation_id=o.id
         JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
         WHERE o.profile_id=$1 AND o.happened_on=$2 AND a.kind='cash' AND e.currency=$3 AND e.amount=$4
           AND NOT EXISTS (SELECT 1 FROM portfolio_ledger_links l WHERE l.profile_id=e.profile_id
                           AND l.operation_id=e.operation_id AND l.cash_account_id=e.account_id)
           AND NOT EXISTS (SELECT 1 FROM portfolio_trade_postings p WHERE p.profile_id=e.profile_id
                           AND (p.operation_id=e.operation_id OR p.reversal_operation_id=e.operation_id))
           AND NOT import_operation_reversed(e.profile_id,e.operation_id)
           AND NOT EXISTS (SELECT 1 FROM savings_interest_links s WHERE s.profile_id=e.profile_id AND s.operation_id=e.operation_id)
           AND NOT EXISTS (SELECT 1 FROM portfolio_cash_accounts b WHERE b.profile_id=e.profile_id
             AND ((b.portfolio_id=$5 AND b.broker_account=$6 AND b.currency=$3 AND b.cash_account_id<>e.account_id)
               OR (b.cash_account_id=e.account_id AND (b.portfolio_id<>$5 OR b.broker_account<>$6 OR b.currency<>$3))))
         ORDER BY o.created_at,e.operation_id,e.account_id LIMIT 100",
    ).bind(owner).bind(trade.date).bind(serde_json::json!(cash.currency).as_str()).bind(cash.amount)
    .bind(id).bind(&trade.account)
    .fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub(super) async fn link(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, index)): Path<(Uuid, i32)>,
    Json(request): Json<LinkRequest>,
) -> Result<Json<LedgerMatch>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (input, revision) = saved_portfolio(&mut tx, owner, id).await?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let trade = effective_trade(&input, index)?;
    let cash = cash_change(trade)?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM ledger_accounts WHERE profile_id=$1 AND id=$2 AND kind='cash' FOR NO KEY UPDATE",
    )
    .bind(owner)
    .bind(request.cash_account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    cash_binding::check_match(&mut tx, owner, id, trade, request.cash_account_id).await?;
    // Serialize receipt classification with savings and other journal consumers.
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(request.operation_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let mut matching: LedgerMatch = sqlx::query_as(
        "SELECT NULL::uuid AS link_id,e.operation_id,e.account_id AS cash_account_id,o.label AS operation_label,a.label AS cash_account_label,false AS generated
         FROM ledger_entries e
         JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
         WHERE e.profile_id=$1 AND e.operation_id=$2 AND e.account_id=$3 AND a.kind='cash'
           AND o.happened_on=$4 AND e.currency=$5 AND e.amount=$6
           AND NOT EXISTS (SELECT 1 FROM portfolio_trade_postings p WHERE p.profile_id=e.profile_id
                           AND (p.operation_id=e.operation_id OR p.reversal_operation_id=e.operation_id))
           AND NOT import_operation_reversed(e.profile_id,e.operation_id)
           AND NOT EXISTS (SELECT 1 FROM savings_interest_links s WHERE s.profile_id=e.profile_id AND s.operation_id=e.operation_id)
           FOR KEY SHARE OF o",
    ).bind(owner).bind(request.operation_id).bind(request.cash_account_id).bind(trade.date)
    .bind(serde_json::json!(cash.currency).as_str()).bind(cash.amount).fetch_optional(&mut *tx).await?
    .ok_or(ApiError::NotFound)?;
    let inserted = sqlx::query_scalar(
        "INSERT INTO portfolio_ledger_links(profile_id,portfolio_id,trade_index,trade,operation_id,cash_account_id,link_id)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING link_id",
    ).bind(owner).bind(id).bind(index).bind(DbJson(trade)).bind(request.operation_id).bind(request.cash_account_id)
    .bind(Uuid::new_v4()).fetch_optional(&mut *tx).await?;
    matching.link_id = Some(match inserted {
        Some(id) => id,
        None => sqlx::query_scalar(
            "SELECT link_id FROM portfolio_ledger_links WHERE profile_id=$1 AND portfolio_id=$2
             AND trade_index=$3 AND operation_id=$4 AND cash_account_id=$5",
        )
        .bind(owner)
        .bind(id)
        .bind(index)
        .bind(request.operation_id)
        .bind(request.cash_account_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Conflict)?,
    });
    tx.commit().await?;
    Ok(Json(matching))
}

pub(super) async fn unlink(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, index)): Path<(Uuid, i32)>,
    Json(request): Json<UnlinkRequest>,
) -> Result<StatusCode, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (_, revision) = saved_portfolio(&mut tx, owner, id).await?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let generated: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM portfolio_trade_postings WHERE profile_id=$1 AND portfolio_id=$2
         AND trade_index=$3 AND link_id=$4 AND reversal_operation_id IS NULL)",
    ).bind(owner).bind(id).bind(index).bind(request.link_id).fetch_one(&mut *tx).await?;
    if generated {
        return Err(ApiError::Bad(
            "Проведённую операцию нужно сторнировать.".into(),
        ));
    }
    sqlx::query(
        "DELETE FROM portfolio_ledger_links WHERE profile_id=$1 AND portfolio_id=$2 AND trade_index=$3
         AND link_id=$4",
    ).bind(owner).bind(id).bind(index).bind(request.link_id)
    .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
