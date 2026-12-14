mod sessions;

use std::sync::OnceLock;

use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::extract::{Json, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{ApiError, Cabinet};

pub(super) fn session_routes() -> axum::Router<Cabinet> {
    sessions::routes()
}

const COOKIE: &str = "fire_session";
const SESSION_SECONDS: u32 = 30 * 24 * 60 * 60;
static DUMMY_HASH: OnceLock<String> = OnceLock::new();

#[derive(Deserialize)]
pub(super) struct Credentials {
    login: String,
    password: String,
}

#[derive(Deserialize)]
pub(super) struct Recovery {
    login: String,
    recovery_code: String,
    password: String,
}

pub(super) fn login_name(input: &str) -> Result<String, ApiError> {
    let input = input.trim();
    if (3..=40).contains(&input.len())
        && input
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        Ok(input.to_ascii_lowercase())
    } else {
        Err(ApiError::Bad(
            "Логин должен содержать 3–40 латинских букв, цифр, дефисов или подчёркиваний.".into(),
        ))
    }
}

fn password_is_valid(password: &str) -> Result<(), ApiError> {
    if password.chars().count() >= 12 && password.len() <= 256 {
        Ok(())
    } else {
        Err(ApiError::Bad(
            "Нужен пароль из 12 и более символов, длиной до 256 байт.".into(),
        ))
    }
}

pub(super) fn token() -> String {
    let mut bytes = [0; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(super) fn digest(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

fn cookie_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|part| {
            let (name, value) = part.trim().split_once('=')?;
            (name == COOKIE && value.len() == 43).then_some(value)
        })
}

fn cookie(cabinet: &Cabinet, token: &str, max_age: u32) -> HeaderValue {
    let secure = if cabinet.secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}"
    ))
    .expect("generated session cookie is always valid")
}

async fn session(tx: &mut Transaction<'_, Postgres>, owner: Uuid) -> Result<String, ApiError> {
    let token = token();
    sqlx::query("DELETE FROM sessions WHERE profile_id = $1 AND expires_at <= now()")
        .bind(owner)
        .execute(&mut **tx)
        .await?;
    sqlx::query("INSERT INTO sessions (token_hash, profile_id, expires_at) VALUES ($1,$2,now() + ($3 * interval '1 second'))")
        .bind(digest(&token)).bind(owner).bind(i64::from(SESSION_SECONDS)).execute(&mut **tx).await?;
    Ok(token)
}

pub(super) async fn profile(cabinet: &Cabinet, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let token = cookie_token(headers).ok_or(ApiError::Unauthenticated)?;
    sqlx::query_scalar(
        "SELECT profile_id FROM sessions WHERE token_hash = $1 AND expires_at > now()",
    )
    .bind(digest(token))
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::Unauthenticated)
}

fn argon2() -> Argon2<'static> {
    Argon2::default()
}

async fn credential_work<T: Send + 'static>(
    cabinet: &Cabinet,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    let slot = cabinet
        .auth_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::Busy)?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|_| ApiError::Internal)
}

async fn make_hash(cabinet: &Cabinet, password: String) -> Result<String, ApiError> {
    credential_work(cabinet, move || {
        let salt = SaltString::generate(&mut OsRng);
        argon2()
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
            .map_err(|_| ApiError::Internal)
    })
    .await?
}

pub(super) async fn prepare(cabinet: &Cabinet) -> Result<(), Box<dyn std::error::Error>> {
    let hash = make_hash(cabinet, token())
        .await
        .map_err(|_| "could not initialize credential hashing")?;
    let _ = DUMMY_HASH.set(hash);
    Ok(())
}

pub(super) async fn register(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Credentials>,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    let login = login_name(&request.login)?;
    password_is_valid(&request.password)?;
    let hash = make_hash(&cabinet, request.password).await?;
    let recovery = token();
    let owner = Uuid::new_v4();
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query(
        "INSERT INTO profiles (id, login, password_hash, recovery_hash) VALUES ($1,$2,$3,$4)",
    )
    .bind(owner)
    .bind(&login)
    .bind(hash)
    .bind(digest(&recovery))
    .execute(&mut *tx)
    .await?;
    let token = session(&mut tx, owner).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        [(
            header::SET_COOKIE,
            cookie(&cabinet, &token, SESSION_SECONDS),
        )],
        Json(json!({"login": login, "recovery_code": recovery})),
    )
        .into_response())
}

pub(super) async fn login(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Credentials>,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    let login = login_name(&request.login).map_err(|_| ApiError::Unauthenticated)?;
    if request.password.len() > 256 {
        return Err(ApiError::Unauthenticated);
    }
    let row: Option<(Uuid, String)> =
        sqlx::query_as("SELECT id, password_hash FROM profiles WHERE login = $1")
            .bind(&login)
            .fetch_optional(&cabinet.pool)
            .await?;
    let hash = row
        .as_ref()
        .map(|(_, hash)| hash.as_str())
        .or_else(|| DUMMY_HASH.get().map(String::as_str))
        .ok_or(ApiError::Internal)?
        .to_owned();
    let old_hash = hash.clone();
    let valid = credential_work(&cabinet, move || {
        PasswordHash::new(&hash).is_ok_and(|hash| {
            argon2()
                .verify_password(request.password.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await?;
    let (owner, _) = row.filter(|_| valid).ok_or(ApiError::Unauthenticated)?;
    let mut tx = cabinet.pool.begin().await?;
    let current: String =
        sqlx::query_scalar("SELECT password_hash FROM profiles WHERE id = $1 FOR UPDATE")
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
    if current != old_hash {
        return Err(ApiError::Unauthenticated);
    }
    let token = session(&mut tx, owner).await?;
    tx.commit().await?;
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&cabinet, &token, SESSION_SECONDS),
        )],
        Json(json!({"login": login})),
    )
        .into_response())
}

pub(super) async fn recover(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<Recovery>,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    let login = login_name(&request.login).map_err(|_| ApiError::Unauthenticated)?;
    password_is_valid(&request.password)?;
    if request.recovery_code.len() != 43 {
        return Err(ApiError::Unauthenticated);
    }
    let old_recovery = digest(&request.recovery_code);
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM profiles WHERE login = $1 AND recovery_hash = $2)",
    )
    .bind(&login)
    .bind(&old_recovery)
    .fetch_one(&cabinet.pool)
    .await?;
    if !known {
        return Err(ApiError::Unauthenticated);
    }
    let hash = make_hash(&cabinet, request.password).await?;
    let recovery = token();
    let mut tx = cabinet.pool.begin().await?;
    let owner: Uuid = sqlx::query_scalar("UPDATE profiles SET password_hash = $1, recovery_hash = $2 WHERE login = $3 AND recovery_hash = $4 RETURNING id")
        .bind(hash).bind(digest(&recovery)).bind(&login).bind(old_recovery)
        .fetch_optional(&mut *tx).await?.ok_or(ApiError::Unauthenticated)?;
    sqlx::query("DELETE FROM sessions WHERE profile_id = $1")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    let token = session(&mut tx, owner).await?;
    tx.commit().await?;
    Ok((
        [(
            header::SET_COOKIE,
            cookie(&cabinet, &token, SESSION_SECONDS),
        )],
        Json(json!({"login": login, "recovery_code": recovery})),
    )
        .into_response())
}

pub(super) async fn logout(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    cabinet.check_origin(&headers)?;
    if let Some(token) = cookie_token(&headers) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
            .bind(digest(token))
            .execute(&cabinet.pool)
            .await?;
    }
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie(&cabinet, "", 0))],
    )
        .into_response())
}
