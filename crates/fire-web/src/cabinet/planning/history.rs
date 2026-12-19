//! Durable provenance for newly inserted CSV operations and read-only statement reconciliation.
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::cabinet::ledger::{Entry, NewOperation, write_operation_outcome};
use crate::cabinet::{ApiError, Cabinet, auth};

pub(super) async fn record(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    source: &str,
    currency: &str,
    preview_token: &str,
    created: &[Uuid],
) -> Result<Option<Uuid>, ApiError> {
    let identity = serde_json::to_vec(&("fire-import-batch-v1", owner, preview_token))
        .map_err(|_| ApiError::Internal)?;
    let id = Uuid::new_v5(&Uuid::NAMESPACE_OID, &identity);
    if created.is_empty() {
        // A lost receipt may be retried after every operation already exists.
        // Never create a batch for old postings or an all-existing overlap.
        return sqlx::query_scalar("SELECT id FROM import_batches WHERE profile_id=$1 AND id=$2")
            .bind(owner)
            .bind(id)
            .fetch_optional(&mut **tx)
            .await
            .map_err(ApiError::from);
    }
    sqlx::query("INSERT INTO import_batches(profile_id,id,source,currency,preview_token) VALUES($1,$2,$3,$4,$5)")
        .bind(owner).bind(id).bind(source).bind(currency).bind(preview_token)
        .execute(&mut **tx).await?;
    sqlx::query(
        "INSERT INTO import_batch_operations(profile_id,batch_id,operation_id,position)
         SELECT $1,$2,operation_id,position::smallint FROM unnest($3::uuid[]) WITH ORDINALITY AS item(operation_id,position)",
    )
    .bind(owner)
    .bind(id)
    .bind(created)
    .execute(&mut **tx)
    .await?;
    Ok(Some(id))
}

pub(in crate::cabinet) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',b.id,'source',b.source,'currency',b.currency,'created_at',b.created_at,'reversed_at',b.reversed_at,
           'count',(SELECT count(*) FROM import_batch_operations i WHERE i.profile_id=b.profile_id AND i.batch_id=b.id))
         FROM import_batches b WHERE b.profile_id=$1 ORDER BY b.created_at DESC,b.id DESC LIMIT 100",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

pub(in crate::cabinet) async fn detail(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let result = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',b.id,'source',b.source,'currency',b.currency,'created_at',b.created_at,'reversed_at',b.reversed_at,
          'operations',(
            SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'date',o.happened_on,'label',o.label,'reversal_operation_id',i.reversal_operation_id,
              'entries',(SELECT jsonb_agg(jsonb_build_object('account_id',a.id,'label',a.label,'amount',e.amount::text)
                ORDER BY a.id) FROM ledger_entries e JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
                WHERE e.profile_id=o.profile_id AND e.operation_id=o.id)) ORDER BY i.position),'[]')
            FROM import_batch_operations i JOIN ledger_operations o ON o.profile_id=i.profile_id AND o.id=i.operation_id
            WHERE i.profile_id=b.profile_id AND i.batch_id=b.id))
         FROM import_batches b WHERE b.profile_id=$1 AND b.id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(result))
}

#[derive(Deserialize)]
pub(in crate::cabinet) struct StatementBalance {
    account_id: Uuid,
    from: NaiveDate,
    through: NaiveDate,
    bank_opening: Decimal,
    bank_closing: Decimal,
}

fn sub(left: Decimal, right: Decimal) -> Result<Decimal, ApiError> {
    left.checked_sub(right).ok_or(ApiError::Internal)
}

pub(in crate::cabinet) async fn reconcile(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<StatementBalance>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let opening = input.bank_opening.normalize();
    let closing = input.bank_closing.normalize();
    let today = Utc::now().date_naive();
    if input.from > today || input.through > today {
        return Err(ApiError::Bad(
            "Сверка выписки доступна только по сегодняшнюю дату.".into(),
        ));
    }
    if input.from > input.through {
        return Err(ApiError::Bad(
            "Конец периода не может быть раньше начала.".into(),
        ));
    }
    if [opening, closing]
        .iter()
        .any(|amount| amount.scale() > 2 || amount.abs() > Decimal::from(1_000_000_000_000_000u64))
    {
        return Err(ApiError::Bad(
            "Проверьте период и остатки выписки (не более двух знаков после разделителя).".into(),
        ));
    }
    // A single SQL statement sees a consistent ledger snapshot. Opening is before
    // the first date; closing includes all actual postings on the last date.
    let (currency, ledger_opening, ledger_closing): (String, Decimal, Decimal) = sqlx::query_as(
        "SELECT a.currency,
             coalesce(sum(e.amount) FILTER (WHERE o.happened_on < $3),0),
             coalesce(sum(e.amount) FILTER (WHERE o.happened_on <= $4),0)
         FROM ledger_accounts a
         LEFT JOIN ledger_entries e ON e.profile_id=a.profile_id AND e.account_id=a.id
         LEFT JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND a.system_key IS NULL
         GROUP BY a.currency",
    )
    .bind(owner)
    .bind(input.account_id)
    .bind(input.from)
    .bind(input.through)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    let opening_difference = sub(ledger_opening, opening)?;
    let closing_difference = sub(ledger_closing, closing)?;
    let bank_movement = sub(closing, opening)?;
    let ledger_movement = sub(ledger_closing, ledger_opening)?;
    let movement_difference = sub(ledger_movement, bank_movement)?;
    Ok(Json(json!({
        "account_id": input.account_id, "currency": currency,
        "from": input.from, "through": input.through,
        "matches": opening_difference.is_zero() && closing_difference.is_zero(),
        "opening": {"bank":opening.to_string(),"ledger":ledger_opening.to_string(),"difference":opening_difference.to_string()},
        "movement": {"bank":bank_movement.to_string(),"ledger":ledger_movement.to_string(),"difference":movement_difference.to_string()},
        "closing": {"bank":closing.to_string(),"ledger":ledger_closing.to_string(),"difference":closing_difference.to_string()}
    })))
}

#[derive(Deserialize)]
pub(in crate::cabinet) struct ReverseInput {
    confirm: bool,
}

pub(in crate::cabinet) async fn reverse(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<ReverseInput>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if !input.confirm {
        return Err(ApiError::Bad("Подтвердите отмену пакета.".into()));
    }
    let mut tx = cabinet.pool.begin().await?;
    let already_reversed: bool = sqlx::query_scalar(
        "SELECT reversed_at IS NOT NULL FROM import_batches WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let originals: Vec<(Uuid, NaiveDate, String)> = sqlx::query_as(
        "SELECT o.id,o.happened_on,o.label FROM import_batch_operations i
         JOIN ledger_operations o ON o.profile_id=i.profile_id AND o.id=i.operation_id
         WHERE i.profile_id=$1 AND i.batch_id=$2 ORDER BY o.id FOR UPDATE OF o",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    if originals.is_empty() {
        return Err(ApiError::Internal);
    }
    if !already_reversed {
        let ids: Vec<_> = originals.iter().map(|row| row.0).collect();
        // These associations must remain consistent with their own domain's
        // history. Refuse the whole batch rather than unlinking implicitly.
        let linked: bool = sqlx::query_scalar(
            "SELECT
                EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM portfolio_ledger_links WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM savings_interest_links WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM financial_object_actuals WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM financial_movement_corrections WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM exchange_operations WHERE profile_id=$1 AND operation_id=ANY($2))
                OR EXISTS(SELECT 1 FROM portfolio_trade_postings WHERE profile_id=$1
                    AND (operation_id=ANY($2) OR reversal_operation_id=ANY($2)))",
        )
        .bind(owner)
        .bind(&ids)
        .fetch_one(&mut *tx)
        .await?;
        if linked {
            return Err(ApiError::Bad(
                "Пакет содержит связанные операции. Сначала проверьте связи с планами, портфелем, процентами или объектами.".into(),
            ));
        }
        for (original, date, label) in &originals {
            let entries: Vec<(Uuid, Decimal)> = sqlx::query_as(
                "SELECT account_id,-amount FROM ledger_entries WHERE profile_id=$1 AND operation_id=$2 ORDER BY account_id",
            )
            .bind(owner)
            .bind(original)
            .fetch_all(&mut *tx)
            .await?;
            let identity = serde_json::to_vec(&("fire-import-reversal-v1", owner, original))
                .map_err(|_| ApiError::Internal)?;
            let reversal = Uuid::new_v5(&Uuid::NAMESPACE_OID, &identity);
            let name: String = format!("Отмена импорта: {label}")
                .chars()
                .take(120)
                .collect();
            let created = write_operation_outcome(
                &mut tx,
                owner,
                NewOperation {
                    id: reversal,
                    happened_on: *date,
                    label: name,
                    entries: entries
                        .into_iter()
                        .map(|(account_id, amount)| Entry { account_id, amount })
                        .collect(),
                },
            )
            .await?;
            if !created {
                return Err(ApiError::Conflict);
            }
            sqlx::query(
                "UPDATE import_batch_operations SET reversal_operation_id=$3
                 WHERE profile_id=$1 AND operation_id=$2",
            )
            .bind(owner)
            .bind(original)
            .bind(reversal)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("UPDATE import_batches SET reversed_at=now() WHERE profile_id=$1 AND id=$2")
            .bind(owner)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({
        "id": id, "reversed": true, "count": originals.len(),
        "already_reversed": already_reversed
    })))
}
