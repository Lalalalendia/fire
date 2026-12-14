use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use fire_core::{DistributedCashTerms, DistributedRefinanceRequest, apply_distributed_refinance};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, Snapshot, auth, insert_revision, label};

#[derive(Deserialize)]
struct ApplyRequest {
    revision: i64,
    new_bank_object_id: Uuid,
    source_ref: String,
    confirmed: bool,
    request: DistributedRefinanceRequest,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/contracts",
            get(contracts),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/refinance",
            post(apply),
        )
}

async fn contracts(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(c)-'profile_id' FROM distributed_loan_contracts c
         WHERE profile_id=$1 AND loan_id=$2 ORDER BY contract_index",
    )
    .bind(profile)
    .bind(id)
    .fetch_all(&cabinet.pool)
    .await?;
    if rows.is_empty() {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"contracts":rows})))
}

async fn apply(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ApplyRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let source = label(&request.source_ref)?;
    if !request.confirmed {
        return Err(ApiError::Bad(
            "Подтвердите завершённое рефинансирование.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let (revision, borrower, name): (i64, Uuid, String) = sqlx::query_as(
        "SELECT revision,borrower_id,label FROM distributed_loans
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let DbJson(terms): DbJson<DistributedCashTerms> = sqlx::query_scalar(
        "SELECT terms FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_one(&mut *tx)
    .await?;
    let kind: String = sqlx::query_scalar(
        "SELECT kind FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND NOT archived FOR SHARE",
    )
    .bind(profile)
    .bind(request.new_bank_object_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if !matches!(kind.as_str(), "loan" | "mortgage") {
        return Err(ApiError::Bad("Выберите новый банковский кредит.".into()));
    }
    let contract_person: Option<Uuid> = sqlx::query_scalar(
        "SELECT contract_person_id FROM financial_ownership_sets
         WHERE profile_id=$1 AND object_id=$2 AND effective_on<=$3
         ORDER BY effective_on DESC,revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(request.new_bank_object_id)
    .bind(request.request.refinance_on)
    .fetch_optional(&mut *tx)
    .await?;
    if contract_person != Some(borrower) {
        return Err(ApiError::Bad(
            "Новый договор должен иметь того же заёмщика.".into(),
        ));
    }
    let transition = apply_distributed_refinance(&terms, &request.request)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let next = revision.checked_add(1).ok_or(ApiError::Internal)?;
    let index = i32::try_from(transition.terms.owner.loan.refinancings.len())
        .map_err(|_| ApiError::Internal)?;
    insert_revision(
        &mut tx,
        profile,
        id,
        next,
        Snapshot {
            label: &name,
            terms: &transition.terms,
            result: &transition.result,
        },
    )
    .await?;
    sqlx::query(
        "INSERT INTO distributed_loan_contracts
         (profile_id,loan_id,contract_index,bank_object_id,start_revision,starts_on,source_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(profile)
    .bind(id)
    .bind(index)
    .bind(request.new_bank_object_id)
    .bind(next)
    .bind(request.request.refinance_on)
    .bind(source)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE distributed_loans SET revision=$3,bank_object_id=$4,updated_at=now()
         WHERE profile_id=$1 AND id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(next)
    .bind(request.new_bank_object_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "id":id,"revision":next,"bank_object_id":request.new_bank_object_id,
        "contract_index":index,"transition":transition
    })))
}
