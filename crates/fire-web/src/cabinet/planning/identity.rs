//! Bank row identifiers are scoped to a statement account; older installations
//! did not include that account in the canonical UUID. Reuse an existing old
//! receipt if it has the selected statement leg, preserving retries/reversal.
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::cabinet::ApiError;

fn scoped_id(
    owner: Uuid,
    source: &str,
    account: Uuid,
    external_id: &str,
) -> Result<Uuid, ApiError> {
    let identity = serde_json::to_vec(&(
        "fire-mapped-statement-v2",
        owner,
        source,
        account,
        external_id,
    ))
    .map_err(|_| ApiError::Internal)?;
    Ok(Uuid::new_v5(&Uuid::NAMESPACE_OID, &identity))
}

pub(super) async fn operation_id(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    source: &str,
    row: &super::ResolvedRow,
    statement_account: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let identity = serde_json::to_vec(&(owner, source, &row.id)).map_err(|_| ApiError::Internal)?;
    let legacy = Uuid::new_v5(&Uuid::NAMESPACE_OID, &identity);
    let Some(account) = statement_account else {
        return classic_id(tx, owner, source, row, legacy).await;
    };
    let scoped = scoped_id(owner, source, account, &row.id)?;
    // Prefer a new scoped receipt if both identifiers already exist. For old
    // transfers the historical source side is unknown; choosing the legacy
    // receipt when both possible statement accounts were its legs is the safe
    // choice (never duplicate actual postings in an ambiguous replay).
    let stored: Option<Uuid> = sqlx::query_scalar(
        "SELECT o.id FROM ledger_operations o WHERE o.profile_id=$1 AND (
            o.id=$2 OR (o.id=$3 AND EXISTS(SELECT 1 FROM ledger_entries e
                WHERE e.profile_id=o.profile_id AND e.operation_id=o.id AND e.account_id=$4))
         ) ORDER BY (o.id=$2) DESC LIMIT 1",
    )
    .bind(owner)
    .bind(scoped)
    .bind(legacy)
    .bind(account)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(stored.unwrap_or(scoped))
}

// A user switching from mapped to classic cannot specify the statement
// side. Check both legs' namespaces, preserving the old identifier first,
// then prefer the exact receipt when both sides have an independent row.
async fn classic_id(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    source: &str,
    row: &super::ResolvedRow,
    legacy: Uuid,
) -> Result<Uuid, ApiError> {
    let ids = [
        legacy,
        scoped_id(owner, source, row.from, &row.id)?,
        scoped_id(owner, source, row.to, &row.id)?,
    ];
    let name = row.label.trim();
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT o.id FROM ledger_operations o WHERE o.profile_id=$1 AND (
           o.id=$2 OR (o.id=ANY($3) AND EXISTS(SELECT 1 FROM ledger_entries e
            WHERE e.profile_id=o.profile_id AND e.operation_id=o.id AND e.account_id=$4)
            AND EXISTS(SELECT 1 FROM ledger_entries e WHERE e.profile_id=o.profile_id
               AND e.operation_id=o.id AND e.account_id=$5))
         ) ORDER BY (o.id=$2) DESC, (
            o.happened_on=$6 AND o.label=$7 AND EXISTS(SELECT 1 FROM ledger_entries e
               WHERE e.profile_id=o.profile_id AND e.operation_id=o.id AND e.account_id=$4 AND e.amount=$8)
         ) DESC, o.id LIMIT 1",
    )
    .bind(owner)
    .bind(legacy)
    .bind(&ids[..])
    .bind(row.from)
    .bind(row.to)
    .bind(row.date)
    .bind(name)
    .bind(-row.amount)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(existing.unwrap_or(legacy))
}
