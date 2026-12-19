mod projection;
mod reconciliation;
mod strategy;

pub(in crate::cabinet) use projection::{
    calendar_interest, historical_interest_notes, validate_interest_plan,
};
pub(super) use strategy::strategy_sources;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::{Days, NaiveDate, Utc};
use fire_core::{
    Currency, Flow, InterestDayCount, Money, SavingsInput, SavingsMovement, SavingsPayment,
    SavingsRateChange, calculate_savings_from_ledger,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, ledger};
use super::cash;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(reconciliation::routes())
        .route(
            "/object-savings-interest.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-savings-interest.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/daily-savings",
            get(describe).post(configure),
        )
        .route(
            "/object-savings.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-savings.js"),
                )
            }),
        )
}

// Terms contain no principal, ledger balance or invented payment history.
#[derive(Clone, Deserialize, Serialize)]
struct Terms {
    balance_on: NaiveDate,
    annual_percent: Decimal,
    #[serde(default)]
    rate_changes: Vec<SavingsRateChange>,
    #[serde(default)]
    payment: SavingsPayment,
    #[serde(default)]
    day_count: InterestDayCount,
    minimum_balance: Option<Decimal>,
    maximum_eligible: Option<Decimal>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    include_interest_in_calendar: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    payout_account_id: Option<Uuid>,
}

#[derive(Deserialize)]
struct Configure {
    revision: i64,
    account_id: Option<Uuid>,
    new_account: Option<NewAccount>,
    terms: Terms,
}

#[derive(Deserialize)]
struct NewAccount {
    currency: Currency,
    person_id: Option<Uuid>,
}

#[derive(Deserialize)]
struct Range {
    through: Option<NaiveDate>,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    label: String,
    currency: String,
    person_id: Uuid,
    eligible: bool,
}

fn currency(account: &Account) -> Result<Currency, ApiError> {
    serde_json::from_value(json!(account.currency)).map_err(|_| ApiError::Internal)
}

async fn account(conn: &mut PgConnection, owner: Uuid, id: Uuid) -> Result<Account, ApiError> {
    sqlx::query_as(
        "SELECT a.id,a.label,a.currency,coalesce(a.person_id,a.profile_id) AS person_id,
            (NOT p.archived AND NOT EXISTS(SELECT 1 FROM portfolio_cash_accounts b
               WHERE b.profile_id=a.profile_id AND b.cash_account_id=a.id)) AS eligible
         FROM ledger_accounts a JOIN financial_people p ON p.profile_id=a.profile_id
           AND p.id=coalesce(a.person_id,a.profile_id)
         WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND a.system_key IS NULL",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or(ApiError::NotFound)
}

fn settings_terms(settings: Value) -> Result<Terms, ApiError> {
    serde_json::from_value(settings["terms"].clone()).map_err(|_| ApiError::Internal)
}

async fn read_input(
    conn: &mut PgConnection,
    owner: Uuid,
    account: &Account,
    terms: &Terms,
    today: NaiveDate,
    through: NaiveDate,
) -> Result<SavingsInput, ApiError> {
    if terms.balance_on > today
        || !(0..=18_300).contains(&(through - terms.balance_on).num_days())
        || terms
            .rate_changes
            .iter()
            .any(|row| row.effective_on > today)
    {
        return Err(ApiError::Bad(
            "Укажите начало учёта и изменения ставок на дату факта; горизонт до 50 лет.".into(),
        ));
    }
    let currency = currency(account)?;
    let money = |amount| Money::new(amount, currency);
    let opening: Decimal = sqlx::query_scalar(
        "SELECT coalesce(sum(e.amount),0) FROM ledger_entries e
         JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
         WHERE e.profile_id=$1 AND e.account_id=$2 AND op.happened_on<=$3",
    )
    .bind(owner)
    .bind(account.id)
    .bind(terms.balance_on)
    .fetch_one(&mut *conn)
    .await?;
    // The contractual base is a daily closing balance, not intraday ordering.
    let rows: Vec<(NaiveDate, Decimal)> = sqlx::query_as(
        "SELECT op.happened_on,sum(e.amount) FROM ledger_entries e
         JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
         WHERE e.profile_id=$1 AND e.account_id=$2 AND op.happened_on>$3 AND op.happened_on<=$4
         GROUP BY op.happened_on ORDER BY op.happened_on LIMIT 4097",
    )
    .bind(owner)
    .bind(account.id)
    .bind(terms.balance_on)
    .bind(today)
    .fetch_all(&mut *conn)
    .await?;
    Ok(SavingsInput {
        balance_on: terms.balance_on,
        through,
        opening: money(opening),
        annual_percent: terms.annual_percent,
        rate_changes: terms.rate_changes.clone(),
        movements: rows
            .into_iter()
            .map(|(date, amount)| SavingsMovement {
                date,
                direction: if amount.is_sign_negative() {
                    Flow::Out
                } else {
                    Flow::In
                },
                amount: money(amount.abs()),
            })
            .collect(),
        payment: terms.payment,
        day_count: terms.day_count,
        minimum_balance: terms.minimum_balance.map(money),
        maximum_eligible: terms.maximum_eligible.map(money),
    })
}

async fn configure(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<Configure>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let today = Utc::now().date_naive();
    let mut tx = cabinet.pool.begin().await?;
    let (name, revision, archived, previous): (String, i64, bool, Option<Value>) = sqlx::query_as(
        "SELECT label,revision,archived,settings FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND kind='savings' FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if archived || request.revision != revision {
        return Err(ApiError::Conflict);
    }
    if previous
        .as_ref()
        .is_some_and(|settings| settings["type"] != "daily_savings")
    {
        return Err(ApiError::Bad(
            "Существующий вклад нельзя превратить в денежный счёт без сверки.".into(),
        ));
    }
    let current: Option<Uuid> = sqlx::query_scalar(
        "SELECT account_id FROM financial_cash_objects WHERE profile_id=$1 AND object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    if current.is_some_and(|id| Some(id) != request.account_id || request.new_account.is_some()) {
        return Err(ApiError::Bad("Подключённый счёт менять нельзя.".into()));
    }
    if current.is_none() {
        let has_history: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_object_valuations WHERE profile_id=$1 AND object_id=$2)
                 OR EXISTS(SELECT 1 FROM financial_object_plans WHERE profile_id=$1 AND object_id=$2)
                 OR EXISTS(SELECT 1 FROM financial_object_actuals WHERE profile_id=$1 AND object_id=$2)
                 OR EXISTS(SELECT 1 FROM financial_schedule_bindings WHERE profile_id=$1 AND object_id=$2)",
        ).bind(owner).bind(object).fetch_one(&mut *tx).await?;
        if has_history {
            return Err(ApiError::Bad("У объекта уже есть оценки или платежи. Создайте отдельную карточку для денежного счёта.".into()));
        }
    }
    let account_id = match (request.account_id, request.new_account) {
        (Some(id), None) => id,
        (None, Some(new)) => {
            let created = ledger::insert_account(
                &mut tx,
                owner,
                ledger::NewAccount {
                    label: name,
                    currency: new.currency,
                    person_id: new.person_id,
                    kind: ledger::Kind::Cash,
                },
            )
            .await?;
            serde_json::from_value(created["id"].clone()).map_err(|_| ApiError::Internal)?
        }
        _ => return Err(ApiError::Bad("Подключите или создайте один счёт.".into())),
    };
    sqlx::query("SELECT id FROM ledger_accounts WHERE profile_id=$1 AND id=$2 FOR UPDATE")
        .bind(owner)
        .bind(account_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
    let account = account(&mut tx, owner, account_id).await?;
    reconciliation::guard_terms(&mut tx, owner, object, &request.terms).await?;
    if !account.eligible {
        return Err(ApiError::Bad(
            "Выберите действующий неброкерский денежный счёт.".into(),
        ));
    }
    projection::payment_account(&mut tx, owner, &account, &request.terms).await?;
    let source = read_input(&mut tx, owner, &account, &request.terms, today, today).await?;
    calculate_savings_from_ledger(&source, today)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let settings = json!({"type":"daily_savings","terms":request.terms});
    let next = if current.is_some() {
        sqlx::query_scalar(
            "UPDATE financial_objects SET settings=$3,revision=revision+1,updated_at=now()
             WHERE profile_id=$1 AND id=$2 RETURNING revision",
        )
        .bind(owner)
        .bind(object)
        .bind(settings)
        .fetch_one(&mut *tx)
        .await?
    } else {
        sqlx::query("UPDATE financial_objects SET settings=$3 WHERE profile_id=$1 AND id=$2")
            .bind(owner)
            .bind(object)
            .bind(settings)
            .execute(&mut *tx)
            .await?;
        cash::bind_account(&mut tx, owner, object, account.id, account.person_id).await?
    };
    tx.commit().await?;
    Ok(Json(json!({"revision":next,"account_id":account.id})))
}

async fn describe(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Query(range): Query<Range>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let today = Utc::now().date_naive();
    let through = range.through.unwrap_or(
        today
            .checked_add_days(Days::new(90))
            .ok_or(ApiError::Internal)?,
    );
    if !(0..=3660).contains(&(through - today).num_days()) {
        return Err(ApiError::Bad(
            "Горизонт от даты факта до десяти лет.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let (settings, archived, linked): (Option<Value>, bool, Option<Uuid>) = sqlx::query_as(
        "SELECT o.settings,o.archived,c.account_id FROM financial_objects o
         LEFT JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='savings'",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if settings
        .as_ref()
        .is_some_and(|value| value["type"] != "daily_savings")
    {
        return Err(ApiError::Bad("У объекта сохранена другая модель.".into()));
    }
    let Some(id) = linked else {
        let available: Vec<Value> = sqlx::query_scalar(
            "SELECT jsonb_build_object('id',a.id,'label',a.label,'currency',a.currency,
                'person_id',coalesce(a.person_id,a.profile_id))
             FROM ledger_accounts a JOIN financial_people p ON p.profile_id=a.profile_id
               AND p.id=coalesce(a.person_id,a.profile_id)
             WHERE a.profile_id=$1 AND a.kind='cash' AND a.system_key IS NULL AND NOT p.archived
               AND NOT EXISTS(SELECT 1 FROM financial_cash_objects c
                 WHERE c.profile_id=a.profile_id AND c.account_id=a.id)
               AND NOT EXISTS(SELECT 1 FROM portfolio_cash_accounts b
                 WHERE b.profile_id=a.profile_id AND b.cash_account_id=a.id)
             ORDER BY a.label,a.id",
        )
        .bind(owner)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(Json(
            json!({"available":if archived { vec![] } else { available },"account":null,"as_of":today}),
        ));
    };
    let terms = settings_terms(settings.ok_or(ApiError::Internal)?)?;
    let account = account(&mut tx, owner, id).await?;
    let balance: Decimal = sqlx::query_scalar(
        "SELECT coalesce(sum(e.amount),0) FROM ledger_entries e
         JOIN ledger_operations op ON op.profile_id=e.profile_id AND op.id=e.operation_id
         WHERE e.profile_id=$1 AND e.account_id=$2 AND op.happened_on<=$3",
    )
    .bind(owner)
    .bind(id)
    .bind(today)
    .fetch_one(&mut *tx)
    .await?;
    let mut result = json!({"account":{"id":id,"label":account.label,"currency":account.currency,
        "person_id":account.person_id,"eligible":account.eligible},"balance":Money::new(balance,currency(&account)?),
        "as_of":today,"terms":terms,"through":through});
    let source = read_input(&mut tx, owner, &account, &terms, today, through).await;
    let payments = reconciliation::payments(&mut tx, owner, object).await?;
    result["payout_accounts"] = json!(projection::payout_accounts(&mut tx, owner, &account).await?);
    result["payments"] = json!(payments);
    let mut input = match source {
        Ok(input) => input,
        Err(ApiError::Bad(message)) => {
            result["calculation_error"] = json!(message);
            return Ok(Json(result));
        }
        Err(error) => return Err(error),
    };
    let projected = projection::for_card(&mut tx, owner, &account, &terms, &input, today).await;
    tx.commit().await?;
    input.through = today;
    let actual = calculate_savings_from_ledger(&input, today);
    match actual {
        Ok(actual) => {
            if actual.balance.amount != balance {
                return Err(ApiError::Internal);
            }
            result["reconciliation"] = json!(reconciliation::summarize(&actual.credits, &payments));
            result["past_expected"] = json!(actual.credits);
            result["pending_interest"] = json!(actual.pending_interest);
            match projected {
                Ok(projected) => result["forecast"] = json!(projected),
                Err(ApiError::Bad(message)) => result["forecast_error"] = json!(message),
                Err(error) => return Err(error),
            }
        }
        Err(error) => result["calculation_error"] = json!(error.to_string()),
    }
    Ok(Json(result))
}
