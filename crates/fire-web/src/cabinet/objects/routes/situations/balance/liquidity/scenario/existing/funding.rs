use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{Currency, FundingEventKind, FundingProjection, Money};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{
    Amendment, ApiError, Context, Plan, Source, account_currency, generated, invalid, loan,
};
use crate::cabinet::objects::routes::situations::funding::preview;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in super::super) struct Request {
    group_id: Uuid,
    preview_token: String,
    request: preview::Request,
    successor_account_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    successor_accounts: BTreeMap<String, Uuid>,
}

pub(in super::super::super) struct Prepared {
    group_id: Uuid,
    successor_account_id: Option<Uuid>,
    successor_accounts: BTreeMap<String, Uuid>,
    computed: preview::Computed,
}

pub(in super::super) async fn prepare(
    conn: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    situation: Uuid,
    revision: i64,
    date: NaiveDate,
    request: &Request,
) -> Result<Prepared, ApiError> {
    if request.request.as_of != date {
        return Err(invalid(
            "Дата расчёта финансирования и дата факта должны совпадать.",
        ));
    }
    let computed =
        preview::compute(conn, profile, situation, request.group_id, &request.request).await?;
    if computed.situation_revision != revision
        || computed.report["preview_token"].as_str() != Some(request.preview_token.as_str())
    {
        return Err(ApiError::Conflict);
    }
    if computed.alternative.is_none() {
        return Err(invalid(
            "Сначала рассчитайте альтернативный график финансирования.",
        ));
    }
    Ok(Prepared {
        group_id: request.group_id,
        successor_account_id: request.successor_account_id,
        successor_accounts: request.successor_accounts.clone(),
        computed,
    })
}

fn cash(
    projection: &FundingProjection,
    id: &str,
    currency: Currency,
    context: &Context<'_>,
    successor: bool,
) -> Result<BTreeMap<NaiveDate, Decimal>, ApiError> {
    let mut rows = BTreeMap::<NaiveDate, Decimal>::new();
    for row in projection.events.iter().filter(|row| row.contract_id == id) {
        if row.cash.currency != currency {
            return Err(ApiError::Internal);
        }
        if row.kind == FundingEventKind::RegularPayment
            && row
                .accrual_through
                .is_some_and(|cutoff| (cutoff <= context.date) != (row.date <= context.date))
        {
            return Err(invalid(
                "Дата факта находится между отсечкой процентов и списанием.",
            ));
        }
        if row.date <= context.date || row.date > context.through || row.cash.amount.is_zero() {
            continue;
        }
        // Known existing fees are analytical assumptions, not necessarily
        // linked generated plans. Do not silently duplicate an owner expense.
        if row.cash.amount.is_sign_positive()
            || (row.kind == FundingEventKind::Fee && !successor)
            || !matches!(
                row.kind,
                FundingEventKind::RegularPayment
                    | FundingEventKind::Prepayment
                    | FundingEventKind::Fee
            )
        {
            return Err(invalid(
                "Для денежного прогноза нужны сверенные списания; будущие комиссии старых договоров и выдачи требуют отдельного учёта.",
            ));
        }
        *rows.entry(row.date).or_default() += row.cash.amount;
    }
    Ok(rows)
}

fn source_account(source: &Source, context: &Context<'_>) -> Result<Uuid, ApiError> {
    if source.future_actuals
        || source.settings.as_ref().is_some_and(|settings| {
            settings["terms"]["prepayments"]
                .as_array()
                .is_some_and(|events| {
                    events.iter().any(|event| {
                        event["status"] == "recorded"
                            && serde_json::from_value::<NaiveDate>(event["date"].clone())
                                .is_ok_and(|date| date > context.date)
                    })
                })
        })
    {
        return Err(invalid(
            "После даты факта уже есть фактические платежи по договору.",
        ));
    }
    let account = source
        .binding_account
        .ok_or_else(|| invalid("У договора нет привязанного денежного счёта."))?;
    if account_currency(context, account)? != source.value.currency {
        return Err(invalid("Валюта договора и денежного счёта не совпадает."));
    }
    Ok(account)
}

pub(in super::super) fn apply(
    prepared: &Prepared,
    amendments: &[Amendment],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Value, ApiError> {
    if context.future_postings {
        return Err(invalid(
            "В денежном контуре уже есть операции после даты факта.",
        ));
    }
    let baseline = &prepared.computed.baseline;
    let alternative = prepared
        .computed
        .alternative
        .as_ref()
        .ok_or(ApiError::Internal)?;
    // A contract may be projected by exactly one product adapter. Reject
    // even a second amendment whose payments happen to remain unchanged.
    for amendment in amendments {
        let id = match amendment {
            Amendment::Loan { object_id, .. }
            | Amendment::Property { object_id, .. }
            | Amendment::Market { object_id, .. } => object_id.to_string(),
        };
        if baseline
            .contracts
            .iter()
            .chain(&alternative.contracts)
            .any(|row| row.id == id)
        {
            return Err(invalid(
                "Договор CFIN уже изменяется другим финансовым продуктом.",
            ));
        }
    }
    let mut replaced = BTreeSet::new();
    let mut verified = BTreeSet::new();
    let mut inserted = Vec::new();
    let mut effects = Vec::new();
    let mut base_ids = BTreeSet::new();
    for position in &baseline.contracts {
        let id = Uuid::parse_str(&position.id).map_err(|_| ApiError::Internal)?;
        base_ids.insert(position.id.as_str());
        let source = context.existing.contracts.iter().find(|source| source.id == id)
            .ok_or_else(|| invalid("Для каждого договора группы нужна собственная оценка на дату факта и участие на весь горизонт."))?;
        if source.value != position.principal {
            return Err(invalid(
                "Расчётный основной долг не совпадает с оценкой на дату факта.",
            ));
        }
        let account = source_account(source, context)?;
        let before = cash(baseline, &position.id, position.currency, context, false)?;
        let after = cash(alternative, &position.id, position.currency, context, false)?;
        let ids = loan::verify_plans(source, account, &before, &[], context)?;
        for id in &ids {
            if !verified.insert(*id) {
                return Err(invalid("Один план связан с несколькими договорами группы."));
            }
            if !plans.iter().any(|plan| plan.id == *id) {
                return Err(invalid(
                    "План CFIN уже заменён другим финансовым продуктом.",
                ));
            }
        }
        let base_cash: Decimal = before.values().sum();
        let alternative_cash: Decimal = after.values().sum();
        if before != after {
            replaced.extend(ids);
            for (date, amount) in after {
                let plan = generated(source, account, date, amount, "CFIN", used)?;
                inserted.push(plan);
            }
        }
        effects.push(json!({"contract_id":position.id,"account_id":account,
            "baseline_cash":Money::new(base_cash,position.currency),
            "alternative_cash":Money::new(alternative_cash,position.currency),
            "cash_delta":Money::new(alternative_cash-base_cash,position.currency)}));
    }
    let successors: Vec<_> = alternative
        .contracts
        .iter()
        .filter(|row| !base_ids.contains(row.id.as_str()))
        .collect();
    let mut accounts = prepared.successor_accounts.clone();
    if let Some(account) = prepared.successor_account_id {
        if successors.len() != 1 || !accounts.is_empty() {
            return Err(invalid(
                "Укажите счёт отдельно для каждого нового договора.",
            ));
        }
        accounts.insert(successors[0].id.clone(), account);
    }
    let ids: BTreeSet<_> = successors.iter().map(|row| row.id.as_str()).collect();
    if accounts.keys().map(String::as_str).collect::<BTreeSet<_>>() != ids {
        return Err(invalid(
            "Укажите отдельный денежный счёт каждого нового договора.",
        ));
    }
    for position in successors {
        let account = *accounts.get(&position.id).ok_or(ApiError::Internal)?;
        if account_currency(context, account)? != position.currency
            || !position.principal.amount.is_zero()
        {
            return Err(invalid(
                "Новый договор должен быть будущим и в валюте выбранного счёта.",
            ));
        }
        let after = cash(alternative, &position.id, position.currency, context, true)?;
        let alternative_cash: Decimal = after.values().sum();
        for (date, amount) in after {
            let key = format!("cfin-successor:{}:{}:{}", position.id, account, date);
            let id = Uuid::new_v5(&prepared.group_id, key.as_bytes());
            if !used.insert(id) {
                return Err(invalid("Конфликт идентификаторов платежей CFIN."));
            }
            inserted.push(Plan {
                id,
                account_id: account,
                label: format!("{} · CFIN", position.label),
                due_on: date,
                currency: position.currency,
                amount,
                remaining: amount.abs(),
            });
        }
        effects.push(json!({"contract_id":position.id,"account_id":account,
            "baseline_cash":Money::new(Decimal::ZERO,position.currency),
            "alternative_cash":Money::new(alternative_cash,position.currency),
            "cash_delta":Money::new(alternative_cash,position.currency)}));
    }
    if plans.len().saturating_sub(replaced.len()) + inserted.len() > 4000 {
        return Err(invalid("Слишком много планов для прогноза CFIN."));
    }
    plans.retain(|row| !replaced.contains(&row.id));
    let generated_ids: Vec<_> = inserted.iter().map(|row| row.id).collect();
    plans.extend(inserted);
    Ok(
        json!({"group_id":prepared.group_id,"preview_token":prepared.computed.report["preview_token"],
        "verified_plan_ids":verified,"replaced_plan_ids":replaced,"generated_plan_ids":generated_ids,
        "effects":effects,"basis":"exact_verified_contract_cash_plan_replacement","accounting_effect":"none"}),
    )
}
