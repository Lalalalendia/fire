use std::collections::BTreeSet;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use fire_core::{
    DistributedCashTerms, DistributedStatementPayment, validate_statement_id,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, candidates, contract_index};

#[derive(Deserialize)]
pub(super) struct Page {
    revision: Option<i64>,
    contract_index: Option<i32>,
    after: Option<String>,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    if let Some(after) = &page.after {
        validate_statement_id(after).map_err(|error| ApiError::Bad(error.to_string()))?;
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let snapshot: Option<(i64, DbJson<DistributedCashTerms>)> = sqlx::query_as(
        "SELECT r.revision,r.terms FROM distributed_loans l
         JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id
          AND r.revision=coalesce($3,l.revision)
         WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(page.revision)
    .fetch_optional(&mut *tx)
    .await?;
    let (revision, DbJson(terms)) = snapshot.ok_or(ApiError::NotFound)?;
    let contract = contract_index(&terms, page.contract_index)?;
    let occupied: BTreeSet<i32> = sqlx::query_scalar(
        "SELECT payment_index FROM distributed_statement_matches
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    let mut rows: Vec<(String, DbJson<DistributedStatementPayment>, Option<i32>)> = sqlx::query_as(
        "SELECT p.source_ref,p.payload,m.payment_index
             FROM distributed_statement_payments p
             LEFT JOIN distributed_statement_matches m
               ON m.profile_id=p.profile_id AND m.loan_id=p.loan_id
              AND m.external_id=p.external_id AND m.revision=$3 AND m.contract_index=p.contract_index
             WHERE p.profile_id=$1 AND p.loan_id=$2 AND p.contract_index=$4
               AND ($5::text IS NULL OR p.external_id>$5)
             ORDER BY p.external_id LIMIT 101",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(contract)
    .bind(page.after)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().map(|(_, row, _)| row.0.external_id.clone())
    } else {
        None
    };
    let rows: Vec<_> = rows
        .into_iter()
        .map(|(source_ref, DbJson(row), matched)| {
            let candidates = candidates(&terms, contract, &row);
            let available: Vec<_> = candidates
                .iter()
                .copied()
                .filter(|&index| i32::try_from(index).is_ok_and(|index| !occupied.contains(&index)))
                .collect();
            let status = if matched.is_some() {
                "matched"
            } else if candidates.is_empty() {
                "unmatched"
            } else if available.is_empty() {
                "occupied"
            } else if available.len() == 1 {
                "candidate"
            } else {
                "ambiguous"
            };
            json!({
                "source_ref":source_ref,"payment":row,"status":status,
                "candidate_indices":candidates,"available_candidate_indices":available,
                "matched_payment_index":matched
            })
        })
        .collect();
    Ok(Json(
        json!({"revision":revision,"contract_index":contract,"rows":rows,"next_cursor":next}),
    ))
}
