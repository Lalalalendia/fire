use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{StatementDebtInput, StatementDebtProjection, compare_statement_debt};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

use super::{
    ApiError, Change, Context, Effect, Plan, Source, account_currency, generated, invalid,
};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in super::super) struct Request {
    account_id: Uuid,
    input: StatementDebtInput,
}

pub(super) fn eligible(source: &Source) -> bool {
    matches!(source.kind.as_str(), "credit_card" | "installment")
        || (matches!(source.kind.as_str(), "loan" | "mortgage")
            && source
                .settings
                .as_ref()
                .is_none_or(|value| value["type"] != "dated_loan"))
}

fn cash(projection: &StatementDebtProjection) -> BTreeMap<NaiveDate, Decimal> {
    projection
        .points
        .iter()
        .filter(|row| !row.payment.amount.is_zero())
        .map(|row| (row.date, -row.payment.amount))
        .collect()
}

fn verify(
    source: &Source,
    account: Uuid,
    expected: &BTreeMap<NaiveDate, Decimal>,
    changes: &[Change],
    context: &Context<'_>,
    plans: &[Plan],
) -> Result<BTreeSet<Uuid>, ApiError> {
    let mut ids = BTreeSet::new();
    let mut actual = BTreeMap::<NaiveDate, Decimal>::new();
    for row in &source.linked_plans {
        if row.due_on <= context.date {
            if row.matched_at_fact != row.amount.abs() || row.matched_total != row.matched_at_fact {
                return Err(invalid("Сначала сверьте прошлые платежи по долгу."));
            }
            continue;
        }
        let plan = context
            .plans
            .iter()
            .find(|p| p.id == row.id)
            .ok_or_else(|| invalid("Платёж долга не входит в денежный контур."))?;
        if !row.matched_total.is_zero()
            || row.account_id != account
            || !row.amount.is_sign_negative()
            || plan.amount != row.amount
            || plan.remaining != row.amount.abs()
            || plan.due_on != row.due_on
            || plan.account_id != account
            || plan.currency != source.value.currency
            || !plans.iter().any(|p| p.id == row.id)
            || !ids.insert(row.id)
        {
            return Err(invalid(
                "Нужны полностью неисполненные связанные платежи на выбранном счёте.",
            ));
        }
        *actual.entry(row.due_on).or_default() += row.amount;
    }
    if &actual != expected {
        return Err(invalid(
            "Базовые выплаты должны точно совпадать со связанными денежными планами.",
        ));
    }
    if changes.iter().any(|change| match change {
        Change::ReplacePlan { plan_id, .. } | Change::OmitPlan { plan_id } => ids.contains(plan_id),
        _ => false,
    }) {
        return Err(invalid("Не изменяйте повторно планы долга."));
    }
    Ok(ids)
}

pub(super) fn apply(
    source: &Source,
    request: &Request,
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Effect, ApiError> {
    if !eligible(source)
        || source.future_actuals
        || context.future_postings
        || request.input.as_of != context.date
        || request.input.through != context.through
        || account_currency(context, request.account_id)? != source.value.currency
        || request.input.opening_principal.currency != source.value.currency
    {
        return Err(invalid("Проверьте вид долга, дату факта, счёт и горизонт."));
    }
    let comparison =
        compare_statement_debt(&request.input).map_err(|error| invalid(&error.to_string()))?;
    if comparison.baseline.opening_debt != source.value {
        return Err(invalid(
            "Основной долг и непогашенные начисления должны совпадать с подтверждённым остатком.",
        ));
    }
    let baseline = cash(&comparison.baseline);
    let alternative = cash(&comparison.alternative);
    let verified = verify(
        source,
        request.account_id,
        &baseline,
        changes,
        context,
        plans,
    )?;
    let replaced = if baseline != alternative {
        plans.retain(|row| !verified.contains(&row.id));
        for (date, amount) in alternative {
            plans.push(generated(
                source,
                request.account_id,
                date,
                amount,
                "погашение по выписке",
                used,
            )?);
        }
        verified.clone()
    } else {
        BTreeSet::new()
    };
    Ok(Effect {
        cash: comparison.cash_delta.amount,
        assets: Decimal::ZERO,
        debt: comparison.debt_delta.amount,
        detail: json!({"kind":"statement_debt","basis":"explicit_statement_or_conditional_simple_interest",
            "opening_debt":source.value,"account_id":request.account_id,
            "baseline":comparison.baseline,"alternative":comparison.alternative,
            "verified_plan_ids":verified,"replaced_plan_ids":replaced,
            "accounting_effect":"none"}),
    })
}
