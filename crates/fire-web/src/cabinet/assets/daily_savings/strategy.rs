use chrono::NaiveDate;
use fire_core::SavedSavingsInput;
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::cabinet::plan::forecast_plans;

use super::{
    ApiError, account,
    projection::{linked_interest_dates, payment_account},
    read_input, settings_terms,
};

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    label: String,
    revision: i64,
    account_id: Uuid,
    settings: Value,
}

#[derive(Serialize)]
pub(in crate::cabinet::assets) struct SavingsSource {
    pub object_id: Uuid,
    pub label: String,
    pub revision: i64,
    pub account: usize,
    pub account_id: Uuid,
    pub payout_account: usize,
    pub payout_account_id: Uuid,
    pub payout_label: String,
}

/// Read the contract, actual history and payout route in the same snapshot
/// as the scenario's opening balances and remaining plans.
pub(in crate::cabinet::assets) async fn strategy_sources(
    conn: &mut PgConnection,
    owner: Uuid,
    accounts: &[Uuid],
    today: NaiveDate,
    horizon: NaiveDate,
) -> Result<(Vec<SavedSavingsInput>, Vec<SavingsSource>), ApiError> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT o.id,o.label,o.revision,c.account_id,o.settings
         FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         WHERE o.profile_id=$1 AND NOT o.archived AND c.account_id=ANY($2)
           AND o.settings->>'type'='daily_savings'
         ORDER BY array_position($2::uuid[],c.account_id)",
    )
    .bind(owner)
    .bind(accounts)
    .fetch_all(&mut *conn)
    .await?;
    let mut inputs = Vec::with_capacity(rows.len());
    let mut sources = Vec::with_capacity(rows.len());
    let plans = forecast_plans(conn, owner, today, horizon, None, Some(accounts)).await?;
    for row in rows {
        let terms = settings_terms(row.settings)?;
        let source = account(conn, owner, row.account_id).await?;
        if !source.eligible {
            return Err(ApiError::Bad(format!(
                "{}: накопительный счёт недоступен.",
                row.label
            )));
        }
        let payout = payment_account(conn, owner, &source, &terms)
            .await?
            .ok_or_else(|| {
                ApiError::Bad(format!(
                    "{}: укажите счёт выплаты процентов в условиях накоплений.",
                    row.label
                ))
            })?;
        let source_index = accounts
            .iter()
            .position(|&id| id == row.account_id)
            .ok_or(ApiError::Internal)?;
        let payout_index = accounts
            .iter()
            .position(|&id| id == payout)
            .ok_or_else(|| {
                ApiError::Bad(format!(
                    "{}: добавьте в сравнение счёт выплаты процентов.",
                    row.label
                ))
            })?;
        let payout_label = if payout == source.id {
            source.label.clone()
        } else {
            account(conn, owner, payout).await?.label
        };
        let history = read_input(conn, owner, &source, &terms, today, horizon).await?;
        inputs.push(SavedSavingsInput {
            account: source_index,
            payout_account: payout_index,
            history,
            manual_interest_dates: linked_interest_dates(source.id, Some(payout), today, &plans),
        });
        sources.push(SavingsSource {
            object_id: row.id,
            label: row.label,
            revision: row.revision,
            account: source_index,
            account_id: source.id,
            payout_account: payout_index,
            payout_account_id: payout,
            payout_label,
        });
    }
    Ok((inputs, sources))
}
