use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

#[derive(Deserialize)]
pub(super) struct NewAccess {
    participant_id: Uuid,
    recipient_login: String,
    share_label: String,
}

#[derive(Deserialize)]
pub(super) struct Page {
    after: Option<Uuid>,
}

#[derive(Deserialize)]
pub(super) struct Invitation {
    code: String,
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<NewAccess>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let login = auth::login_name(&request.recipient_login)?;
    let share_label = label(&request.share_label)?;
    let code = auth::token();
    let access_id = Uuid::new_v4();
    let mut tx = cabinet.pool.begin().await?;

    // Check ownership and participant eligibility before looking up an account.
    let allowed: Option<Uuid> = sqlx::query_scalar(
        "SELECT l.id FROM distributed_loans l
         JOIN distributed_loan_people lp ON lp.profile_id=l.profile_id AND lp.loan_id=l.id
         JOIN financial_people p ON p.profile_id=lp.profile_id AND p.id=lp.person_id
         WHERE l.profile_id=$1 AND l.id=$2 AND lp.person_id=$3
           AND l.borrower_id<>lp.person_id AND NOT p.archived
         FOR UPDATE OF l",
    )
    .bind(owner)
    .bind(id)
    .bind(request.participant_id)
    .fetch_optional(&mut *tx)
    .await?;
    allowed.ok_or(ApiError::NotFound)?;

    let recipient: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM profiles WHERE login=$1 AND id<>$2")
            .bind(login)
            .bind(owner)
            .fetch_optional(&mut *tx)
            .await?;
    let recipient = recipient.ok_or(ApiError::NotFound)?;

    // Expired unaccepted codes can be replaced; accepted grants require revocation.
    sqlx::query(
        "UPDATE distributed_loan_access SET revoked_at=clock_timestamp(),invite_hash=NULL
         WHERE profile_id=$1 AND loan_id=$2 AND revoked_at IS NULL
           AND accepted_at IS NULL AND expires_at<=clock_timestamp()
           AND (person_id=$3 OR recipient_profile_id=$4)",
    )
    .bind(owner)
    .bind(id)
    .bind(request.participant_id)
    .bind(recipient)
    .execute(&mut *tx)
    .await?;

    let expires: chrono::DateTime<chrono::Utc> = sqlx::query_scalar(
        "INSERT INTO distributed_loan_access
         (id,profile_id,loan_id,person_id,recipient_profile_id,share_label,invite_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING expires_at",
    )
    .bind(access_id)
    .bind(owner)
    .bind(id)
    .bind(request.participant_id)
    .bind(recipient)
    .bind(share_label)
    .bind(auth::digest(&code))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id":access_id,"code":code,"expires_at":expires}),
    ))
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM distributed_loans WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(id)
        .fetch_optional(&cabinet.pool)
        .await?
        .ok_or(ApiError::NotFound)?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',a.id,'participant_id',a.person_id,
          'recipient_login',p.login,'share_label',a.share_label,'created_at',a.created_at,
          'expires_at',a.expires_at,'accepted_at',a.accepted_at,'revoked_at',a.revoked_at,
          'status',CASE WHEN a.revoked_at IS NOT NULL THEN 'revoked'
            WHEN a.accepted_at IS NOT NULL THEN 'accepted'
            WHEN a.expires_at<=clock_timestamp() THEN 'expired' ELSE 'pending' END)
         FROM distributed_loan_access a JOIN profiles p ON p.id=a.recipient_profile_id
         WHERE a.profile_id=$1 AND a.loan_id=$2 AND ($3::uuid IS NULL OR a.id>$3)
         ORDER BY a.id LIMIT 101",
    )
    .bind(owner)
    .bind(id)
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let more = rows.len() > 100;
    if more {
        rows.pop();
    }
    let next = more
        .then(|| rows.last().and_then(|row| row.get("id")))
        .flatten();
    Ok(Json(json!({"rows":rows,"next_cursor":next})))
}

pub(super) async fn accept(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Invitation>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let recipient = auth::profile(&cabinet, &headers).await?;
    if request.code.len() != 43
        || !request
            .code
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(ApiError::NotFound);
    }
    let id: Uuid = sqlx::query_scalar(
        "UPDATE distributed_loan_access SET accepted_at=clock_timestamp(),invite_hash=NULL
         WHERE recipient_profile_id=$1 AND invite_hash=$2 AND accepted_at IS NULL
           AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING id",
    )
    .bind(recipient)
    .bind(auth::digest(&request.code))
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(json!({"id":id})))
}

pub(super) async fn revoke(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, access_id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let id: Uuid = sqlx::query_scalar(
        "UPDATE distributed_loan_access SET revoked_at=coalesce(revoked_at,clock_timestamp()),
           invite_hash=NULL WHERE profile_id=$1 AND loan_id=$2 AND id=$3 RETURNING id",
    )
    .bind(owner)
    .bind(id)
    .bind(access_id)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(json!({"id":id,"revoked":true})))
}
