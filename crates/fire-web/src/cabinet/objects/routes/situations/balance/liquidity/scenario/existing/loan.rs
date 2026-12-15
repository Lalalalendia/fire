use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use fire_core::{
    DatedLoanSchedule, DatedLoanTerms, LoanRateChange, Money, ScheduledLoanPrepayment,
    dated_loan_schedule,
};
use rust_decimal::Decimal;
use serde_json::json;
use uuid::Uuid;

use super::{
    ApiError, Change, Context, Effect, Plan, Source, account_currency, check_amount, future,
    generated, invalid,
};

fn schedule(mut terms: DatedLoanTerms, on: NaiveDate) -> Result<DatedLoanSchedule, ApiError> {
    terms.as_of = Some(on);
    dated_loan_schedule(terms).map_err(|error| invalid(&error.to_string()))
}

fn cash(schedule: &DatedLoanSchedule, context: &Context<'_>) -> BTreeMap<NaiveDate, Decimal> {
    let mut days = BTreeMap::<NaiveDate, Decimal>::new();
    for row in &schedule.payments {
        let date = row.payment.date;
        if date > context.date && date <= context.through {
            *days.entry(date).or_default() -= row.payment.payment.amount;
        }
    }
    for row in &schedule.prepayments {
        let payment = &row.allocation;
        if payment.date > context.date && payment.date <= context.through {
            *days.entry(payment.date).or_default() += payment.excess.amount - payment.amount.amount;
        }
    }
    days.retain(|_, amount| !amount.is_zero());
    days
}

pub(super) fn verify_plans(
    source: &Source,
    account: Uuid,
    expected: &BTreeMap<NaiveDate, Decimal>,
    changes: &[Change],
    context: &Context<'_>,
) -> Result<BTreeSet<Uuid>, ApiError> {
    Ok(verify_plans_with_fees(
        source,
        account,
        expected,
        &BTreeMap::new(),
        changes,
        context,
    )?
    .installments)
}

pub(super) struct VerifiedPlans {
    pub installments: BTreeSet<Uuid>,
    pub fees: BTreeSet<Uuid>,
}

pub(super) fn verify_plans_with_fees(
    source: &Source,
    account: Uuid,
    expected: &BTreeMap<NaiveDate, Decimal>,
    expected_fees: &BTreeMap<NaiveDate, Decimal>,
    changes: &[Change],
    context: &Context<'_>,
) -> Result<VerifiedPlans, ApiError> {
    let mut actual = BTreeMap::<NaiveDate, Decimal>::new();
    let mut actual_fees = BTreeMap::<NaiveDate, Decimal>::new();
    let mut ids = BTreeSet::new();
    let mut fees = BTreeSet::new();
    for row in &source.linked_plans {
        if row.due_on <= context.date {
            if row.matched_at_fact != row.amount.abs() || row.matched_total != row.matched_at_fact {
                return Err(invalid(
                    "У кредита есть неисполненные или несверенные прошлые платежи.",
                ));
            }
            continue;
        }
        if !row.matched_total.is_zero()
            || row.account_id != account
            || !row.amount.is_sign_negative()
        {
            return Err(invalid(
                "Нужен полностью неисполненный автоматический график на выбранном счёте.",
            ));
        }
        let plan = context
            .plans
            .iter()
            .find(|plan| plan.id == row.id)
            .ok_or_else(|| invalid("Платёж кредита не входит в денежный контур."))?;
        if plan.amount != row.amount
            || plan.remaining != row.amount.abs()
            || plan.due_on != row.due_on
            || plan.account_id != account
            || plan.currency != source.value.currency
        {
            return Err(invalid(
                "Исходный план кредита расходится с денежным прогнозом.",
            ));
        }
        // Generated repayments and separately linked owner-paid fees
        // must reconcile independently, even on the same calendar date.
        let (target_ids, target_amounts) = if row.generated {
            (&mut ids, &mut actual)
        } else {
            (&mut fees, &mut actual_fees)
        };
        if !target_ids.insert(row.id) {
            return Err(ApiError::Internal);
        }
        *target_amounts.entry(row.due_on).or_default() += row.amount;
    }
    if &actual != expected {
        return Err(invalid(
            "Сначала сформируйте и проверьте автоматический график кредита.",
        ));
    }
    if &actual_fees != expected_fees || !ids.is_disjoint(&fees) {
        return Err(invalid(
            "Отдельные связанные комиссии должны точно совпадать с допущениями CFIN.",
        ));
    }
    if changes.iter().any(|change| match change {
        Change::ReplacePlan { plan_id, .. } | Change::OmitPlan { plan_id } => {
            ids.contains(plan_id) || fees.contains(plan_id)
        }
        _ => false,
    }) {
        return Err(invalid(
            "Не изменяйте вручную планы кредита, пересчитанного в сценарии.",
        ));
    }
    Ok(VerifiedPlans {
        installments: ids,
        fees,
    })
}

fn preserves_past(
    baseline: &DatedLoanSchedule,
    alternative: &DatedLoanSchedule,
    date: NaiveDate,
) -> bool {
    baseline
        .payments
        .iter()
        .filter(|row| row.payment.date <= date)
        .eq(alternative
            .payments
            .iter()
            .filter(|row| row.payment.date <= date))
        && baseline
            .prepayments
            .iter()
            .filter(|row| row.allocation.date <= date)
            .eq(alternative
                .prepayments
                .iter()
                .filter(|row| row.allocation.date <= date))
}

pub(super) fn apply(
    source: &Source,
    rate_changes: &[LoanRateChange],
    prepayments: &[ScheduledLoanPrepayment],
    changes: &[Change],
    context: &Context<'_>,
    plans: &mut Vec<Plan>,
    used: &mut BTreeSet<Uuid>,
) -> Result<Effect, ApiError> {
    if !matches!(source.kind.as_str(), "loan" | "mortgage")
        || source.future_actuals
        || rate_changes.len() > 100
        || prepayments.len() > 100
        || (rate_changes.is_empty() && prepayments.is_empty())
    {
        return Err(invalid("Проверьте изменения существующего кредита."));
    }
    let currency = source.value.currency;
    let account = source
        .binding_account
        .ok_or_else(|| invalid("У кредита нет привязанного денежного счёта."))?;
    if account_currency(context, account)? != currency {
        return Err(invalid("Валюта счёта кредита не совпадает с остатком."));
    }
    let settings = source.settings.as_ref().ok_or(ApiError::Internal)?;
    if settings["terms"]["prepayments"]
        .as_array()
        .is_some_and(|events| {
            events.iter().any(|event| {
                event["status"] == "recorded"
                    && serde_json::from_value::<NaiveDate>(event["date"].clone())
                        .is_ok_and(|date| date > context.date)
            })
        })
    {
        return Err(invalid(
            "После даты факта уже есть записанные досрочные платежи.",
        ));
    }
    let terms = crate::cabinet::objects::calculations::scenario_loan(settings, context.date)?;
    let opening = schedule(terms.clone(), context.date)?;
    if opening.outstanding_principal != source.value || source.value.amount.is_zero() {
        return Err(invalid(
            "Оценка основного долга на дату факта не совпадает с расчётным остатком.",
        ));
    }
    if opening
        .payments
        .iter()
        .any(|row| (row.payment.date <= context.date) != (row.accrual_through <= context.date))
    {
        return Err(invalid(
            "Дата факта находится между отсечкой процентов и списанием платежа.",
        ));
    }
    let baseline = schedule(terms.clone(), context.through)?;
    let expected = cash(&baseline, context);
    let replaced = verify_plans(source, account, &expected, changes, context)?;

    let mut amended = terms;
    for change in rate_changes {
        future(change.effective_on, context)?;
        amended.rate_changes.push(*change);
    }
    for event in prepayments {
        future(event.date, context)?;
        check_amount(event.amount, currency)?;
        amended.prepayments.push(*event);
    }
    let alternative_opening = schedule(amended.clone(), context.date)?;
    if alternative_opening.outstanding_principal != opening.outstanding_principal
        || alternative_opening.accrued_interest != opening.accrued_interest
        || !preserves_past(&opening, &alternative_opening, context.date)
    {
        return Err(invalid("Изменение затрагивает расчёт до даты факта."));
    }
    let alternative = schedule(amended, context.through)?;
    if alternative
        .prepayments
        .iter()
        .any(|row| row.allocation.date > context.date && !row.allocation.excess.amount.is_zero())
    {
        return Err(invalid(
            "Досрочный взнос превышает оставшуюся задолженность.",
        ));
    }
    let next = cash(&alternative, context);
    plans.retain(|plan| !replaced.contains(&plan.id));
    for (&date, &amount) in &next {
        plans.push(generated(
            source,
            account,
            date,
            amount,
            "изменённый график",
            used,
        )?);
    }
    let base_cash: Decimal = expected.values().sum();
    let next_cash: Decimal = next.values().sum();
    let base_debt = baseline.outstanding_principal.amount + baseline.accrued_interest.amount;
    let next_debt = alternative.outstanding_principal.amount + alternative.accrued_interest.amount;
    let money = |amount| Money::new(amount, currency);
    Ok(Effect {
        cash: next_cash - base_cash,
        assets: Decimal::ZERO,
        debt: next_debt - base_debt,
        detail: json!({"kind":"loan","opening_principal":opening.outstanding_principal,
            "opening_accrued_interest":opening.accrued_interest,
            "baseline_cash":money(base_cash),"alternative_cash":money(next_cash),
            "baseline_principal":baseline.outstanding_principal,
            "baseline_accrued_interest":baseline.accrued_interest,
            "alternative_principal":alternative.outstanding_principal,
            "alternative_accrued_interest":alternative.accrued_interest,
            "replaced_plan_ids":replaced,"baseline_schedule":baseline,
            "alternative_schedule":alternative}),
    })
}
