use chrono::NaiveDate;
use fire_core::Currency;
use rust_decimal::Decimal;
use serde::Serialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{ApiError, Scope};

#[derive(sqlx::FromRow, Serialize)]
pub(super) struct Actual {
    date: NaiveDate,
    currency: String,
    operations: i64,
    gross_in: Decimal,
    gross_out: Decimal,
    offset: Decimal,
    net: Decimal,
}

pub(super) async fn actual(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    from: NaiveDate,
    accounts: &[Uuid],
) -> Result<Vec<Actual>, ApiError> {
    Ok(sqlx::query_as(
        "WITH movements AS (
            SELECT op.happened_on AS date,e.currency,op.id,
                coalesce(sum(e.amount) FILTER (WHERE e.amount>0),0) AS incoming,
                coalesce(-sum(e.amount) FILTER (WHERE e.amount<0),0) AS outgoing
            FROM ledger_entries e JOIN ledger_operations op
              ON op.profile_id=e.profile_id AND op.id=e.operation_id
            WHERE e.profile_id=$1 AND e.account_id=ANY($2)
              AND op.happened_on BETWEEN $3 AND $4
            GROUP BY op.happened_on,e.currency,op.id
         )
         SELECT date,currency,count(*) AS operations,
            sum(incoming) AS gross_in,sum(outgoing) AS gross_out,
            sum(least(incoming,outgoing)) AS offset,sum(incoming-outgoing) AS net
         FROM movements GROUP BY date,currency ORDER BY date,currency",
    )
    .bind(scope.profile)
    .bind(accounts)
    .bind(from)
    .bind(scope.date)
    .fetch_all(&mut **tx)
    .await?)
}

#[derive(Serialize, sqlx::FromRow)]
struct RawPlan {
    id: Uuid,
    account_id: Uuid,
    label: String,
    due_on: NaiveDate,
    currency: String,
    amount: Decimal,
    remaining: Decimal,
}

#[derive(Clone, Serialize)]
pub(super) struct Plan {
    pub id: Uuid,
    pub account_id: Uuid,
    pub label: String,
    pub due_on: NaiveDate,
    pub currency: Currency,
    pub amount: Decimal,
    pub remaining: Decimal,
}

pub(super) async fn plans(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
    accounts: &[Uuid],
) -> Result<Vec<Plan>, ApiError> {
    let rows: Vec<RawPlan> = sqlx::query_as(
        "SELECT p.id,p.account_id,p.label,p.due_on,a.currency,p.amount,
            abs(p.amount)-coalesce(sum(m.amount) FILTER (WHERE op.happened_on<=$3),0) AS remaining
         FROM planned_movements p JOIN ledger_accounts a
           ON a.profile_id=p.profile_id AND a.id=p.account_id
         LEFT JOIN plan_matches m ON m.profile_id=p.profile_id AND m.plan_id=p.id
         LEFT JOIN ledger_operations op ON op.profile_id=m.profile_id AND op.id=m.operation_id
         WHERE p.profile_id=$1 AND p.account_id=ANY($2) AND p.due_on<=$4
         GROUP BY p.profile_id,p.id,a.currency
         HAVING abs(p.amount)>coalesce(sum(m.amount) FILTER (WHERE op.happened_on<=$3),0)
         ORDER BY p.due_on,p.id LIMIT 4001",
    )
    .bind(scope.profile)
    .bind(accounts)
    .bind(scope.date)
    .bind(through)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() > 4000 {
        return Err(ApiError::Bad("Слишком много планов для прогноза.".into()));
    }
    rows.into_iter()
        .map(|row| {
            Ok(Plan {
                id: row.id,
                account_id: row.account_id,
                label: row.label,
                due_on: row.due_on,
                currency: serde_json::from_value(serde_json::json!(row.currency))
                    .map_err(|_| ApiError::Internal)?,
                amount: row.amount,
                remaining: row.remaining,
            })
        })
        .collect()
}

#[derive(sqlx::FromRow, Serialize)]
pub(super) struct Diagnostics {
    pub uncovered_plans: i64,
    pub debt_products: i64,
    pub distributed_loans: i64,
    pub membership_changes: i64,
    pub future_postings: i64,
}

pub(super) async fn diagnostics(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
    accounts: &[Uuid],
) -> Result<Diagnostics, ApiError> {
    Ok(sqlx::query_as(
        "WITH members AS (
            SELECT * FROM financial_situation_members
            WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
         ), active AS (
            SELECT * FROM members WHERE valid_from<=$4
              AND (valid_until IS NULL OR $4<valid_until)
         )
         SELECT
           (SELECT count(DISTINCT p.id) FROM active m
            JOIN financial_object_plans l ON l.profile_id=$1 AND l.object_id=m.object_id
            JOIN planned_movements p ON p.profile_id=$1 AND p.id=l.plan_id
            WHERE p.due_on<=$5 AND l.person_id=$6 AND NOT (p.account_id=ANY($7))
              AND abs(p.amount)>coalesce((SELECT sum(pm.amount) FROM plan_matches pm
                JOIN ledger_operations op ON op.profile_id=pm.profile_id AND op.id=pm.operation_id
                WHERE pm.profile_id=$1 AND pm.plan_id=p.id AND op.happened_on<=$4),0)
           ) AS uncovered_plans,
           (SELECT count(*) FROM active m JOIN financial_objects o
              ON o.profile_id=$1 AND o.id=m.object_id
            WHERE o.kind IN ('loan','mortgage','margin','credit_card','installment')) AS debt_products,
           (SELECT count(*) FROM active WHERE distributed_loan_id IS NOT NULL) AS distributed_loans,
           (SELECT count(*) FROM members WHERE kind<>'person' AND
             ((valid_from>$4 AND valid_from<=$5) OR (valid_until>$4 AND valid_until<=$5))
           ) AS membership_changes,
           (SELECT count(DISTINCT op.id) FROM ledger_entries e JOIN ledger_operations op
             ON op.profile_id=e.profile_id AND op.id=e.operation_id
            WHERE e.profile_id=$1 AND e.account_id=ANY($7)
              AND op.happened_on>$4 AND op.happened_on<=$5) AS future_postings",
    )
    .bind(scope.profile)
    .bind(scope.situation)
    .bind(scope.revision)
    .bind(scope.date)
    .bind(through)
    .bind(scope.person)
    .bind(accounts)
    .fetch_one(&mut **tx)
    .await?)
}
