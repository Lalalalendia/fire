//! Account-specific presentation of the same cash-flow model as the currency total.
use std::collections::BTreeMap;

use chrono::NaiveDate;
use fire_core::{CashEvent, Currency, Flow, Money, forecast};
use rust_decimal::Decimal;
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

use super::ApiError;

#[derive(sqlx::FromRow)]
pub(super) struct OpeningAccount {
    pub id: Uuid,
    pub label: String,
    pub currency: String,
    pub amount: Decimal,
}

pub(super) async fn opening(
    conn: &mut PgConnection,
    owner: Uuid,
    as_of: NaiveDate,
    person: Option<Uuid>,
) -> Result<Vec<OpeningAccount>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT a.id,a.label,a.currency,coalesce(sum(e.amount) FILTER (WHERE o.happened_on <= $2),0) AS amount
         FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.profile_id=a.profile_id AND e.account_id=a.id
         LEFT JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         WHERE a.profile_id=$1 AND a.kind='cash'
           AND ($3::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$3)
         GROUP BY a.profile_id,a.id,a.label,a.currency ORDER BY a.label,a.id",
    )
    .bind(owner)
    .bind(as_of)
    .bind(person)
    .fetch_all(conn)
    .await?)
}

#[derive(Serialize)]
pub(super) struct AccountForecast {
    account_id: Uuid,
    label: String,
    currency: Currency,
    opening: Money,
    closing: Money,
    minimum: Money,
    shortfall: Option<Shortfall>,
}

#[derive(Serialize)]
struct Shortfall {
    date: NaiveDate,
    amount: Money,
    opening: Money,
    closing: Money,
    events: Vec<CashEvent>,
}

pub(super) fn project(
    accounts: &[OpeningAccount],
    as_of: NaiveDate,
    events: &[(Uuid, CashEvent)],
) -> Result<Vec<AccountForecast>, ApiError> {
    let mut by_account = BTreeMap::<Uuid, Vec<CashEvent>>::new();
    for (account, event) in events {
        by_account.entry(*account).or_default().push(event.clone());
    }
    let mut rows = Vec::with_capacity(accounts.len());
    for account in accounts {
        let currency = super::parse_currency(&account.currency)?;
        let opening = Money::new(account.amount, currency);
        let mut events = by_account.remove(&account.id).unwrap_or_default();
        if events.iter().any(|event| event.amount.currency != currency) {
            return Err(ApiError::Internal);
        }
        // Also detect a negative opening balance on a day without any movements.
        events.push(CashEvent {
            date: as_of,
            direction: Flow::In,
            amount: Money::new(Decimal::ZERO, currency),
            label: "Остаток на дату факта".into(),
        });
        let value =
            forecast(&[opening], &[], &events).map_err(|error| ApiError::Bad(error.to_string()))?;
        let shortfall = value.first_shortfall.get(&currency).and_then(|date| {
            value
                .days
                .iter()
                .find(|day| day.date == *date)
                .map(|day| Shortfall {
                    date: day.date,
                    amount: Money::new(-day.lowest.amount, currency),
                    opening: day.opening,
                    closing: day.closing,
                    events: day
                        .events
                        .iter()
                        .filter(|event| !event.amount.amount.is_zero())
                        .cloned()
                        .collect(),
                })
        });
        rows.push(AccountForecast {
            account_id: account.id,
            label: account.label.clone(),
            currency,
            opening,
            closing: value.closing[&currency],
            minimum: value.minimum[&currency],
            shortfall,
        });
    }
    // A plan or interest credit must not be silently detached from its account.
    if !by_account.is_empty() {
        return Err(ApiError::Internal);
    }
    Ok(rows)
}
