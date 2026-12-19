use std::collections::BTreeMap;

use chrono::NaiveDate;
use fire_core::{DatedLoanTerms, Money, dated_loan_schedule};
use rust_decimal::Decimal;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::super::ApiError;

fn bad() -> ApiError {
    ApiError::Bad(
        "Прошлые платежи кредита должны полностью совпадать с автоматическим графиком и быть сверены на даты списания. Обновите подтверждённый остаток договора или завершите сверку."
            .into(),
    )
}

pub(super) async fn verify(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
    settings: &Value,
    loan: &DatedLoanTerms,
    as_of: NaiveDate,
) -> Result<(Money, Money, usize), ApiError> {
    let events = settings["terms"]["prepayments"].as_array();
    for (index, event) in loan.prepayments.iter().enumerate() {
        let recorded = events
            .and_then(|rows| rows.get(index))
            .and_then(|row| row["status"].as_str())
            == Some("recorded");
        if !recorded || event.date > as_of {
            return Err(ApiError::Bad(
                "Отдельные досрочные взносы должны быть внесены и подтверждены до даты сценария. Будущие взносы задаются стратегией."
                    .into(),
            ));
        }
    }
    let schedule =
        dated_loan_schedule(loan.clone()).map_err(|error| ApiError::Bad(error.to_string()))?;
    let mut expected = BTreeMap::<NaiveDate, Decimal>::new();
    for row in schedule
        .payments
        .iter()
        .filter(|row| row.payment.date <= as_of)
    {
        *expected.entry(row.payment.date).or_default() += row.payment.payment.amount;
    }
    for row in schedule
        .prepayments
        .iter()
        .filter(|row| row.allocation.date <= as_of)
    {
        let p = &row.allocation;
        *expected.entry(p.date).or_default() += p.amount.amount - p.excess.amount;
    }
    expected.retain(|_, amount| !amount.is_zero());
    let rows: Vec<(NaiveDate, Decimal, bool, Decimal, Decimal)> = sqlx::query_as(
        "SELECT p.due_on,p.amount,m.generated,
            coalesce(sum(x.amount) FILTER (WHERE op.happened_on=p.due_on),0),
            coalesce(sum(x.amount),0)
         FROM financial_object_plans m
         JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
         LEFT JOIN plan_matches x ON x.profile_id=p.profile_id AND x.plan_id=p.id
         LEFT JOIN ledger_operations op ON op.profile_id=x.profile_id AND op.id=x.operation_id
         WHERE m.profile_id=$1 AND m.object_id=$2 AND p.due_on<=$3
         GROUP BY p.id,p.due_on,p.amount,m.generated ORDER BY p.due_on,p.id",
    )
    .bind(owner)
    .bind(id)
    .bind(as_of)
    .fetch_all(&mut *conn)
    .await?;
    let mut actual = BTreeMap::<NaiveDate, Decimal>::new();
    for (date, amount, generated, matched_on_date, matched) in rows {
        if !generated || amount >= Decimal::ZERO || -amount != matched || matched != matched_on_date
        {
            return Err(bad());
        }
        *actual.entry(date).or_default() -= amount;
    }
    if expected != actual {
        return Err(bad());
    }
    let ambiguous: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_object_plans m
         JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
         WHERE m.profile_id=$1 AND m.object_id=$2 AND p.due_on>$3
           AND (NOT m.generated OR EXISTS(SELECT 1 FROM plan_matches x
               WHERE x.profile_id=p.profile_id AND x.plan_id=p.id)))",
    )
    .bind(owner)
    .bind(id)
    .bind(as_of)
    .fetch_one(&mut *conn)
    .await?;
    if ambiguous {
        return Err(ApiError::Bad(
            "Будущие ручные или уже сверенные платежи кредита нельзя автоматически заменить сценарием."
                .into(),
        ));
    }
    Ok((
        schedule.outstanding_principal,
        schedule.accrued_interest,
        expected.len(),
    ))
}
