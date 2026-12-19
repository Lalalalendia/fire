use axum::extract::{Json, Path, State};
use axum::http::{HeaderMap, StatusCode};
use fire_core::{
    PortfolioInput, Trade, TradeAccounting, TradeKind, calculate_portfolio,
    portfolio_trade_accounting,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json as DbJson};
use uuid::Uuid;

use super::super::ledger::{Entry, NewOperation, system_account, write_operation};
use super::super::{ApiError, Cabinet, auth};
use super::cash_binding;
use super::reconciliation::{UnlinkRequest, effective_trade, saved_portfolio};

async fn instrument_name(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    instrument: &str,
) -> Result<String, ApiError> {
    let Some(key) = instrument.strip_prefix("bond:") else {
        return Ok(instrument.into());
    };
    let name = match Uuid::parse_str(key) {
        Ok(id) => {
            sqlx::query_scalar::<_, String>(
                "SELECT definition->>'name' FROM private_bond_definitions
             WHERE profile_id=$1 AND id=$2 ORDER BY revision DESC LIMIT 1",
            )
            .bind(owner)
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
        }
        Err(_) => None,
    };
    Ok(name.unwrap_or_else(|| "Выпуск без названия из справочника".into()))
}

#[derive(Deserialize)]
pub(super) struct PostTrade {
    id: Uuid,
    revision: i64,
    cash_account_id: Uuid,
}

#[derive(sqlx::FromRow)]
struct Posting {
    trade_index: i32,
    trade: DbJson<Trade>,
    accounting: DbJson<TradeAccounting>,
}

async fn active_postings(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    portfolio: Uuid,
) -> Result<Vec<Posting>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT trade_index,trade,accounting FROM portfolio_trade_postings
         WHERE profile_id=$1 AND portfolio_id=$2 AND reversal_operation_id IS NULL",
    )
    .bind(owner)
    .bind(portfolio)
    .fetch_all(&mut **tx)
    .await?)
}

pub(super) async fn check_edit(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    portfolio: Uuid,
    input: &PortfolioInput,
) -> Result<(), ApiError> {
    let postings = active_postings(tx, owner, portfolio).await?;
    if postings
        .iter()
        .any(|posting| posting.trade.inventory_change().is_some())
    {
        let accounting =
            portfolio_trade_accounting(input).map_err(|error| ApiError::Bad(error.to_string()))?;
        for posting in postings
            .iter()
            .filter(|posting| posting.trade.inventory_change().is_some())
        {
            if accounting.get(&(posting.trade_index as usize)) != Some(&posting.accounting.0) {
                return Err(ApiError::Bad("Изменения затрагивают себестоимость проведённых сделок. Сначала сторнируйте эти сделки.".into()));
            }
        }
    }
    Ok(())
}

fn latest_inventory<'a>(postings: &'a [Posting], trade: &Trade) -> Option<&'a Posting> {
    postings
        .iter()
        .filter(|posting| {
            posting.trade.inventory_change().is_some()
                && posting.trade.position_key() == trade.position_key()
        })
        .max_by_key(|posting| (posting.trade.date, posting.trade_index))
}

fn check_inventory(
    trade: &Trade,
    index: i32,
    accounting: &TradeAccounting,
    postings: &[Posting],
) -> Result<(), ApiError> {
    if trade.inventory_change().is_none() {
        return Ok(());
    }
    let (quantity, basis) = match latest_inventory(postings, trade) {
        Some(last) => {
            if (last.trade.date, last.trade_index) >= (trade.date, index) {
                return Err(ApiError::Bad(
                    "Сначала сторнируйте более позднюю сделку по этой позиции.".into(),
                ));
            }
            (
                last.accounting.quantity_before + last.trade.inventory_change().unwrap_or_default(),
                last.accounting.cost_before + last.accounting.cost_change,
            )
        }
        None => (Decimal::ZERO, Decimal::ZERO),
    };
    if (quantity, basis) != (accounting.quantity_before, accounting.cost_before) {
        return Err(ApiError::Bad("Проведите предыдущие покупки и продажи этой позиции по порядку, чтобы в журнале была учтена себестоимость.".into()));
    }
    Ok(())
}

pub(super) async fn post(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, index)): Path<(Uuid, i32)>,
    Json(request): Json<PostTrade>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    super::active_object(&mut tx, owner, id).await?;
    let (input, revision) = saved_portfolio(&mut tx, owner, id).await?;
    if request.revision != revision {
        return Err(ApiError::Conflict);
    }
    if let Some((link_id, operation_id, cash_account, generated)) =
        sqlx::query_as::<_, (Uuid, Uuid, Uuid, bool)>(
            "SELECT l.link_id,l.operation_id,l.cash_account_id,p.operation_id IS NOT NULL
         FROM portfolio_ledger_links l LEFT JOIN portfolio_trade_postings p
           ON p.profile_id=l.profile_id AND p.link_id=l.link_id
         WHERE l.profile_id=$1 AND l.portfolio_id=$2 AND l.trade_index=$3",
        )
        .bind(owner)
        .bind(id)
        .bind(index)
        .fetch_optional(&mut *tx)
        .await?
    {
        if generated && cash_account == request.cash_account_id && operation_id == request.id {
            return Ok(Json(json!({"operation_id":operation_id,"link_id":link_id})));
        }
        return Err(ApiError::Conflict);
    }
    let trade = effective_trade(&input, index)?;
    let accounting = portfolio_trade_accounting(&input)
        .map_err(|error| ApiError::Bad(error.to_string()))?
        .remove(&(index as usize))
        .ok_or(ApiError::NotFound)?;
    if trade.inventory_change().is_some() && accounting.basis_unknown {
        return Err(ApiError::Bad(
            "Себестоимость позиции неизвестна. Используйте сверку фактического денежного движения."
                .into(),
        ));
    }
    if accounting.cash.amount.is_zero() {
        return Err(ApiError::Bad(
            "У операции нет денежного движения для проведения.".into(),
        ));
    }

    let currency = json!(accounting.cash.currency);
    let code = currency.as_str().ok_or(ApiError::Internal)?;
    // Lock the cash account before checking the journal so concurrent inserts serialize.
    let account: String = sqlx::query_scalar(
        "SELECT currency FROM ledger_accounts WHERE profile_id=$1 AND id=$2 AND kind='cash'
         AND system_key IS NULL FOR NO KEY UPDATE",
    )
    .bind(owner)
    .bind(request.cash_account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if account != code {
        return Err(ApiError::Bad(
            "Валюта денежного счёта должна совпадать с валютой операции портфеля.".into(),
        ));
    }
    cash_binding::bind(&mut tx, owner, id, trade, request.cash_account_id, code).await?;
    let used_id: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM ledger_operations WHERE profile_id=$1 AND id=$2)",
    )
    .bind(owner)
    .bind(request.id)
    .fetch_one(&mut *tx)
    .await?;
    if used_id {
        return Err(ApiError::Conflict);
    }
    let possible_duplicate: bool = sqlx::query_scalar(
        "SELECT EXISTS(
            SELECT 1 FROM ledger_entries e JOIN ledger_operations o
              ON o.profile_id=e.profile_id AND o.id=e.operation_id
            LEFT JOIN portfolio_ledger_links l ON l.profile_id=e.profile_id
              AND l.operation_id=e.operation_id AND l.cash_account_id=e.account_id
            LEFT JOIN portfolio_trade_postings p ON p.profile_id=e.profile_id
              AND (p.operation_id=e.operation_id OR p.reversal_operation_id=e.operation_id)
            WHERE e.profile_id=$1 AND e.account_id=$2 AND o.happened_on=$3 AND e.amount=$4
              AND ((p.operation_id IS NULL AND l.link_id IS NULL)
                 OR (l.portfolio_id<>$5 AND l.trade->>'instrument'=$6))
         )",
    )
    .bind(owner)
    .bind(request.cash_account_id)
    .bind(trade.date)
    .bind(accounting.cash.amount)
    .bind(id)
    .bind(&trade.instrument)
    .fetch_one(&mut *tx)
    .await?;
    if possible_duplicate {
        return Err(ApiError::Bad(
            "По этому счёту уже есть совпадающее движение. Проверьте раздел сверки.".into(),
        ));
    }

    let postings = active_postings(&mut tx, owner, id).await?;
    let instrument_name = instrument_name(&mut tx, owner, &trade.instrument).await?;
    check_inventory(trade, index, &accounting, &postings)?;
    let mut entries = vec![Entry {
        account_id: request.cash_account_id,
        amount: accounting.cash.amount,
    }];
    if !accounting.cost_change.is_zero() {
        let key = format!(
            "portfolio:holding:{}",
            json!([id, &trade.account, &trade.instrument])
        );
        let label: String = format!("Себестоимость · {} · {}", trade.account, instrument_name)
            .chars()
            .take(120)
            .collect();
        let asset = system_account(&mut tx, owner, code, &key, "asset", &label).await?;
        entries.push(Entry {
            account_id: asset,
            amount: accounting.cost_change,
        });
    }
    if !accounting.realized.is_zero() {
        let (key, kind, label) = if accounting.realized.is_sign_positive() {
            ("portfolio:income", "income", "Доход от брокерских операций")
        } else {
            (
                "portfolio:expense",
                "expense",
                "Расход от брокерских операций",
            )
        };
        let result = system_account(&mut tx, owner, code, key, kind, label).await?;
        entries.push(Entry {
            account_id: result,
            amount: -accounting.realized,
        });
    }
    let kind = match trade.kind {
        TradeKind::Buy | TradeKind::BuyTotal => "Покупка",
        TradeKind::Sell => "Продажа",
        TradeKind::Redemption => "Погашение облигации",
        TradeKind::Amortization => "Частичный возврат номинала",
        TradeKind::Income => "Выплата",
        TradeKind::Expense => "Расход",
        TradeKind::Opening | TradeKind::OpeningUnknown => return Err(ApiError::Internal),
    };
    let label = format!("{kind} · {instrument_name}")
        .chars()
        .take(120)
        .collect();
    write_operation(
        &mut tx,
        owner,
        NewOperation {
            id: request.id,
            happened_on: trade.date,
            label,
            entries,
        },
    )
    .await?;

    let link_id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO portfolio_ledger_links(profile_id,portfolio_id,trade_index,trade,operation_id,cash_account_id,link_id)
         VALUES($1,$2,$3,$4,$5,$6,$7)",
    ).bind(owner).bind(id).bind(index).bind(DbJson(trade)).bind(request.id).bind(request.cash_account_id)
    .bind(link_id).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO portfolio_trade_postings(profile_id,portfolio_id,trade_index,link_id,operation_id,trade,accounting)
         VALUES($1,$2,$3,$4,$5,$6,$7)",
    ).bind(owner).bind(id).bind(index).bind(link_id).bind(request.id).bind(DbJson(trade))
    .bind(DbJson(accounting)).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"operation_id":request.id,"link_id":link_id})))
}

pub(super) async fn reverse(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((portfolio, index)): Path<(Uuid, i32)>,
    Json(request): Json<UnlinkRequest>,
) -> Result<StatusCode, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    super::active_object(&mut tx, owner, portfolio).await?;
    let (mut input, revision) = saved_portfolio(&mut tx, owner, portfolio).await?;
    let (operation, reversal, trade, saved_index): (Uuid, Option<Uuid>, DbJson<Trade>, i32) =
        sqlx::query_as(
            "SELECT operation_id,reversal_operation_id,trade,trade_index FROM portfolio_trade_postings
             WHERE profile_id=$1 AND portfolio_id=$2 AND link_id=$3",
        )
        .bind(owner)
        .bind(portfolio)
        .bind(request.link_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    if reversal.is_some() {
        return Ok(StatusCode::NO_CONTENT);
    }
    if revision != request.revision || saved_index != index {
        return Err(ApiError::Conflict);
    }
    if effective_trade(&input, index)? != &trade.0 {
        return Err(ApiError::Conflict);
    }
    let postings = active_postings(&mut tx, owner, portfolio).await?;
    if trade.inventory_change().is_some()
        && latest_inventory(&postings, &trade).is_some_and(|last| last.trade_index != index)
    {
        return Err(ApiError::Bad(
            "Сначала сторнируйте более поздние сделки по этой позиции.".into(),
        ));
    }
    input.0.trades.remove(index as usize);
    super::protect_margin_accounts(&mut tx, owner, portfolio, &input).await?;
    let result = calculate_portfolio(&input).map_err(|error| ApiError::Bad(error.to_string()))?;
    sqlx::query("SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE")
        .bind(owner)
        .bind(operation)
        .fetch_one(&mut *tx)
        .await?;
    let original_entries: Vec<(Uuid, Decimal)> = sqlx::query_as(
        "SELECT account_id,amount FROM ledger_entries WHERE profile_id=$1 AND operation_id=$2",
    )
    .bind(owner)
    .bind(operation)
    .fetch_all(&mut *tx)
    .await?;
    let entries = original_entries
        .into_iter()
        .map(|(account_id, amount)| Entry {
            account_id,
            amount: -amount,
        })
        .collect();
    let reversal_id = Uuid::new_v4();
    let instrument_name = instrument_name(&mut tx, owner, &trade.instrument).await?;
    let label = format!("Отмена операции портфеля · {instrument_name}")
        .chars()
        .take(120)
        .collect();
    write_operation(
        &mut tx,
        owner,
        NewOperation {
            id: reversal_id,
            happened_on: trade.date,
            label,
            entries,
        },
    )
    .await?;
    sqlx::query("UPDATE portfolio_trade_postings SET reversal_operation_id=$1 WHERE profile_id=$2 AND operation_id=$3")
        .bind(reversal_id).bind(owner).bind(operation).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM plan_matches WHERE profile_id=$1 AND operation_id=$2")
        .bind(owner)
        .bind(operation)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM portfolio_ledger_links WHERE profile_id=$1 AND link_id=$2")
        .bind(owner)
        .bind(request.link_id)
        .execute(&mut *tx)
        .await?;
    // Keep every later active link aligned after removing the reversed row.
    // The temporary offset avoids collisions with immediate unique indexes.
    for table in ["portfolio_ledger_links", "portfolio_trade_postings"] {
        let active = if table == "portfolio_trade_postings" {
            " AND reversal_operation_id IS NULL"
        } else {
            ""
        };
        let shift = format!(
            "UPDATE {table} SET trade_index=trade_index+3001 WHERE profile_id=$1 AND portfolio_id=$2 AND trade_index>$3{active}"
        );
        sqlx::query(&shift)
            .bind(owner)
            .bind(portfolio)
            .bind(index)
            .execute(&mut *tx)
            .await?;
        let settle = format!(
            "UPDATE {table} SET trade_index=trade_index-3002 WHERE profile_id=$1 AND portfolio_id=$2 AND trade_index>3000{active}"
        );
        sqlx::query(&settle)
            .bind(owner)
            .bind(portfolio)
            .execute(&mut *tx)
            .await?;
    }
    check_edit(&mut tx, owner, portfolio, &input).await?;
    sqlx::query(
        "UPDATE private_portfolios SET input=$3,result=$4,revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(portfolio)
    .bind(&input)
    .bind(DbJson(result))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
