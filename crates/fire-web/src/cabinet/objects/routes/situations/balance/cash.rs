use std::collections::BTreeSet;

use fire_core::{Currency, Money};
use rust_decimal::Decimal;
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::{ApiError, Component, Line, Report, Share, Source, share};

#[derive(sqlx::FromRow)]
pub(super) struct Account {
    pub(super) id: Uuid,
    pub(super) label: String,
    pub(super) currency: String,
    pub(super) balance: Decimal,
    pub(super) person_id: Uuid,
    pub(super) object_ids: Json<Vec<Uuid>>,
    pub(super) shares: Option<Json<Vec<Share>>>,
}

impl Account {
    pub(super) fn exclusive(&self, person: Uuid) -> bool {
        self.person_id == person
            && self.shares.as_ref().is_none_or(|shares| {
                shares.0.len() == 1
                    && shares.0[0].person_id == person
                    && shares.0[0].share_bps == 10_000
            })
    }
}

pub(super) async fn accounts(
    tx: &mut Transaction<'_, Postgres>,
    scope: super::Scope,
) -> Result<Vec<Account>, ApiError> {
    let rows: Vec<Account> = sqlx::query_as(
        "WITH members AS (
            SELECT object_id FROM financial_situation_members
            WHERE profile_id=$1 AND situation_id=$2 AND revision=$3
              AND object_id IS NOT NULL AND valid_from<=$4
              AND (valid_until IS NULL OR $4<valid_until)
         ), refs AS (
            SELECT m.object_id,c.account_id FROM members m
            JOIN financial_cash_objects c ON c.profile_id=$1 AND c.object_id=m.object_id
              AND c.linked_on<=$4
            UNION
            SELECT m.object_id,c.cash_account_id FROM members m
            JOIN financial_portfolio_objects p ON p.profile_id=$1 AND p.object_id=m.object_id
            JOIN portfolio_cash_accounts c ON c.profile_id=p.profile_id AND c.portfolio_id=p.portfolio_id
         ), accounts AS (
            SELECT account_id,jsonb_agg(object_id ORDER BY object_id) AS object_ids
            FROM refs GROUP BY account_id
         )
         SELECT a.id,a.label,a.currency,coalesce(a.person_id,a.profile_id) AS person_id,
            r.object_ids,b.balance,own.shares
         FROM accounts r JOIN ledger_accounts a ON a.profile_id=$1 AND a.id=r.account_id
         LEFT JOIN financial_cash_objects c ON c.profile_id=a.profile_id AND c.account_id=a.id
           AND c.linked_on<=$4
         CROSS JOIN LATERAL (
            SELECT coalesce(sum(e.amount),0) AS balance FROM ledger_entries e
            JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
            WHERE e.profile_id=$1 AND e.account_id=a.id AND op.happened_on<=$4
         ) b
         LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps)
                ORDER BY s.person_id) AS shares FROM financial_object_shares s
            WHERE s.profile_id=$1 AND s.object_id=c.object_id AND s.ownership_revision=(
                SELECT revision FROM financial_ownership_sets
                WHERE profile_id=$1 AND object_id=c.object_id AND effective_on<=$4
                ORDER BY effective_on DESC,revision DESC LIMIT 1)
         ) own ON c.object_id IS NOT NULL
         WHERE a.kind='cash' ORDER BY a.id LIMIT 1025",
    )
    .bind(scope.profile)
    .bind(scope.situation)
    .bind(scope.revision)
    .bind(scope.date)
    .fetch_all(&mut **tx)
    .await?;
    if rows.len() > 1024 {
        return Err(ApiError::Bad(
            "Слишком много денежных счетов в ситуации.".into(),
        ));
    }
    Ok(rows)
}

pub(super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    report: &mut Report,
) -> Result<(BTreeSet<Uuid>, BTreeSet<Uuid>), ApiError> {
    let scope = report.scope;
    let mut objects = BTreeSet::new();
    let mut exclusive = BTreeSet::new();
    for row in accounts(tx, scope).await? {
        if row.exclusive(scope.person) {
            exclusive.insert(row.id);
        }
        let currency: Currency = serde_json::from_value(serde_json::json!(row.currency))
            .map_err(|_| ApiError::Internal)?;
        let gross = Money::new(row.balance, currency);
        let included = if let Some(shares) = &row.shares {
            share(gross, &shares.0, scope.person)?
        } else {
            Money::new(
                if row.person_id == scope.person {
                    row.balance
                } else {
                    Decimal::ZERO
                },
                currency,
            )
        };
        let source = Source {
            kind: "cash_account",
            id: row.id,
            label: row.label,
            revision: None,
        };
        if row.object_ids.0.len() > 1 {
            report.exclude(
                &source,
                "cash_account_deduplicated",
                serde_json::json!({
                    "object_ids":row.object_ids.0
                }),
            );
        }
        objects.extend(row.object_ids.0);
        report.push(Line {
            source,
            component: Component::Cash,
            valued_on: scope.date,
            basis: "ledger_balance",
            gross,
            included,
            economic_bank_debt: None,
            counterparty_id: None,
        })?;
    }
    Ok((objects, exclusive))
}
