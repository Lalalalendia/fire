use chrono::NaiveDate;
use rust_decimal::Decimal;
use sqlx::PgConnection;
use uuid::Uuid;

use super::ApiError;

#[derive(sqlx::FromRow)]
pub(in crate::cabinet) struct ForecastPlan {
    pub id: Uuid,
    pub due_on: NaiveDate,
    pub account_id: Uuid,
    pub label: String,
    pub savings_interest_for: Option<Uuid>,
    pub currency: String,
    pub amount: Decimal,
    pub remaining: Decimal,
}

pub(in crate::cabinet) async fn forecast_plans(
    conn: &mut PgConnection,
    owner: Uuid,
    as_of: NaiveDate,
    through: NaiveDate,
    person: Option<Uuid>,
    accounts: Option<&[Uuid]>,
) -> Result<Vec<ForecastPlan>, ApiError> {
    let rows = sqlx::query_as(
        "SELECT p.id,p.due_on,p.account_id,p.label,a.currency,p.amount,p.savings_interest_for,
            abs(p.amount) - coalesce(sum(m.amount) FILTER (WHERE o.happened_on <= $2),0) AS remaining
         FROM planned_movements p JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
         LEFT JOIN plan_matches m ON m.profile_id=p.profile_id AND m.plan_id=p.id
         LEFT JOIN ledger_operations o ON o.profile_id=m.profile_id AND o.id=m.operation_id
         WHERE p.profile_id=$1 AND p.due_on <= $3
           AND ($4::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$4)
           AND ($5::uuid[] IS NULL OR p.account_id=ANY($5))
         GROUP BY p.profile_id,p.id,a.currency
         HAVING abs(p.amount) > coalesce(sum(m.amount) FILTER (WHERE o.happened_on <= $2),0)
             OR (p.due_on > $2 AND p.amount > 0)
         ORDER BY p.due_on,p.id LIMIT 4097",
    ).bind(owner).bind(as_of).bind(through).bind(person).bind(accounts).fetch_all(conn).await?;
    if rows.len() > 4096 {
        return Err(ApiError::Bad(
            "Слишком много планов для выбранного периода.".into(),
        ));
    }
    Ok(rows)
}
