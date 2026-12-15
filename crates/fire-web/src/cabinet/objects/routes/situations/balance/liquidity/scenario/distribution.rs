mod recovery;
mod replay;

use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{Currency, DistributedCashTerms, Money, calculate_distributed_cash};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::super::Scope;
use super::{ApiError, Change, Context, Plan, account_currency, invalid};

#[derive(Serialize, Deserialize)]
struct LinkedPlan {
    id: Uuid,
    due_on: NaiveDate,
    amount: Decimal,
    matched_at_fact: Decimal,
    matched_total: Decimal,
}

#[derive(Serialize, sqlx::FromRow)]
pub(in super::super) struct Source {
    id: Uuid,
    label: String,
    revision: i64,
    terms: Json<DistributedCashTerms>,
    people: Json<BTreeMap<String, String>>,
    future_actuals: bool,
    linked_plans: Json<Vec<LinkedPlan>>,
}

pub(in super::super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
) -> Result<Vec<Source>, ApiError> {
    Ok(sqlx::query_as(include_str!("distribution.sql"))
        .bind(scope.profile)
        .bind(scope.situation)
        .bind(scope.revision)
        .bind(scope.date)
        .bind(through)
        .bind(scope.person)
        .fetch_all(&mut **tx)
        .await?)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Amendment {
    loan_id: Uuid,
    account_id: Uuid,
    #[serde(default)]
    baseline_plan_ids: Vec<Uuid>,
    #[serde(default)]
    baseline: Vec<replay::Step>,
    #[serde(default)]
    alternative: Vec<replay::Step>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    recovery_stress: Vec<recovery::Assumption>,
}

pub(super) fn catalog(context: &Context<'_>) -> Result<Vec<Value>, ApiError> {
    context.distributions.iter().map(|source| {
        let result = calculate_distributed_cash(&source.terms.0)
            .map_err(|_| ApiError::Internal)?;
        let participants = result.participants.iter().map(|row| {
            json!({"participant_id":row.participant_id,"label":source.people.0.get(&row.participant_id),"unapplied":row.unapplied})
        }).collect::<Vec<_>>();
        Ok(json!({"id":source.id,"label":source.label,"revision":source.revision,
            "currency":result.cash_held.currency,"participants":participants,"people":source.people.0,
            "opening":replay::Position::from(&result),"future_actuals":source.future_actuals,
            "linked_plan_ids":source.linked_plans.0.iter().filter(|row|
                row.matched_at_fact<row.amount.abs()).map(|row|row.id).collect::<Vec<_>>() }))
    }).collect()
}

fn validate_plans(
    source: &Source,
    amendment: &Amendment,
    baseline: &replay::Replay,
    context: &Context<'_>,
    changes: &[Change],
    claimed: &mut BTreeSet<Uuid>,
) -> Result<BTreeSet<Uuid>, ApiError> {
    if amendment.baseline_plan_ids.len() > 400 {
        return Err(invalid(
            "Слишком много исходных планов распределённого кредита.",
        ));
    }
    let currency = source.terms.0.owner.loan.principal.currency;
    let mut ids = BTreeSet::new();
    let mut legs = replay::Legs::new();
    for id in &amendment.baseline_plan_ids {
        if context.distributions.iter().any(|other| {
            other.id != source.id && other.linked_plans.0.iter().any(|row| row.id == *id)
        }) {
            return Err(invalid("План относится к другому распределённому кредиту."));
        }
        if !ids.insert(*id) || !claimed.insert(*id) {
            return Err(invalid(
                "План уже использован для другого изменения кредита.",
            ));
        }
        let plan = context
            .plans
            .iter()
            .find(|plan| plan.id == *id)
            .ok_or_else(|| invalid("Исходный план не входит в денежный контур."))?;
        if plan.due_on <= context.date
            || plan.due_on > context.through
            || plan.account_id != amendment.account_id
            || plan.currency != currency
            || plan.remaining != plan.amount.abs()
        {
            return Err(invalid(
                "Нужен полностью неисполненный будущий план на выбранном счёте.",
            ));
        }
        *legs
            .entry((plan.due_on, plan.amount.is_sign_positive()))
            .or_default() += plan.remaining;
    }
    for row in &source.linked_plans.0 {
        if row.due_on <= context.date {
            if row.matched_at_fact != row.amount.abs() || row.matched_total != row.matched_at_fact {
                return Err(invalid("В графике банка есть несверенный прошлый платёж."));
            }
        } else if !row.matched_total.is_zero() || !ids.contains(&row.id) {
            return Err(invalid(
                "Включите все неисполненные планы банковского договора в базовый вариант.",
            ));
        }
    }
    if legs != baseline.legs {
        return Err(invalid(
            "Базовые взносы и банковские платежи должны точно совпадать с выбранными планами по дате и направлению.",
        ));
    }
    if changes.iter().any(|change| match change {
        Change::ReplacePlan { plan_id, .. } | Change::OmitPlan { plan_id } => ids.contains(plan_id),
        _ => false,
    }) {
        return Err(invalid(
            "Не изменяйте вручную планы, заменяемые графиком распределённого кредита.",
        ));
    }
    Ok(ids)
}

pub(super) struct Output {
    pub effects: Vec<Value>,
    pub baseline_reserves: BTreeMap<Currency, Decimal>,
    pub alternative_reserves: BTreeMap<Currency, Decimal>,
}

pub(super) fn apply(
    amendments: &[Amendment],
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Output, ApiError> {
    if amendments.len() > 10 || (!amendments.is_empty() && context.future_postings) {
        return Err(invalid(
            "Не более 10 распределённых кредитов; будущие фактические проводки недопустимы.",
        ));
    }
    let mut output = Output {
        effects: Vec::new(),
        baseline_reserves: context.reserves.clone(),
        alternative_reserves: context.reserves.clone(),
    };
    let mut loans = BTreeSet::new();
    let mut claimed = BTreeSet::new();
    for amendment in amendments {
        let source = context
            .distributions
            .iter()
            .find(|source| source.id == amendment.loan_id)
            .ok_or_else(|| {
                invalid(
                    "Нужен распределённый кредит заёмщика с сохранённым остатком на дату факта.",
                )
            })?;
        if source.future_actuals || !loans.insert(source.id) {
            return Err(invalid("Повтор кредита или записанные будущие операции."));
        }
        let currency = source.terms.0.owner.loan.principal.currency;
        if account_currency(context, amendment.account_id)? != currency {
            return Err(invalid("Валюта кредита и счёта должна совпадать."));
        }
        let baseline = replay::run(&source.terms.0, &amendment.baseline, context.through)?;
        let alternative = replay::run(&source.terms.0, &amendment.alternative, context.through)?;
        let replaced =
            validate_plans(source, amendment, &baseline, context, changes, &mut claimed)?;
        if replaced
            .iter()
            .any(|id| !plans.iter().any(|plan| plan.id == *id))
        {
            return Err(invalid("План уже заменён другим финансовым продуктом."));
        }
        plans.retain(|plan| !replaced.contains(&plan.id));
        for (&(date, incoming), &amount) in &alternative.legs {
            let key = format!("sit-07e:{date}:{incoming}");
            let id = Uuid::new_v5(&source.id, key.as_bytes());
            if !used.insert(id) {
                return Err(invalid("Конфликт идентификаторов расчётного платежа."));
            }
            plans.push(Plan {
                id,
                account_id: amendment.account_id,
                due_on: date,
                currency,
                label: format!(
                    "{} · {}",
                    source.label,
                    if incoming {
                        "взносы участников"
                    } else {
                        "банковский платёж или комиссия"
                    }
                ),
                amount: if incoming { amount } else { -amount },
                remaining: amount,
            });
        }
        let a = &baseline.closing;
        let b = &alternative.closing;
        let cash = replay::signed(&alternative.legs) - replay::signed(&baseline.legs);
        let debt = b.debt() - a.debt();
        let claims = b.receivables.amount - a.receivables.amount;
        let held = b.held.amount - a.held.amount;
        let money = |amount| Money::new(amount, currency);
        let credit_risk = recovery::compare(
            &amendment.recovery_stress,
            a,
            b,
            cash + claims - debt - held,
        )?;
        *output.baseline_reserves.entry(currency).or_default() +=
            baseline.peak_held - baseline.opening_held;
        *output.alternative_reserves.entry(currency).or_default() +=
            alternative.peak_held - alternative.opening_held;
        output.effects.push(json!({"loan_id":source.id,"label":source.label,"revision":source.revision,
            "account_id":amendment.account_id,"replaced_plan_ids":replaced,
            "baseline":a,"alternative":b,"baseline_points":baseline.points,"alternative_points":alternative.points,
            "baseline_peak_held":money(baseline.peak_held),"alternative_peak_held":money(alternative.peak_held),
            "cash_delta":money(cash),"bank_debt_delta":money(debt),"receivables_delta":money(claims),
            "held_liability_delta":money(held),"capital_delta":money(cash+claims-debt-held),
            "credit_risk":credit_risk}));
    }
    Ok(output)
}
