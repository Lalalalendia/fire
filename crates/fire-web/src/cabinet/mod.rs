mod assets;
mod auth;
mod fx;
mod journal_receipts;
mod ledger;
mod objects;
mod plan;
mod planning;
mod portfolio;

use std::sync::Arc;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use fire_core::{Comparison, ComparisonInput, compare};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, types::Json as DbJson};
use tokio::sync::Semaphore;
use url::{Host, Url};
use uuid::Uuid;

#[derive(Clone)]
pub(crate) struct Cabinet {
    pub pool: PgPool,
    origin: String,
    secure: bool,
    auth_slots: Arc<Semaphore>,
    source_slots: Arc<Semaphore>,
    http: reqwest::Client,
}

impl Cabinet {
    pub async fn connect(
        database_url: &str,
        origin: &str,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let url = Url::parse(origin)?;
        let local = match url.host() {
            Some(Host::Ipv4(address)) => address.is_loopback(),
            Some(Host::Ipv6(address)) => address.is_loopback(),
            _ => false,
        };
        let secure = url.scheme() == "https";
        if !(secure || local && url.scheme() == "http")
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(
                "FIRE_PUBLIC_ORIGIN must be the HTTPS origin or a loopback HTTP origin".into(),
            );
        }
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(8)
            .connect(database_url)
            .await?;
        sqlx::migrate!().run(&pool).await?;
        let cabinet = Self {
            pool,
            origin: url.origin().ascii_serialization(),
            secure,
            auth_slots: Arc::new(Semaphore::new(4)),
            source_slots: Arc::new(Semaphore::new(2)),
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
        };
        auth::prepare(&cabinet).await?;
        if std::env::var("FIRE_REFRESH_CBR").as_deref() == Ok("1") {
            tokio::spawn(fx::sync_daily(cabinet.clone()));
        }
        Ok(cabinet)
    }

    fn check_origin(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        if headers.get("origin").and_then(|value| value.to_str().ok()) == Some(self.origin.as_str())
        {
            Ok(())
        } else {
            Err(ApiError::Forbidden)
        }
    }
}

pub(crate) fn routes(cabinet: Cabinet) -> Router {
    Router::new()
        .route("/ready", get(readiness))
        .route(
            "/ledger-movement.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/ledger-movement.js"),
                )
            }),
        )
        .route(
            "/cabinet.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/cabinet.js"),
                )
            }),
        )
        .route(
            "/cabinet-date.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/cabinet-date.js"),
                )
            }),
        )
        .route(
            "/ledger-plans.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/ledger-plans.js"),
                )
            }),
        )
        .route(
            "/journal-operations.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/journal-operations.js"),
                )
            }),
        )
        .route(
            "/session-controls.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/session-controls.js"),
                )
            }),
        )
        .route(
            "/object-daily.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/object-daily.js"),
                )
            }),
        )
        .route(
            "/statement-import.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/statement-import.js"),
                )
            }),
        )
        .route(
            "/statement-review.js",
            get(|| async {
                (
                    [(
                        axum::http::header::CONTENT_TYPE,
                        "text/javascript; charset=utf-8",
                    )],
                    include_str!("../../static/statement-review.js"),
                )
            }),
        )
        .route("/api/v1/cabinet/register", post(auth::register))
        .route("/api/v1/cabinet/login", post(auth::login))
        .route("/api/v1/cabinet/recover", post(auth::recover))
        .route("/api/v1/cabinet/logout", post(auth::logout))
        .merge(auth::session_routes())
        .route(
            "/api/v1/cabinet/accounts",
            get(ledger::accounts).post(ledger::create_account),
        )
        .route(
            "/api/v1/cabinet/operations",
            get(ledger::operations).post(ledger::post_operation),
        )
        .merge(ledger::reversal_routes())
        .route(
            "/api/v1/cabinet/comparisons",
            get(list_comparisons).post(save_comparison),
        )
        .route("/api/v1/cabinet/comparisons/{id}", get(load_comparison))
        .merge(plan::routes())
        .route("/api/v1/cabinet/fx", get(fx::valuation))
        .route("/api/v1/cabinet/fx/manual", post(fx::save))
        .route("/api/v1/cabinet/fx/manual/{id}/reset", post(fx::reset))
        .route("/api/v1/cabinet/fx/cbr", post(fx::fetch_cbr))
        .route("/api/v1/cabinet/fx/exchange", post(fx::exchange))
        .merge(planning::routes())
        .merge(portfolio::routes())
        .route("/api/v1/cabinet/export", get(export))
        .merge(objects::routes())
        .merge(assets::routes())
        .with_state(cabinet)
}

#[derive(Debug)]
pub(super) enum ApiError {
    Bad(String),
    Forbidden,
    Unauthenticated,
    Conflict,
    NotFound,
    Busy,
    ScenarioBusy,
    Source,
    Internal,
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        match error {
            sqlx::Error::Database(error)
                if error.constraint() == Some("portfolio_cash_nonnegative") =>
            {
                ApiError::Bad(
                    "Недостаточно собственных средств на брокерском денежном счёте. Маржинальный долг учитывается отдельно.".into(),
                )
            }
            sqlx::Error::Database(error)
                if error.constraint() == Some("import_reversal_unlinkable") =>
            {
                ApiError::Bad("Отменённую операцию нельзя связать с другими записями.".into())
            }
            sqlx::Error::Database(error) if error.is_unique_violation() => ApiError::Conflict,
            sqlx::Error::Database(error) if error.is_foreign_key_violation() => ApiError::NotFound,
            _ => ApiError::Internal,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Bad(message) => (StatusCode::UNPROCESSABLE_ENTITY, message),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "Источник запроса не совпадает с адресом FIRE.".into(),
            ),
            Self::Unauthenticated => (
                StatusCode::UNAUTHORIZED,
                "Проверьте данные для входа.".into(),
            ),
            Self::Conflict => (StatusCode::CONFLICT, "Такая запись уже существует.".into()),
            Self::NotFound => (StatusCode::NOT_FOUND, "Запись не найдена.".into()),
            Self::Busy => (
                StatusCode::TOO_MANY_REQUESTS,
                "Повторите вход позже.".into(),
            ),
            Self::ScenarioBusy => (
                StatusCode::TOO_MANY_REQUESTS,
                "Расчёт занят. Повторите запрос позже.".into(),
            ),
            Self::Source => (
                StatusCode::BAD_GATEWAY,
                "Банк России не вернул курс на выбранную дату.".into(),
            ),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Операция временно недоступна.".into(),
            ),
        };
        (status, Json(json!({"error": message}))).into_response()
    }
}

pub(super) fn label(value: &str) -> Result<&str, ApiError> {
    let value = value.trim();
    if (1..=120).contains(&value.chars().count()) {
        Ok(value)
    } else {
        Err(ApiError::Bad(
            "Название должно содержать от 1 до 120 символов.".into(),
        ))
    }
}

#[derive(Deserialize)]
struct SaveComparison {
    label: String,
    input: ComparisonInput,
}

async fn save_comparison(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<SaveComparison>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let label = label(&request.label)?;
    let result = compare(&request.input).map_err(|error| ApiError::Bad(error.to_string()))?;
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO saved_comparisons (id, profile_id, label, input, result, calculation_version) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(id).bind(owner).bind(label).bind(DbJson(&request.input)).bind(DbJson(&result)).bind(&result.calculation_version)
        .execute(&cabinet.pool).await?;
    Ok(Json(json!({"id": id, "label": label, "result": result})))
}

async fn list_comparisons(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>("SELECT to_jsonb(row) FROM (SELECT id, label, calculation_version, created_at FROM saved_comparisons WHERE profile_id = $1 ORDER BY created_at DESC LIMIT 200) row")
        .bind(owner).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

async fn load_comparison(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row: Option<(String, DbJson<ComparisonInput>, DbJson<Comparison>)> = sqlx::query_as(
        "SELECT label, input, result FROM saved_comparisons WHERE profile_id = $1 AND id = $2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&cabinet.pool)
    .await?;
    let (label, input, result) = row.ok_or(ApiError::NotFound)?;
    Ok(Json(
        json!({"id": id, "label": label, "input": input.0, "result": result.0}),
    ))
}

async fn export(State(cabinet): State<Cabinet>, headers: HeaderMap) -> Result<Response, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    // One transaction keeps accounts, entries and snapshots on the same point in time.
    // Primary-key order makes unchanged exports comparable across query plans.
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let content = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object(
            'accounts', (SELECT coalesce(jsonb_agg(to_jsonb(a) - 'profile_id' ORDER BY a.id), '[]') FROM ledger_accounts a WHERE profile_id = $1),
            'import_batches', (SELECT coalesce(jsonb_agg(to_jsonb(b) - 'profile_id' ORDER BY b.id), '[]') FROM import_batches b WHERE profile_id = $1),
            'import_batch_operations', (SELECT coalesce(jsonb_agg(to_jsonb(i) - 'profile_id' ORDER BY i.batch_id,i.position), '[]') FROM import_batch_operations i WHERE profile_id = $1),
            'operations', (SELECT coalesce(jsonb_agg(to_jsonb(o) - 'profile_id' - 'request' ORDER BY o.id), '[]') FROM ledger_operations o WHERE profile_id = $1),
            'entries', (SELECT coalesce(jsonb_agg((to_jsonb(e) - 'profile_id') || jsonb_build_object('amount', amount::text) ORDER BY e.operation_id,e.account_id), '[]') FROM ledger_entries e WHERE profile_id = $1),
            'comparisons', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.id), '[]') FROM saved_comparisons s WHERE profile_id = $1),
            'object_strategies', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.id), '[]') FROM saved_object_strategies s WHERE profile_id = $1),
            'plans', (SELECT coalesce(jsonb_agg((to_jsonb(p) - 'profile_id') || jsonb_build_object('amount', amount::text) ORDER BY p.id), '[]') FROM planned_movements p WHERE profile_id = $1),
            'plan_matches', (SELECT coalesce(jsonb_agg((to_jsonb(m) - 'profile_id') || jsonb_build_object('amount', amount::text) ORDER BY m.plan_id,m.operation_id), '[]') FROM plan_matches m WHERE profile_id = $1),
            'exchange_rate_overrides', (SELECT coalesce(jsonb_agg((to_jsonb(r) - 'profile_id') || jsonb_build_object('rate', rate::text) ORDER BY r.id), '[]') FROM exchange_rate_overrides r WHERE profile_id = $1),
            'exchange_operations', (SELECT coalesce(jsonb_agg((to_jsonb(e) - 'profile_id') || jsonb_build_object('paid_amount',paid_amount::text,'received_amount',received_amount::text,'fee',fee::text) ORDER BY e.operation_id), '[]') FROM exchange_operations e WHERE profile_id = $1),
            'income_goals', (SELECT coalesce(jsonb_agg((to_jsonb(g) - 'profile_id') || jsonb_build_object('target',target::text) ORDER BY g.id), '[]') FROM income_goals g WHERE profile_id = $1),
            'portfolios', (SELECT coalesce(jsonb_agg(to_jsonb(p) - 'profile_id' ORDER BY p.id), '[]') FROM private_portfolios p WHERE profile_id = $1),
            'portfolio_cash_accounts', (SELECT coalesce(jsonb_agg(to_jsonb(b) - 'profile_id' ORDER BY b.portfolio_id,b.broker_account,b.currency), '[]') FROM portfolio_cash_accounts b WHERE profile_id = $1),
            'portfolio_trade_postings', (SELECT coalesce(jsonb_agg(to_jsonb(p) - 'profile_id' ORDER BY p.operation_id), '[]') FROM portfolio_trade_postings p WHERE profile_id = $1),
            'portfolio_ledger_links', (SELECT coalesce(jsonb_agg(to_jsonb(l) - 'profile_id' ORDER BY l.portfolio_id,l.trade_index), '[]') FROM portfolio_ledger_links l WHERE profile_id = $1),
            'margin_links', (SELECT coalesce(jsonb_agg(to_jsonb(m) - 'profile_id' ORDER BY m.margin_id), '[]') FROM financial_margin_links m WHERE profile_id=$1),
            'portfolio_objects', (SELECT coalesce(jsonb_agg(to_jsonb(l) - 'profile_id' ORDER BY l.object_id), '[]') FROM financial_portfolio_objects l WHERE profile_id = $1),
            'read_reminders', (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'profile_id' ORDER BY r.plan_id,r.kind), '[]') FROM read_plan_reminders r WHERE profile_id = $1),
            'people', (SELECT coalesce(jsonb_agg(to_jsonb(p) - 'profile_id' ORDER BY p.id), '[]') FROM financial_people p WHERE profile_id = $1),
            'distributed_loan_bank_checks', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.revision,d.id), '[]') FROM distributed_loan_bank_checks d WHERE profile_id = $1),
            'distributed_statement_payments', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.contract_index,d.external_id), '[]') FROM distributed_statement_payments d WHERE profile_id = $1),
            'distributed_statement_matches', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.revision,d.contract_index,d.external_id), '[]') FROM distributed_statement_matches d WHERE profile_id = $1),
            'distributed_loan_access', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'loan_id',a.loan_id,'person_id',a.person_id,'recipient_login',p.login,'share_label',a.share_label,'created_at',a.created_at,'expires_at',a.expires_at,'accepted_at',a.accepted_at,'revoked_at',a.revoked_at) ORDER BY a.id), '[]') FROM distributed_loan_access a JOIN profiles p ON p.id=a.recipient_profile_id WHERE a.profile_id=$1),
            'distributed_contribution_plans', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.plan_revision), '[]') FROM distributed_contribution_plans d WHERE profile_id = $1),
            'distributed_cash_matches', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.revision,d.id), '[]') FROM distributed_cash_matches d WHERE profile_id=$1),
            'distributed_loan_contracts', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.contract_index), '[]') FROM distributed_loan_contracts d WHERE profile_id = $1),
            'financial_funding_calculations', (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'profile_id' ORDER BY c.situation_id,c.group_id,c.id,c.revision), '[]') FROM financial_funding_calculations c WHERE profile_id=$1),
            'financial_funding_group_versions', (SELECT coalesce(jsonb_agg(to_jsonb(g) - 'profile_id' ORDER BY g.situation_id,g.id,g.revision), '[]') FROM financial_funding_group_versions g WHERE profile_id=$1),
            'financial_funding_group_exposures', (SELECT coalesce(jsonb_agg(to_jsonb(e) - 'profile_id' ORDER BY e.situation_id,e.group_id,e.group_revision,e.member_kind,e.member_id), '[]') FROM financial_funding_group_exposures e WHERE profile_id=$1),
            'financial_funding_group_members', (SELECT coalesce(jsonb_agg(to_jsonb(m) - 'profile_id' - 'member_kind' ORDER BY m.situation_id,m.group_id,m.group_revision,m.object_id), '[]') FROM financial_funding_group_members m WHERE profile_id=$1),
            'financial_situation_scenarios', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.situation_id,s.id,s.revision), '[]') FROM financial_situation_scenarios s WHERE profile_id=$1),
            'financial_situations', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.id), '[]') FROM financial_situations s WHERE profile_id=$1),
            'financial_situation_revisions', (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'profile_id' ORDER BY r.situation_id,r.revision), '[]') FROM financial_situation_revisions r WHERE profile_id=$1),
            'financial_situation_links', (SELECT coalesce(jsonb_agg(to_jsonb(l) - 'profile_id' ORDER BY l.situation_id,l.revision,l.id), '[]') FROM financial_situation_links l WHERE profile_id=$1),
            'financial_situation_members', (SELECT coalesce(jsonb_agg(to_jsonb(m) - 'profile_id' - 'object_id' - 'person_id' - 'distributed_loan_id' ORDER BY m.situation_id,m.revision,m.kind,m.member_id), '[]') FROM financial_situation_members m WHERE profile_id=$1),
            'distributed_loans', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.id), '[]') FROM distributed_loans d WHERE profile_id = $1),
            'distributed_loan_people', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.person_id), '[]') FROM distributed_loan_people d WHERE profile_id = $1),
            'distributed_loan_revisions', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.loan_id,d.revision), '[]') FROM distributed_loan_revisions d WHERE profile_id = $1),
            'objects', (SELECT coalesce(jsonb_agg(to_jsonb(o) - 'profile_id' ORDER BY o.id), '[]') FROM financial_objects o WHERE profile_id = $1),
            'cash_objects', (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'profile_id' ORDER BY c.object_id), '[]') FROM financial_cash_objects c WHERE profile_id = $1),
            'savings_interest_links', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.operation_id), '[]') FROM savings_interest_links s WHERE profile_id=$1),
            'ownership_sets', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.object_id,s.revision), '[]') FROM financial_ownership_sets s WHERE profile_id = $1),
            'object_shares', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.object_id,s.ownership_revision,s.person_id), '[]') FROM financial_object_shares s WHERE profile_id = $1),
            'object_actuals', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.operation_id), '[]') FROM financial_object_actuals s WHERE profile_id = $1),
            'movement_corrections', (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'profile_id' ORDER BY c.operation_id,c.revision), '[]') FROM financial_movement_corrections c WHERE profile_id = $1),
            'object_plans', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.plan_id), '[]') FROM financial_object_plans s WHERE profile_id = $1),
            'schedule_bindings', (SELECT coalesce(jsonb_agg(to_jsonb(s) - 'profile_id' ORDER BY s.object_id), '[]') FROM financial_schedule_bindings s WHERE profile_id = $1),
            'object_valuations', (SELECT coalesce(jsonb_agg((to_jsonb(v) - 'profile_id') || jsonb_build_object('amount',amount::text) ORDER BY v.object_id,v.valued_on), '[]') FROM financial_object_valuations v WHERE profile_id = $1),
            'property_bills', (SELECT coalesce(jsonb_agg((to_jsonb(b) - 'profile_id' - 'request') || jsonb_build_object('amount',amount::text,'computed_amount',computed_amount::text) ORDER BY b.id), '[]') FROM financial_property_bills b WHERE profile_id = $1)
        ) || jsonb_build_object(
            'object_archive_days', (SELECT coalesce(jsonb_agg(to_jsonb(d) - 'profile_id' ORDER BY d.object_id,d.effective_on), '[]') FROM financial_object_archive_days d WHERE profile_id = $1),
            'manual_journal_reversals', (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'profile_id' ORDER BY r.operation_id), '[]') FROM manual_journal_reversals r WHERE profile_id=$1),
            'bond_definitions', (SELECT coalesce(jsonb_agg(to_jsonb(b) - 'profile_id' ORDER BY b.id,b.revision), '[]') FROM private_bond_definitions b WHERE profile_id=$1)
        )",
    ).bind(owner).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok((
        [(
            axum::http::header::CONTENT_DISPOSITION,
            "attachment; filename=fire-export.json",
        )],
        Json(content),
    )
        .into_response())
}

async fn readiness(State(cabinet): State<Cabinet>) -> StatusCode {
    match tokio::time::timeout(
        std::time::Duration::from_secs(2),
        sqlx::query("SELECT 1").execute(&cabinet.pool),
    )
    .await
    {
        Ok(Ok(_)) => StatusCode::OK,
        _ => StatusCode::SERVICE_UNAVAILABLE,
    }
}
