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

#[derive(Serialize)]
struct ProjectedCredit {
    #[serde(flatten)]
    credit: SavingsCredit,
    manual_plan: bool,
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
    let mut manual_dates = BTreeSet::new();
    let mut excludes_overdue_plans = false;
    for plan in plans {
        if plan.due_on <= today {
            excludes_overdue_plans |= plan.account_id == source && plan.remaining > Decimal::ZERO;
            continue;
        }
        if Some(plan.account_id) == payout && plan.amount > Decimal::ZERO {
            manual_dates.insert(plan.due_on);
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
                notes.push(format!("{}: {} в календаре есть ручное поступление. Расчётные проценты за эту дату не добавлены.", row.label, credit.date));
                continue;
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
