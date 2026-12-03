//! Owner-scoped session management, adapted from the TOR session contract.
//! The existing opaque cookie and profile UUID remain authoritative.
use argon2::{PasswordHash, PasswordVerifier};
use axum::Router;
use axum::extract::{Json, State};
use axum::http::{HeaderMap, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, SESSION_SECONDS, argon2, cookie, cookie_token, credential_work, digest};

const RENEW_INTERVAL_SECONDS: u32 = 24 * 60 * 60;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/sessions", get(list))
        .route("/api/v1/cabinet/sessions/renew", post(renew))
        .route("/api/v1/cabinet/sessions/revoke", post(revoke))
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = super::profile(&cabinet, &headers).await?;
    let token = digest(cookie_token(&headers).ok_or(ApiError::Unauthenticated)?);
    let rows = sqlx::query_as::<_, (Uuid, Option<DateTime<Utc>>, DateTime<Utc>, bool)>(
        "SELECT session_id, created_at, expires_at, token_hash = $2 AS current
         FROM sessions WHERE profile_id = $1 AND expires_at > clock_timestamp()
         ORDER BY current DESC, created_at DESC NULLS LAST, session_id LIMIT 50",
    )
    .bind(owner)
    .bind(token)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows
        .into_iter()
        .map(|(id, created_at, expires_at, current)| json!({
            "id": id, "created_at": created_at, "expires_at": expires_at, "current": current
        }))
        .collect::<Vec<_>>())))
}

// Explicit same-origin activity only. A second request inside the renewal
// interval does not write again. Expired and removed sessions cannot revive.
async fn renew(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    let raw = cookie_token(&headers).ok_or(ApiError::Unauthenticated)?;
    let token = digest(raw);
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query(
        "UPDATE sessions SET expires_at = clock_timestamp() + ($2 * interval '1 second')
         WHERE token_hash = $1 AND expires_at > clock_timestamp()
         AND expires_at <= clock_timestamp() + ($3 * interval '1 second')",
    )
    .bind(&token)
    .bind(i64::from(SESSION_SECONDS))
    .bind(i64::from(SESSION_SECONDS - RENEW_INTERVAL_SECONDS))
    .execute(&mut *tx)
    .await?;
    let remaining: i64 = sqlx::query_scalar(
        "SELECT floor(extract(epoch FROM (expires_at - clock_timestamp())))::bigint
         FROM sessions WHERE token_hash = $1 AND expires_at > clock_timestamp()",
    )
    .bind(&token)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Unauthenticated)?;
    tx.commit().await?;
    let age = u32::try_from(remaining)
        .ok()
        .filter(|value| *value > 0)
        .ok_or(ApiError::Unauthenticated)?
        .min(SESSION_SECONDS);
    Ok((
        [(header::SET_COOKIE, cookie(&cabinet, raw, age))],
        Json(json!({"expires_in": age})),
    )
        .into_response())
}

#[derive(Deserialize)]
#[serde(tag = "scope", rename_all = "snake_case")]
enum Revoke {
    Session { password: String, session_id: Uuid },
    Others { password: String },
}

async fn revoke(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Revoke>,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    let token = digest(cookie_token(&headers).ok_or(ApiError::Unauthenticated)?);
    let (password, target) = match request {
        Revoke::Session {
            password,
            session_id,
        } => (password, Some(session_id)),
        Revoke::Others { password } => (password, None),
    };
    if password.len() > 256 {
        return Err(ApiError::Unauthenticated);
    }
    let (owner, expected): (Uuid, String) = sqlx::query_as(
        "SELECT p.id, p.password_hash FROM profiles p JOIN sessions s ON s.profile_id = p.id
         WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp()",
    )
    .bind(&token)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::Unauthenticated)?;
    let hash = expected.clone();
    let valid = credential_work(&cabinet, move || {
        PasswordHash::new(&hash).is_ok_and(|hash| {
            argon2()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await?;
    if !valid {
        return Err(ApiError::Unauthenticated);
    }

    // Same lock order as login and recovery: profile first, requester next.
    // Recheck the credential and live session after expensive hashing.
    let mut tx = cabinet.pool.begin().await?;
    let current: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM profiles WHERE id = $1 FOR UPDATE")
            .bind(owner)
            .fetch_optional(&mut *tx)
            .await?;
    if current.as_deref() != Some(expected.as_str()) {
        return Err(ApiError::Unauthenticated);
    }
    let requester: Option<Uuid> = sqlx::query_scalar(
        "SELECT session_id FROM sessions WHERE profile_id = $1 AND token_hash = $2
         AND expires_at > clock_timestamp() FOR UPDATE",
    )
    .bind(owner)
    .bind(&token)
    .fetch_optional(&mut *tx)
    .await?;
    let requester = requester.ok_or(ApiError::Unauthenticated)?;
    let (count, self_revoked) = if let Some(target) = target {
        let deleted: Option<Uuid> = sqlx::query_scalar(
            "DELETE FROM sessions WHERE profile_id = $1 AND session_id = $2
             AND expires_at > clock_timestamp() RETURNING session_id",
        )
        .bind(owner)
        .bind(target)
        .fetch_optional(&mut *tx)
        .await?;
        let deleted = deleted.ok_or(ApiError::NotFound)?;
        (1, deleted == requester)
    } else {
        let count = sqlx::query(
            "DELETE FROM sessions WHERE profile_id = $1 AND token_hash <> $2
             AND expires_at > clock_timestamp()",
        )
        .bind(owner)
        .bind(&token)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        (count, false)
    };
    tx.commit().await?;
    let result = Json(json!({"revoked": count, "current_revoked": self_revoked}));
    if self_revoked {
        Ok((
            [(header::SET_COOKIE, cookie(&cabinet, "", 0))],
            result,
        )
            .into_response())
    } else {
        Ok(result.into_response())
    }
}
