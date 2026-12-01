use std::collections::BTreeSet;

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use fire_core::{Currency, PortfolioInput};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::ownership;

#[derive(Deserialize)]
pub(super) struct NewMargin {
    broker_account: String,
    currency: Currency,
}

fn accounts(input: Value) -> Result<BTreeSet<String>, ApiError> {
    let input: PortfolioInput = serde_json::from_value(input).map_err(|_| ApiError::Internal)?;
    Ok(input
        .trades
        .into_iter()
        .map(|trade| trade.account)
        .collect())
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let input: Value = sqlx::query_scalar(
        "SELECT p.input FROM financial_portfolio_objects l
         JOIN private_portfolios p ON p.profile_id=l.profile_id AND p.id=l.portfolio_id
         WHERE l.profile_id=$1 AND l.object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',o.id,'label',o.label,'archived',o.archived,
            'broker_account',m.broker_account,'currency',m.currency,'configured',o.settings IS NOT NULL)
         FROM financial_margin_links m JOIN financial_objects o
           ON o.profile_id=m.profile_id AND o.id=m.margin_id
         WHERE m.profile_id=$1 AND m.portfolio_object_id=$2
         ORDER BY m.broker_account,m.currency",
    )
    .bind(owner)
    .bind(object)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"accounts":accounts(input)?,"margins":rows})))
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<NewMargin>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let input: Value = sqlx::query_scalar(
        "SELECT p.input FROM financial_objects o JOIN financial_portfolio_objects l
           ON l.profile_id=o.profile_id AND l.object_id=o.id
         JOIN private_portfolios p ON p.profile_id=l.profile_id AND p.id=l.portfolio_id
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='portfolio' AND NOT o.archived
         FOR UPDATE OF o,p",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if !accounts(input)?.contains(&request.broker_account)
        || request.broker_account.chars().count() > 120
    {
        return Err(ApiError::Bad("Выберите счёт из сделок портфеля.".into()));
    }
    let code = json!(request.currency);
    let code = code.as_str().ok_or(ApiError::Internal)?;
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT margin_id FROM financial_margin_links WHERE profile_id=$1
           AND portfolio_object_id=$2 AND broker_account=$3 AND currency=$4",
    )
    .bind(owner)
    .bind(object)
    .bind(&request.broker_account)
    .bind(code)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = existing {
        return Ok(Json(json!({"id":id})));
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO financial_objects(profile_id,id,kind,label) VALUES($1,$2,'margin',$3)",
    )
    .bind(owner)
    .bind(id)
    .bind(format!("Маржинальная задолженность · {code}"))
    .execute(&mut *tx)
    .await?;
    ownership::initial(&mut tx, owner, id).await?;
    sqlx::query(
        "INSERT INTO financial_margin_links(profile_id,margin_id,portfolio_object_id,broker_account,currency)
         VALUES($1,$2,$3,$4,$5)",
    )
    .bind(owner)
    .bind(id)
    .bind(object)
    .bind(&request.broker_account)
    .bind(code)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}

pub(super) async fn describe(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
) -> Result<Option<Value>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('portfolio_object_id',m.portfolio_object_id,'broker_account',
            m.broker_account,'currency',m.currency,'portfolio_label',o.label)
         FROM financial_margin_links m JOIN financial_objects o
           ON o.profile_id=m.profile_id AND o.id=m.portfolio_object_id
         WHERE m.profile_id=$1 AND m.margin_id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(conn)
    .await?)
}

/// Lock parent before child, so archiving the portfolio cannot race with
/// restoring a margin object. The stored currency belongs to the account link.
pub(super) async fn lock_parent(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    id: Uuid,
    archived: bool,
) -> Result<Option<String>, ApiError> {
    let parent: Option<(String, bool)> = sqlx::query_as(
        "SELECT m.currency,o.archived FROM financial_margin_links m JOIN financial_objects o
           ON o.profile_id=m.profile_id AND o.id=m.portfolio_object_id
         WHERE m.profile_id=$1 AND m.margin_id=$2 FOR SHARE OF o",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    match parent {
        Some((_, true)) if !archived => Err(ApiError::Bad(
            "Сначала восстановите инвестиционный портфель.".into(),
        )),
        Some((currency, _)) => Ok(Some(currency)),
        None => Ok(None),
    }
}

pub(super) async fn guard_archive(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    id: Uuid,
    configured: bool,
    linked: bool,
) -> Result<(), ApiError> {
    let children: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_margin_links m JOIN financial_objects o
           ON o.profile_id=m.profile_id AND o.id=m.margin_id
         WHERE m.profile_id=$1 AND m.portfolio_object_id=$2 AND NOT o.archived)",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    if children {
        return Err(ApiError::Bad(
            "Сначала закройте маржинальную задолженность по счетам портфеля.".into(),
        ));
    }
    if linked {
        let amount: Option<Decimal> = sqlx::query_scalar(
            "SELECT amount FROM financial_object_valuations WHERE profile_id=$1 AND object_id=$2
             ORDER BY valued_on DESC LIMIT 1",
        )
        .bind(owner)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
        if amount.is_some_and(|value| !value.is_zero()) || (configured && amount.is_none()) {
            return Err(ApiError::Bad(
                "Укажите подтверждённый нулевой остаток долга перед архивированием.".into(),
            ));
        }
        let pending: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_object_plans m JOIN planned_movements p
               ON p.profile_id=m.profile_id AND p.id=m.plan_id
             WHERE m.profile_id=$1 AND m.object_id=$2 AND abs(p.amount) >
               coalesce((SELECT sum(x.amount) FROM plan_matches x WHERE
                 x.profile_id=p.profile_id AND x.plan_id=p.id),0))",
        )
        .bind(owner)
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
        if pending {
            return Err(ApiError::Bad("Сначала завершите плановые платежи.".into()));
        }
    }
    Ok(())
}
