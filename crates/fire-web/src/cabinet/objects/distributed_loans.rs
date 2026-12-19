mod calendar;
mod forecast;
mod payment_preview;
pub(super) mod reconciliation;
mod sharing;
mod statement;

use std::collections::{BTreeMap, BTreeSet};

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use chrono::{NaiveDate, Utc};
use fire_core::{DistributedCashResult, DistributedCashTerms, Money, calculate_distributed_cash};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label};
use super::people;

const BASE_CALCULATION_VERSION: &str = "dist-01c";
const PRIVATE_CALCULATION_VERSION: &str = "dist-05";

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(payment_preview::routes())
        .merge(forecast::routes())
        .merge(calendar::routes())
        .merge(statement::routes())
        .merge(sharing::routes())
        .route("/api/v1/cabinet/distributed-loans", get(list).post(create))
        .route(
            "/api/v1/cabinet/distributed-loans/{id}",
            get(load).post(update),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/revisions",
            get(history),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/revisions/{revision}",
            get(load_revision),
        )
}

#[derive(Deserialize)]
pub(super) struct NewLoan {
    pub(super) id: Uuid,
    pub(super) bank_object_id: Uuid,
    pub(super) label: String,
    pub(super) terms: DistributedCashTerms,
}

#[derive(Deserialize)]
struct ChangeLoan {
    revision: i64,
    label: String,
    terms: DistributedCashTerms,
}

#[derive(Deserialize)]
struct Page {
    after: Option<Uuid>,
}

#[derive(Deserialize)]
struct RevisionPage {
    after: Option<i64>,
}

struct Snapshot<'a> {
    label: &'a str,
    terms: &'a DistributedCashTerms,
    result: &'a DistributedCashResult,
}

fn calculate(terms: &DistributedCashTerms) -> Result<DistributedCashResult, ApiError> {
    calculate_distributed_cash(terms).map_err(|error| ApiError::Bad(error.to_string()))
}

fn person_id(raw: &str) -> Result<Uuid, ApiError> {
    let invalid = || ApiError::Bad("Используйте идентификатор человека из справочника.".into());
    let id = Uuid::parse_str(raw).map_err(|_| invalid())?;
    if id.to_string() != raw {
        return Err(invalid());
    }
    Ok(id)
}

fn opening_shares(terms: &DistributedCashTerms) -> BTreeMap<&str, Money> {
    terms
        .owner
        .loan
        .shares
        .iter()
        .map(|share| (share.participant_id.as_str(), share.principal))
        .collect()
}

fn same_opening(old: &DistributedCashTerms, new: &DistributedCashTerms) -> bool {
    let a = &old.owner.loan;
    let b = &new.owner.loan;
    old.owner.owner_id == new.owner.owner_id
        && a.principal == b.principal
        && a.balance_on == b.balance_on
        && a.annual_percent == b.annual_percent
        && a.day_count == b.day_count
        && opening_shares(old) == opening_shares(new)
}

fn confirmed_on(date: NaiveDate, today: NaiveDate) -> Result<(), ApiError> {
    if date > today {
        return Err(ApiError::Bad(
            "Дата подтверждённого банковского платежа не может быть в будущем. Для будущего платежа используйте прогноз.".into(),
        ));
    }
    Ok(())
}

fn confirm_new_payments(
    old: Option<&DistributedCashTerms>,
    new: &DistributedCashTerms,
) -> Result<(), ApiError> {
    let today = Utc::now().date_naive();
    // Existing historical rows are never rewritten. On update any exact
    // future-dated row already stored may survive, but cannot be added or edited.
    let mut existing = old
        .into_iter()
        .flat_map(|terms| &terms.owner.loan.payments)
        .filter(|payment| payment.date > today);
    for payment in &new.owner.loan.payments {
        if payment.date > today && !existing.any(|stored| stored == payment) {
            confirmed_on(payment.date, today)?;
        }
    }
    Ok(())
}

fn same_closed_contracts(old: &DistributedCashTerms, new: &DistributedCashTerms) -> bool {
    let a = &old.owner.loan;
    let b = &new.owner.loan;
    if a.refinancings != b.refinancings {
        return false;
    }
    let Some(last) = a.refinancings.last() else {
        return true;
    };
    let count = last.after_payment_count;
    let closed_rates = |terms: &fire_core::DistributedLoanTerms| {
        terms
            .rate_changes
            .iter()
            .filter(|change| change.effective_on <= last.date)
            .map(|change| (change.effective_on, change.annual_percent))
            .collect::<BTreeMap<_, _>>()
    };
    a.payments.get(..count) == b.payments.get(..count)
        && closed_rates(a) == closed_rates(b)
        && b.as_of >= last.date
}

async fn insert_revision(
    conn: &mut PgConnection,
    profile: Uuid,
    id: Uuid,
    revision: i64,
    snapshot: Snapshot<'_>,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO distributed_loan_revisions
         (profile_id,loan_id,revision,label,calculation_version,terms,result)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(snapshot.label)
    .bind(if !snapshot.terms.owner.loan.refinancings.is_empty() {
        "dist-11b"
    } else if snapshot.terms.private_terms.is_some() {
        PRIVATE_CALCULATION_VERSION
    } else {
        BASE_CALCULATION_VERSION
    })
    .bind(DbJson(snapshot.terms))
    .bind(DbJson(snapshot.result))
    .execute(conn)
    .await?;
    Ok(())
}

async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewLoan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let result = create_in(&mut tx, profile, &request).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":request.id,"revision":1,"result":result})))
}

pub(super) async fn create_in(
    conn: &mut PgConnection,
    profile: Uuid,
    request: &NewLoan,
) -> Result<DistributedCashResult, ApiError> {
    let name = label(&request.label)?;
    if !request.terms.owner.loan.refinancings.is_empty() {
        return Err(ApiError::Bad(
            "Рефинансирование требует отдельной операции.".into(),
        ));
    }
    confirm_new_payments(None, &request.terms)?;
    let result = calculate(&request.terms)?;
    let borrower = person_id(&request.terms.owner.owner_id)?;
    let shares: BTreeSet<Uuid> = opening_shares(&request.terms)
        .keys()
        .map(|id| person_id(id))
        .collect::<Result<_, _>>()?;
    let (kind, settings): (String, Option<DbJson<Value>>) = sqlx::query_as(
        "SELECT kind,settings FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND NOT archived FOR SHARE",
    )
    .bind(profile)
    .bind(request.bank_object_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    if !matches!(kind.as_str(), "loan" | "mortgage") {
        return Err(ApiError::Bad(
            "Выберите действующий банковский кредит.".into(),
        ));
    }
    payment_preview::check_bank_terms(
        settings.as_ref().map(|json| &json.0),
        &request.terms.owner.loan,
    )?;
    let mut persons = shares.clone();
    persons.insert(borrower);
    for id in persons {
        people::require_active(&mut *conn, profile, id).await?;
    }
    let contract_person: Option<Uuid> = sqlx::query_scalar(
        "SELECT contract_person_id FROM financial_ownership_sets
         WHERE profile_id=$1 AND object_id=$2 AND effective_on<=$3
         ORDER BY effective_on DESC,revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(request.bank_object_id)
    .bind(request.terms.owner.loan.balance_on)
    .fetch_optional(&mut *conn)
    .await?;
    if contract_person != Some(borrower) {
        return Err(ApiError::Bad(
            "Заёмщик не совпадает с договорным лицом кредита на начальную дату.".into(),
        ));
    }
    sqlx::query(
        "INSERT INTO distributed_loans(profile_id,id,bank_object_id,borrower_id,label)
         VALUES ($1,$2,$3,$4,$5)",
    )
    .bind(profile)
    .bind(request.id)
    .bind(request.bank_object_id)
    .bind(borrower)
    .bind(name)
    .execute(&mut *conn)
    .await?;
    for person in shares {
        sqlx::query(
            "INSERT INTO distributed_loan_people(profile_id,loan_id,person_id) VALUES ($1,$2,$3)",
        )
        .bind(profile)
        .bind(request.id)
        .bind(person)
        .execute(&mut *conn)
        .await?;
    }
    insert_revision(
        &mut *conn,
        profile,
        request.id,
        1,
        Snapshot {
            label: name,
            terms: &request.terms,
            result: &result,
        },
    )
    .await?;
    sqlx::query(
        "INSERT INTO distributed_loan_contracts
         (profile_id,loan_id,contract_index,bank_object_id,start_revision,starts_on)
         VALUES ($1,$2,0,$3,1,$4)",
    )
    .bind(profile)
    .bind(request.id)
    .bind(request.bank_object_id)
    .bind(request.terms.owner.loan.balance_on)
    .execute(&mut *conn)
    .await?;
    Ok(result)
}

async fn update(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ChangeLoan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    let mut tx = cabinet.pool.begin().await?;
    let current: Option<i64> = sqlx::query_scalar(
        "SELECT revision FROM distributed_loans WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let current = current.ok_or(ApiError::NotFound)?;
    if current != request.revision {
        return Err(ApiError::Conflict);
    }
    let old: DbJson<DistributedCashTerms> = sqlx::query_scalar(
        "SELECT terms FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(current)
    .fetch_one(&mut *tx)
    .await?;
    if !same_closed_contracts(&old.0, &request.terms) {
        return Err(ApiError::Bad(
            "Закрытые банковские договоры и операции рефинансирования неизменяемы.".into(),
        ));
    }
    confirm_new_payments(Some(&old.0), &request.terms)?;
    let result = calculate(&request.terms)?;
    if !same_opening(&old.0, &request.terms) {
        return Err(ApiError::Bad(
            "Начальные доли, условия и заёмщик сохранённого кредита неизменяемы.".into(),
        ));
    }
    if old.0.private_terms.is_some() && request.terms.private_terms.is_none() {
        return Err(ApiError::Bad(
            "Внутренние соглашения нельзя удалить неявно.".into(),
        ));
    }
    let revision = current.checked_add(1).ok_or(ApiError::Internal)?;
    insert_revision(
        &mut tx,
        profile,
        id,
        revision,
        Snapshot {
            label: name,
            terms: &request.terms,
            result: &result,
        },
    )
    .await?;
    sqlx::query(
        "UPDATE distributed_loans SET revision=$3,label=$4,updated_at=now()
         WHERE profile_id=$1 AND id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(name)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":revision,"result":result})))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(l)-'profile_id' || jsonb_build_object(
            'as_of',r.terms#>>'{owner,loan,as_of}',
            'bank_principal',r.result#>'{owner,loan,bank_principal}',
            'owner_claims_total',r.result#>'{owner,owner_claims_total}',
            'private_claims_total',r.result#>'{private,remaining_claims}',
            'private_overdue',r.result#>'{private,overdue}',
            'private_undated_claims',r.result#>'{private,undated_claims}')
         FROM distributed_loans l JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id AND r.revision=l.revision
         WHERE l.profile_id=$1 AND ($2::uuid IS NULL OR l.id>$2)
         ORDER BY l.id LIMIT 101",
    )
    .bind(profile)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"loans":rows,"next_cursor":next})))
}

async fn snapshot(
    cabinet: &Cabinet,
    profile: Uuid,
    id: Uuid,
    revision: Option<i64>,
) -> Result<Json<Value>, ApiError> {
    let row = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',l.id,'bank_object_id',(SELECT c.bank_object_id
                FROM distributed_loan_contracts c WHERE c.profile_id=l.profile_id
                AND c.loan_id=l.id AND c.start_revision<=r.revision
                ORDER BY c.contract_index DESC LIMIT 1),
            'borrower_id',l.borrower_id,'label',r.label,'revision',r.revision,
            'calculation_version',r.calculation_version,'terms',r.terms,
            'result',r.result,'created_at',r.created_at)
         FROM distributed_loans l JOIN distributed_loan_revisions r
           ON r.profile_id=l.profile_id AND r.loan_id=l.id
          AND r.revision=coalesce($3,l.revision)
         WHERE l.profile_id=$1 AND l.id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    snapshot(&cabinet, profile, id, None).await
}

async fn load_revision(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, revision)): Path<(Uuid, i64)>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    snapshot(&cabinet, profile, id, Some(revision)).await
}

async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(page): Query<RevisionPage>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM distributed_loans WHERE profile_id=$1 AND id=$2")
        .bind(profile)
        .bind(id)
        .fetch_optional(&cabinet.pool)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('revision',revision,'label',label,
            'calculation_version',calculation_version,'created_at',created_at,
            'as_of',terms#>>'{owner,loan,as_of}')
         FROM distributed_loan_revisions
         WHERE profile_id=$1 AND loan_id=$2 AND revision>coalesce($3,0)
         ORDER BY revision LIMIT 101",
    )
    .bind(profile)
    .bind(id)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("revision")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"revisions":rows,"next_cursor":next})))
}
