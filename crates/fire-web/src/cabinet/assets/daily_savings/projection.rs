use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{
    CashEvent, Flow, Money, SavingsCredit, SavingsInput, SavingsMovement, SavingsPayment,
    calculate_savings_with_plans,
};
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::cabinet::plan::{ForecastPlan, forecast_plans};

use super::{Account, ApiError, Terms, account, read_input, settings_terms};

#[derive(sqlx::FromRow, Serialize)]
pub(super) struct PayoutAccount {
    id: Uuid,
    label: String,
}

pub(super) async fn payout_accounts(
    conn: &mut PgConnection,
    owner: Uuid,
    source: &Account,
) -> Result<Vec<PayoutAccount>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT a.id,a.label FROM ledger_accounts a
         WHERE a.profile_id=$1 AND a.id<>$2 AND a.kind='cash' AND a.system_key IS NULL
           AND a.currency=$3 AND coalesce(a.person_id,a.profile_id)=$4
           AND NOT EXISTS(SELECT 1 FROM portfolio_cash_accounts b
               WHERE b.profile_id=a.profile_id AND b.cash_account_id=a.id)
           AND NOT EXISTS(SELECT 1 FROM financial_cash_objects c
               JOIN financial_objects o ON o.profile_id=c.profile_id AND o.id=c.object_id
               WHERE c.profile_id=a.profile_id AND c.account_id=a.id AND NOT o.archived
                 AND o.settings->>'type'='daily_savings')
         ORDER BY a.label,a.id",
    )
    .bind(owner)
    .bind(source.id)
    .bind(&source.currency)
    .bind(source.person_id)
    .fetch_all(conn)
    .await?)
}

pub(super) async fn payment_account(
    conn: &mut PgConnection,
    owner: Uuid,
    source: &Account,
    terms: &Terms,
) -> Result<Option<Uuid>, ApiError> {
    if terms.payment == SavingsPayment::MonthlyCapitalization {
        return if terms.payout_account_id.is_none() {
            Ok(Some(source.id))
        } else {
            Err(ApiError::Bad(
                "При капитализации проценты остаются на накопительном счёте.".into(),
            ))
        };
    }
    if let Some(id) = terms.payout_account_id
        && payout_accounts(conn, owner, source)
            .await?
            .iter()
            .any(|row| row.id == id)
    {
        return Ok(Some(id));
    }
    if terms.include_interest_in_calendar || terms.payout_account_id.is_some() {
        return Err(ApiError::Bad(
            "Выберите отдельный денежный счёт того же владельца и валюты для выплаты процентов."
                .into(),
        ));
    }
    Ok(None)
}

pub(in crate::cabinet) async fn validate_interest_plan(
    conn: &mut PgConnection,
    owner: Uuid,
    source: Uuid,
    destination: Uuid,
) -> Result<(), ApiError> {
    let settings = sqlx::query_scalar(
        "SELECT o.settings FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         WHERE o.profile_id=$1 AND c.account_id=$2 AND NOT o.archived
           AND o.settings->>'type'='daily_savings' FOR SHARE OF o",
    )
    .bind(owner)
    .bind(source)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    let terms = settings_terms(settings)?;
    let source = account(conn, owner, source).await?;
    if !source.eligible
        || !terms.include_interest_in_calendar
        || payment_account(conn, owner, &source, &terms).await? != Some(destination)
    {
        return Err(ApiError::Bad(
            "Проверьте счёт выплаты в настройках процентов.".into(),
        ));
    }
    Ok(())
}

pub(in crate::cabinet) async fn historical_interest_notes(
    conn: &mut PgConnection,
    owner: Uuid,
    person: Option<Uuid>,
) -> Result<Vec<String>, ApiError> {
    let enabled: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         JOIN ledger_accounts a ON a.profile_id=c.profile_id AND a.id=c.account_id
         WHERE o.profile_id=$1 AND NOT o.archived AND o.settings->>'type'='daily_savings'
           AND o.settings->'terms'->>'include_interest_in_calendar'='true'
           AND ($2::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$2))",
    )
    .bind(owner)
    .bind(person)
    .fetch_one(conn)
    .await?;
    Ok(if enabled {
        vec!["Автоматические проценты не добавлены: для прошедшей даты нельзя подтвердить, какие условия действовали. Для прогноза процентов выберите сегодня как дату факта.".into()]
    } else {
        Vec::new()
    })
}

pub(super) fn linked_interest_dates(
    source: Uuid,
    payout: Option<Uuid>,
    today: NaiveDate,
    plans: &[ForecastPlan],
) -> BTreeSet<NaiveDate> {
    plans
        .iter()
        .filter(|plan| {
            plan.due_on > today
                && Some(plan.account_id) == payout
                && plan.savings_interest_for == Some(source)
                && plan.amount > Decimal::ZERO
        })
        .map(|plan| plan.due_on)
        .collect()
}

#[derive(Serialize)]
struct ProjectedCredit {
    #[serde(flatten)]
    credit: SavingsCredit,
    manual_plan: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    existing_plans: Vec<ExistingPlan>,
}

#[derive(Serialize)]
struct ExistingPlan {
    id: Uuid,
    label: String,
    amount: Money,
}

#[derive(Serialize)]
pub(super) struct Projection {
    balance: Money,
    pending_interest: Money,
    credits: Vec<ProjectedCredit>,
    calculation_version: &'static str,
    payout_account_id: Option<Uuid>,
    excludes_overdue_plans: bool,
}

fn project(
    source: Uuid,
    payout: Option<Uuid>,
    mut input: SavingsInput,
    today: NaiveDate,
    plans: &[ForecastPlan],
) -> Result<Projection, ApiError> {
    let mut movements = BTreeMap::<NaiveDate, Decimal>::new();
    let manual_dates = linked_interest_dates(source, payout, today, plans);
    let mut excludes_overdue_plans = false;
    for plan in plans {
        if plan.due_on <= today {
            excludes_overdue_plans |= plan.account_id == source && plan.remaining > Decimal::ZERO;
            continue;
        }
        if plan.account_id == source {
            let signed = if plan.amount.is_sign_negative() {
                -plan.remaining
            } else {
                plan.remaining
            };
            *movements.entry(plan.due_on).or_default() += signed;
        }
    }
    let has_plans = movements.values().any(|amount| !amount.is_zero()) || !manual_dates.is_empty();
    // The bank accrues on the closing balance. Intraday shortfalls are left to
    // the calendar, which uses the individual plan events.
    let currency = input.opening.currency;
    input.movements.extend(
        movements
            .into_iter()
            .filter(|(_, amount)| !amount.is_zero())
            .map(|(date, amount)| SavingsMovement {
                date,
                direction: if amount.is_sign_negative() {
                    Flow::Out
                } else {
                    Flow::In
                },
                amount: Money::new(amount.abs(), currency),
            }),
    );
    let projected = calculate_savings_with_plans(&input, today, &manual_dates)
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    Ok(Projection {
        balance: projected.balance,
        pending_interest: projected.pending_interest,
        credits: projected
            .credits
            .into_iter()
            .filter(|row| row.date > today)
            .map(|credit| ProjectedCredit {
                manual_plan: manual_dates.contains(&credit.date),
                existing_plans: plans
                    .iter()
                    .filter(|plan| {
                        plan.due_on == credit.date
                            && Some(plan.account_id) == payout
                            && plan.savings_interest_for.is_none()
                            && plan.remaining > Decimal::ZERO
                            && plan.amount > Decimal::ZERO
                    })
                    .map(|plan| ExistingPlan {
                        id: plan.id,
                        label: plan.label.clone(),
                        amount: Money::new(plan.amount, currency),
                    })
                    .collect(),
                credit,
            })
            .collect(),
        calculation_version: if has_plans {
            "daily-savings-plans-v1"
        } else {
            projected.calculation_version
        },
        payout_account_id: payout,
        excludes_overdue_plans,
    })
}

pub(super) async fn for_card(
    conn: &mut PgConnection,
    owner: Uuid,
    source: &Account,
    terms: &Terms,
    input: &SavingsInput,
    today: NaiveDate,
) -> Result<Projection, ApiError> {
    let payout = payment_account(conn, owner, source, terms).await?;
    let accounts = [source.id, payout.unwrap_or(source.id)];
    let plans = forecast_plans(conn, owner, today, input.through, None, Some(&accounts)).await?;
    project(source.id, payout, input.clone(), today, &plans)
}

#[derive(sqlx::FromRow)]
struct CalendarSavings {
    label: String,
    account_id: Uuid,
    settings: Value,
}

pub(in crate::cabinet) async fn calendar_interest(
    conn: &mut PgConnection,
    owner: Uuid,
    person: Option<Uuid>,
    today: NaiveDate,
    through: NaiveDate,
    plans: &[ForecastPlan],
) -> Result<(Vec<(Uuid, CashEvent)>, Vec<String>), ApiError> {
    let rows: Vec<CalendarSavings> = sqlx::query_as(
        "SELECT o.label,c.account_id,o.settings
         FROM financial_objects o
         JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         JOIN ledger_accounts a ON a.profile_id=c.profile_id AND a.id=c.account_id
         WHERE o.profile_id=$1 AND NOT o.archived
           AND o.settings->>'type'='daily_savings'
           AND o.settings->'terms'->>'include_interest_in_calendar'='true'
           AND ($2::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$2)
         ORDER BY o.id",
    )
    .bind(owner)
    .bind(person)
    .fetch_all(&mut *conn)
    .await?;
    let mut events = Vec::new();
    let mut notes = Vec::new();
    for row in rows {
        let result = async {
            let terms = settings_terms(row.settings)?;
            let source = account(conn, owner, row.account_id).await?;
            if !source.eligible {
                return Err(ApiError::Bad(
                    "Денежный счёт недоступен для начисления.".into(),
                ));
            }
            let payout = payment_account(conn, owner, &source, &terms).await?;
            let payout_label = match payout {
                Some(id) if id != source.id => Some(account(conn, owner, id).await?.label),
                _ => None,
            };
            let input = read_input(conn, owner, &source, &terms, today, through).await?;
            Ok((
                project(source.id, payout, input, today, plans)?,
                payout_label,
            ))
        }
        .await;
        let (projection, payout_label) = match result {
            Ok(value) => value,
            Err(ApiError::Bad(message)) => {
                notes.push(format!("{}: проценты не включены. {message}", row.label));
                continue;
            }
            Err(error) => return Err(error),
        };
        if projection.excludes_overdue_plans {
            notes.push(format!("{}: планы со сроком сегодня или раньше не влияют на расчёт процентов до фактического исполнения.", row.label));
        }
        let payout = projection.payout_account_id.ok_or(ApiError::Internal)?;
        for projected in projection.credits {
            let credit = projected.credit;
            if credit.interest.amount.is_zero() {
                continue;
            }
            if projected.manual_plan {
                notes.push(format!("{}: {} в календаре уже есть связанный план процентов. Второе поступление не добавлено.", row.label, credit.date));
                continue;
            }
            if plans.iter().any(|plan| {
                plan.account_id == payout
                    && plan.due_on == credit.date
                    && plan.amount > Decimal::ZERO
                    && plan.savings_interest_for.is_none()
            }) {
                notes.push(format!(
                    "{}: {} другое поступление не заменяет проценты. Если это выплата банка, свяжите её с накопительным счётом в его прогнозе.",
                    row.label, credit.date
                ));
            }
            let label = match &payout_label {
                Some(target) => format!("Выплата процентов (прогноз) · {target} ← {}", row.label),
                None => format!("Капитализация (прогноз) · {}", row.label),
            };
            events.push((
                payout,
                CashEvent {
                    date: credit.date,
                    direction: Flow::In,
                    amount: credit.interest,
                    label: label.chars().take(160).collect(),
                },
            ));
        }
    }
    Ok((events, notes))
}
