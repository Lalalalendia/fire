use chrono::NaiveDate;
use fire_core::{CashEvent, Currency, Flow, Money, SavedAccountInput};
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::super::ApiError;

pub(super) struct AccountData {
    pub id: Uuid,
    pub label: String,
    pub opening: Money,
    pub plans: Vec<CashEvent>,
    pub other_loan_plans: Vec<CashEvent>,
}

impl AccountData {
    pub fn into_input(self) -> SavedAccountInput {
        SavedAccountInput {
            opening: self.opening,
            other_plans: self.plans,
        }
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    label: String,
    currency: String,
    person_id: Uuid,
    balance: Decimal,
    broker: bool,
}

pub(super) async fn load(
    conn: &mut PgConnection,
    owner: Uuid,
    ids: &[Uuid],
    loan_ids: &[Uuid],
    today: NaiveDate,
    first: NaiveDate,
    horizon: NaiveDate,
) -> Result<Vec<AccountData>, ApiError> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT a.id,a.label,a.currency,coalesce(a.person_id,a.profile_id) AS person_id,
            coalesce(sum(e.amount) FILTER (WHERE op.happened_on<=$3),0) AS balance,
            EXISTS(SELECT 1 FROM portfolio_cash_accounts b
                WHERE b.profile_id=a.profile_id AND b.cash_account_id=a.id) AS broker
         FROM ledger_accounts a
         JOIN financial_people p ON p.profile_id=a.profile_id AND p.id=coalesce(a.person_id,a.profile_id)
         LEFT JOIN ledger_entries e ON e.profile_id=a.profile_id AND e.account_id=a.id
         LEFT JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
         WHERE a.profile_id=$1 AND a.id=ANY($2) AND a.kind='cash' AND NOT p.archived
         GROUP BY a.profile_id,a.id,a.label,a.currency,coalesce(a.person_id,a.profile_id)
         ORDER BY array_position($2::uuid[],a.id)",
    )
    .bind(owner)
    .bind(ids)
    .bind(today)
    .fetch_all(&mut *conn)
    .await?;
    if rows.len() != ids.len() || rows.is_empty() {
        return Err(ApiError::NotFound);
    }
    if rows
        .iter()
        .any(|row| row.currency != rows[0].currency || row.person_id != rows[0].person_id)
    {
        return Err(ApiError::Bad(
            "Для сравнения выберите счета одного человека и одной валюты.".into(),
        ));
    }
    if rows.len() > 1 && rows.iter().any(|row| row.broker) {
        return Err(ApiError::Bad(
            "Сравнение нескольких счетов пока не учитывает ограничения брокерских счетов.".into(),
        ));
    }
    let currency: Currency =
        serde_json::from_value(json!(rows[0].currency)).map_err(|_| ApiError::Internal)?;
    let money = |amount| Money::new(amount, currency);
    let mut accounts = rows
        .into_iter()
        .map(|row| AccountData {
            id: row.id,
            label: row.label,
            opening: money(row.balance),
            plans: vec![],
            other_loan_plans: vec![],
        })
        .collect::<Vec<_>>();
    let plans: Vec<(Uuid, NaiveDate, String, Decimal, Decimal, bool)> = sqlx::query_as(
        "SELECT p.account_id,p.due_on,p.label,p.amount,
            abs(p.amount)-coalesce(sum(x.amount) FILTER (WHERE op.happened_on<=$4),0),
            coalesce(bool_or(o.kind IN ('loan','mortgage') AND NOT (o.id=ANY($5))),false)
         FROM planned_movements p
         LEFT JOIN plan_matches x ON x.profile_id=p.profile_id AND x.plan_id=p.id
         LEFT JOIN ledger_operations op ON op.profile_id=x.profile_id AND op.id=x.operation_id
         LEFT JOIN financial_object_plans m ON m.profile_id=p.profile_id AND m.plan_id=p.id
         LEFT JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
         WHERE p.profile_id=$1 AND p.account_id=ANY($2) AND p.due_on<=$3
           AND (m.object_id IS NULL OR NOT (m.object_id=ANY($5)) OR p.due_on<=$4)
         GROUP BY p.profile_id,p.id
         HAVING abs(p.amount)>coalesce(sum(x.amount) FILTER (WHERE op.happened_on<=$4),0)
         ORDER BY p.due_on,p.id LIMIT 4097",
    )
    .bind(owner)
    .bind(ids)
    .bind(horizon)
    .bind(today)
    .bind(loan_ids)
    .fetch_all(&mut *conn)
    .await?;
    for (id, date, label, amount, remaining, other_loan) in plans {
        let account = accounts
            .iter_mut()
            .find(|row| row.id == id)
            .ok_or(ApiError::Internal)?;
        let plan = CashEvent {
            date: date.max(first),
            amount: money(remaining),
            label,
            direction: if amount.is_sign_negative() {
                Flow::Out
            } else {
                Flow::In
            },
        };
        if other_loan && plan.direction == Flow::Out {
            account.other_loan_plans.push(plan.clone());
        }
        account.plans.push(plan);
    }
    Ok(accounts)
}
