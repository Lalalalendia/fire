mod account_risks;
mod activity;
mod forecast_plans;
mod ledger_view;
mod months;

pub(super) use forecast_plans::{ForecastPlan, forecast_plans};

use std::collections::BTreeMap;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::{Months, NaiveDate, Utc};
use fire_core::{CashEvent, Currency, Flow, Money, forecast};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/plans", get(list).post(create))
        .route("/api/v1/cabinet/plans/view", get(ledger_view::list))
        .route("/api/v1/cabinet/plans/{id}/match", post(match_plan))
        .route(
            "/api/v1/cabinet/plans/{id}/savings-interest",
            post(link_interest),
        )
        .route("/api/v1/cabinet/calendar", get(calendar))
        .route("/api/v1/cabinet/reminders", get(reminders))
        .route("/api/v1/cabinet/reminders/{id}/{kind}", post(read_reminder))
        .merge(activity::routes())
}

#[derive(Deserialize)]
pub(super) struct NewPlan {
    account_id: Uuid,
    due_on: NaiveDate,
    label: String,
    amount: Decimal,
    #[serde(default = "one")]
    occurrences: u32,
    savings_interest_for: Option<Uuid>,
}

fn one() -> u32 {
    1
}

#[derive(Deserialize)]
pub(super) struct MatchPlan {
    operation_id: Uuid,
    amount: Decimal,
}

fn amount(value: Decimal) -> Result<Decimal, ApiError> {
    let value = value.normalize();
    if value.is_zero() || value.scale() > 2 || value.abs() > Decimal::from(1_000_000_000_000u64) {
        return Err(ApiError::Bad(
            "Укажите ненулевую сумму с точностью до двух знаков.".into(),
        ));
    }
    Ok(value)
}

pub(super) async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewPlan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let label = label(&request.label)?;
    let amount = amount(request.amount)?;
    if !(1..=120).contains(&request.occurrences) {
        return Err(ApiError::Bad(
            "Число ежемесячных событий должно быть от 1 до 120.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let account = sqlx::query_scalar::<_, String>(
        "SELECT kind FROM ledger_accounts WHERE profile_id = $1 AND id = $2",
    )
    .bind(owner)
    .bind(request.account_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if account != "cash" {
        return Err(ApiError::Bad("Укажите денежный счёт.".into()));
    }
    if let Some(source) = request.savings_interest_for {
        validate_interest_date(amount, request.due_on, request.occurrences)?;
        super::assets::validate_interest_plan(&mut tx, owner, source, request.account_id).await?;
    }
    let mut ids = Vec::new();
    for month in 0..request.occurrences {
        let due_on = request
            .due_on
            .checked_add_months(Months::new(month))
            .ok_or_else(|| ApiError::Bad("Проверьте даты повторений.".into()))?;
        let id = Uuid::new_v4();
        sqlx::query("INSERT INTO planned_movements (profile_id, id, account_id, due_on, label, amount, savings_interest_for) VALUES ($1,$2,$3,$4,$5,$6,$7)")
            .bind(owner).bind(id).bind(request.account_id).bind(due_on).bind(label).bind(amount).bind(request.savings_interest_for)
            .execute(&mut *tx).await?;
        ids.push(id);
    }
    tx.commit().await?;
    Ok(Json(json!({"ids": ids})))
}

fn validate_interest_date(
    amount: Decimal,
    due_on: NaiveDate,
    occurrences: u32,
) -> Result<(), ApiError> {
    use chrono::Datelike;
    if amount <= Decimal::ZERO
        || occurrences != 1
        || due_on <= Utc::now().date_naive()
        || due_on
            .succ_opt()
            .is_none_or(|next| next.month() == due_on.month())
    {
        return Err(ApiError::Bad(
            "Укажите положительную выплату на будущую дату начисления процентов.".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct LinkInterest {
    savings_interest_for: Uuid,
}

async fn link_interest(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<LinkInterest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let (destination, due_on, amount, current): (Uuid, NaiveDate, Decimal, Option<Uuid>) =
        sqlx::query_as(
            "SELECT p.account_id,p.due_on,p.amount,p.savings_interest_for
             FROM planned_movements p WHERE p.profile_id=$1 AND p.id=$2
               AND NOT EXISTS(SELECT 1 FROM financial_object_plans x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id)
               AND NOT EXISTS(SELECT 1 FROM financial_property_bills x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id)
             FOR UPDATE OF p",
        ).bind(owner).bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    if current.is_some_and(|source| source != request.savings_interest_for) {
        return Err(ApiError::Conflict);
    }
    validate_interest_date(amount, due_on, 1)?;
    super::assets::validate_interest_plan(
        &mut tx,
        owner,
        request.savings_interest_for,
        destination,
    )
    .await?;
    sqlx::query(
        "UPDATE planned_movements SET savings_interest_for=$3 WHERE profile_id=$1 AND id=$2",
    )
    .bind(owner)
    .bind(id)
    .bind(request.savings_interest_for)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id})))
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(p) - 'profile_id' || jsonb_build_object('amount', p.amount::text,
            'currency', a.currency, 'account', a.label, 'matched', coalesce(sum(m.amount),0)::text,
            'remaining', (abs(p.amount) - coalesce(sum(m.amount),0))::text)
        FROM planned_movements p JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
        LEFT JOIN plan_matches m ON m.profile_id=p.profile_id AND m.plan_id=p.id
        WHERE p.profile_id=$1 GROUP BY p.profile_id, p.id, a.currency, a.label
        ORDER BY p.due_on, p.id LIMIT 400",
    ).bind(owner).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn match_plan(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(plan_id): Path<Uuid>,
    Json(request): Json<MatchPlan>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let amount = amount(request.amount)?;
    if amount.is_sign_negative() {
        return Err(ApiError::Bad(
            "Укажите положительную сумму исполнения.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let (account, planned): (Uuid, Decimal) = sqlx::query_as(
        "SELECT account_id, amount FROM planned_movements WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(plan_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    // Serialize competing allocations of the same ledger operation.
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM ledger_operations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(request.operation_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let reversed: bool = sqlx::query_scalar(
        "SELECT import_operation_reversed($1,$2) OR EXISTS(SELECT 1 FROM portfolio_trade_postings WHERE profile_id=$1 AND reversal_operation_id IS NOT NULL
         AND (operation_id=$2 OR reversal_operation_id=$2))",
    ).bind(owner).bind(request.operation_id).fetch_one(&mut *tx).await?;
    if reversed {
        return Err(ApiError::Bad(
            "Сторнированное движение нельзя привязать к плану.".into(),
        ));
    }
    let prior = sqlx::query_scalar::<_, Decimal>(
        "SELECT amount FROM plan_matches WHERE profile_id=$1 AND operation_id=$2 AND plan_id=$3",
    )
    .bind(owner)
    .bind(request.operation_id)
    .bind(plan_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(prior) = prior {
        return if prior == amount {
            Ok(Json(json!({"matched": prior})))
        } else {
            Err(ApiError::Conflict)
        };
    }
    let actual = sqlx::query_scalar::<_, Decimal>("SELECT amount FROM ledger_entries WHERE profile_id=$1 AND operation_id=$2 AND account_id=$3")
        .bind(owner).bind(request.operation_id).bind(account).fetch_optional(&mut *tx).await?.ok_or(ApiError::NotFound)?;
    let (used_plan, used_fact): (Decimal, Decimal) = sqlx::query_as(
        "SELECT (SELECT coalesce(sum(amount),0) FROM plan_matches WHERE profile_id=$1 AND plan_id=$2),
            (SELECT coalesce(sum(m.amount),0) FROM plan_matches m
            JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
            WHERE m.profile_id=$1 AND m.operation_id=$3 AND p.account_id=$4)"
    ).bind(owner).bind(plan_id).bind(request.operation_id).bind(account).fetch_one(&mut *tx).await?;
    if actual.is_sign_negative() != planned.is_sign_negative()
        || used_plan + amount > planned.abs()
        || used_fact + amount > actual.abs()
    {
        return Err(ApiError::Bad(
            "Исполнение превышает остаток плана или операции, либо движение имеет другой знак."
                .into(),
        ));
    }
    sqlx::query(
        "INSERT INTO plan_matches (profile_id, plan_id, operation_id, amount) VALUES ($1,$2,$3,$4)",
    )
    .bind(owner)
    .bind(plan_id)
    .bind(request.operation_id)
    .bind(amount)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"matched": amount})))
}

#[derive(Deserialize)]
pub(super) struct CalendarRange {
    as_of: NaiveDate,
    through: NaiveDate,
    person_id: Option<Uuid>,
}

pub(super) async fn calendar(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(range): Query<CalendarRange>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if !(0..=3660).contains(&(range.through - range.as_of).num_days()) {
        return Err(ApiError::Bad(
            "Выберите горизонт до десяти лет после даты факта.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    if let Some(person) = range.person_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_people WHERE profile_id=$1 AND id=$2)",
        )
        .bind(owner)
        .bind(person)
        .fetch_one(&mut *tx)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    let accounts = account_risks::opening(&mut tx, owner, range.as_of, range.person_id).await?;
    let plans = forecast_plans(
        &mut tx,
        owner,
        range.as_of,
        range.through,
        range.person_id,
        None,
    )
    .await?;
    let (interest_events, interest_notes) =
        if range.as_of == Utc::now().date_naive() && range.through > range.as_of {
            super::assets::calendar_interest(
                &mut tx,
                owner,
                range.person_id,
                range.as_of,
                range.through,
                &plans,
            )
            .await?
        } else {
            let notes = if range.as_of < Utc::now().date_naive() && range.through > range.as_of {
                super::assets::historical_interest_notes(&mut tx, owner, range.person_id).await?
            } else {
                Vec::new()
            };
            (Vec::new(), notes)
        };
    tx.commit().await?;
    let mut balances = BTreeMap::<Currency, Decimal>::new();
    for account in &accounts {
        *balances
            .entry(parse_currency(&account.currency)?)
            .or_default() += account.amount;
    }
    let opening: Vec<_> = balances
        .iter()
        .map(|(currency, amount)| Money::new(*amount, *currency))
        .collect();
    let mut events = Vec::new();
    for currency in balances.keys() {
        events.push(CashEvent {
            date: range.as_of,
            direction: Flow::In,
            amount: Money::new(Decimal::ZERO, *currency),
            label: "Остаток на дату факта".into(),
        });
    }
    let mut account_events = Vec::new();
    for plan in plans
        .into_iter()
        .filter(|plan| plan.remaining > Decimal::ZERO)
    {
        let ForecastPlan {
            due_on: date,
            label,
            currency,
            amount: original,
            remaining,
            account_id,
            ..
        } = plan;
        account_events.push((
            account_id,
            CashEvent {
                date: date.max(range.as_of),
                direction: if original.is_sign_negative() {
                    Flow::Out
                } else {
                    Flow::In
                },
                amount: Money::new(remaining, parse_currency(&currency)?),
                label: if date < range.as_of {
                    format!("{label} • срок {date}")
                } else {
                    label
                },
            },
        ));
    }
    account_events.extend(interest_events);
    events.extend(account_events.iter().map(|(_, event)| event.clone()));
    let forecast =
        forecast(&opening, &[], &events).map_err(|error| ApiError::Bad(error.to_string()))?;
    let account_forecasts = account_risks::project(&accounts, range.as_of, &account_events)?;
    let months = months::summarize(&forecast, range.as_of, range.through);
    Ok(Json(
        json!({"as_of": range.as_of, "through": range.through, "forecast": forecast,
            "months": months, "interest_notes": interest_notes, "account_forecasts": account_forecasts}),
    ))
}

fn parse_currency(value: &str) -> Result<Currency, ApiError> {
    serde_json::from_value(json!(value)).map_err(|_| ApiError::Internal)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ReminderKind {
    Upcoming,
    Overdue,
}

pub(super) async fn reminders(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let today = chrono::Utc::now().date_naive();
    let rows = sqlx::query_scalar::<_, Value>(
        "WITH obligations AS (
            SELECT p.id, p.label, p.due_on, a.currency, abs(p.amount) - coalesce(sum(m.amount),0) AS remaining,
                CASE WHEN p.due_on < $2 THEN 'overdue' ELSE 'upcoming' END AS kind
            FROM planned_movements p
            JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
            LEFT JOIN plan_matches m ON m.profile_id=p.profile_id AND m.plan_id=p.id
            WHERE p.profile_id=$1 AND p.amount < 0 AND p.due_on <= $2 + 7
            GROUP BY p.profile_id, p.id, a.currency
            HAVING abs(p.amount) > coalesce(sum(m.amount),0)
        )
        SELECT (to_jsonb(o) || jsonb_build_object('remaining', o.remaining::text))
        FROM obligations o
        WHERE NOT EXISTS (SELECT 1 FROM read_plan_reminders r
            WHERE r.profile_id=$1 AND r.plan_id=o.id AND r.kind=o.kind)
        ORDER BY o.due_on, o.id LIMIT 100",
    ).bind(owner).bind(today).fetch_all(&cabinet.pool).await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn read_reminder(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((id, kind)): Path<(Uuid, ReminderKind)>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let kind = match kind {
        ReminderKind::Upcoming => "upcoming",
        ReminderKind::Overdue => "overdue",
    };
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM planned_movements WHERE profile_id=$1 AND id=$2 AND amount<0)",
    ).bind(owner).bind(id).fetch_one(&cabinet.pool).await?;
    if !exists {
        return Err(ApiError::NotFound);
    }
    sqlx::query("INSERT INTO read_plan_reminders(profile_id,plan_id,kind) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
        .bind(owner).bind(id).bind(kind).execute(&cabinet.pool).await?;
    Ok(Json(json!({"id": id, "kind": kind})))
}
