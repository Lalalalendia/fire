use axum::Router;
use axum::extract::{Json, Query, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};

const PAGE_SIZE: usize = 200;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/calendar/actual", get(actual))
        .route("/api/v1/cabinet/calendar/actual/objects", get(choices))
        .route(
            "/calendar-activity.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/calendar-activity.js"),
                )
            }),
        )
}

#[derive(Deserialize)]
struct Period {
    from: NaiveDate,
    through: NaiveDate,
    person_id: Option<Uuid>,
    before_date: Option<NaiveDate>,
    before_created: Option<DateTime<Utc>>,
    before_operation: Option<Uuid>,
    before_account: Option<Uuid>,
}

#[derive(Serialize)]
struct PageCursor {
    before_date: NaiveDate,
    before_created: DateTime<Utc>,
    before_operation: Uuid,
    before_account: Uuid,
}

async fn actual(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(period): Query<Period>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    if !(0..=365).contains(&(period.through - period.from).num_days())
        || period.through > Utc::now().date_naive()
    {
        return Err(ApiError::Bad(
            "Выберите прошедший период до 366 дней.".into(),
        ));
    }
    match (
        period.before_date,
        period.before_created,
        period.before_operation,
        period.before_account,
    ) {
        (None, None, None, None) => {}
        (Some(date), Some(_), Some(_), Some(_))
            if (period.from..=period.through).contains(&date) => {}
        _ => return Err(ApiError::Bad("Неверная граница страницы операций.".into())),
    }
    if let Some(person) = period.person_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM financial_people WHERE profile_id=$1 AND id=$2)",
        )
        .bind(owner)
        .bind(person)
        .fetch_one(&cabinet.pool)
        .await?;
        if !exists {
            return Err(ApiError::NotFound);
        }
    }
    let mut rows = sqlx::query_as::<_, (Value, NaiveDate, DateTime<Utc>, Uuid, Uuid)>(
        "SELECT jsonb_build_object('id',op.id,'date',op.happened_on,'label',op.label,
            'account_id',a.id,'account_label',a.label,'person_id',coalesce(a.person_id,a.profile_id),
            'amount',e.amount::text,'currency',e.currency,
            'object_id',m.object_id,'object_label',o.label,'revision',m.revision,
            'transfer',EXISTS(SELECT 1 FROM ledger_entries x
                JOIN ledger_accounts xa ON xa.profile_id=x.profile_id AND xa.id=x.account_id
                WHERE x.profile_id=op.profile_id AND x.operation_id=op.id
                  AND xa.kind='cash' AND (x.amount<0) <> (e.amount<0)),
            'editable',o.id IS NOT NULL AND NOT o.archived
                AND NOT EXISTS(SELECT 1 FROM plan_matches p WHERE p.profile_id=op.profile_id AND p.operation_id=op.id)
                AND NOT EXISTS(SELECT 1 FROM portfolio_ledger_links p WHERE p.profile_id=op.profile_id AND p.operation_id=op.id)
                AND NOT EXISTS(SELECT 1 FROM savings_interest_links s WHERE s.profile_id=op.profile_id AND s.operation_id=op.id)),
            op.happened_on,op.created_at,op.id,a.id
         FROM ledger_operations op
         JOIN ledger_entries e ON e.profile_id=op.profile_id AND e.operation_id=op.id
         JOIN ledger_accounts a ON a.profile_id=e.profile_id AND a.id=e.account_id
         LEFT JOIN financial_object_actuals m
           ON m.profile_id=e.profile_id AND m.operation_id=e.operation_id AND m.cash_account_id=e.account_id
         LEFT JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
         WHERE op.profile_id=$1 AND op.happened_on BETWEEN $2 AND $3
           AND a.kind='cash' AND ($4::uuid IS NULL OR coalesce(a.person_id,a.profile_id)=$4)
           AND ($5::date IS NULL OR (op.happened_on,op.created_at,op.id,a.id)<($5,$6,$7,$8))
         ORDER BY op.happened_on DESC,op.created_at DESC,op.id DESC,a.id DESC LIMIT $9",
    )
    .bind(owner)
    .bind(period.from)
    .bind(period.through)
    .bind(period.person_id)
    .bind(period.before_date)
    .bind(period.before_created)
    .bind(period.before_operation)
    .bind(period.before_account)
    .bind(PAGE_SIZE as i64 + 1)
    .fetch_all(&cabinet.pool)
    .await?;
    let truncated = rows.len() > PAGE_SIZE;
    rows.truncate(PAGE_SIZE);
    let next_cursor = rows.last().filter(|_| truncated).map(|row| PageCursor {
        before_date: row.1,
        before_created: row.2,
        before_operation: row.3,
        before_account: row.4,
    });
    let rows = rows.into_iter().map(|row| row.0).collect::<Vec<_>>();
    Ok(Json(
        json!({"rows":rows,"truncated":truncated,"next_cursor":next_cursor}),
    ))
}

async fn choices(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',id,'label',label,'kind',kind) FROM financial_objects
         WHERE profile_id=$1 AND NOT archived AND kind IN ('income','expense','property','other')
         ORDER BY label,id",
    )
    .bind(owner)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}
