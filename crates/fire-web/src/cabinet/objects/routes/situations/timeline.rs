use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct Range {
    revision: i64,
    from: NaiveDate,
    through: NaiveDate,
    category: Option<String>,
    after_date: Option<NaiveDate>,
    after_key: Option<String>,
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Query(range): Query<Range>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    if !(0..=3660).contains(&(range.through - range.from).num_days())
        || range.after_date.is_some() != range.after_key.is_some()
        || range
            .after_date
            .is_some_and(|date| !(range.from..=range.through).contains(&date))
        || range
            .after_key
            .as_ref()
            .is_some_and(|key| key.is_empty() || key.len() > 512 || key.contains('\0'))
        || range.category.as_deref().is_some_and(|value| {
            !matches!(
                value,
                "ledger"
                    | "recorded"
                    | "planned"
                    | "snapshot"
                    | "contract"
                    | "structure"
                    | "evidence"
            )
        })
    {
        return Err(ApiError::Bad(
            "Проверьте период и фильтр хронологии.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let current: i64 = sqlx::query_scalar(
        "SELECT s.revision FROM financial_situations s
         JOIN financial_situation_revisions r
           ON r.profile_id=s.profile_id AND r.situation_id=s.id AND r.revision=$3
         WHERE s.profile_id=$1 AND s.id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(range.revision)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    let mut rows: Vec<Value> = sqlx::query_scalar(include_str!("timeline.sql"))
        .bind(profile)
        .bind(id)
        .bind(range.revision)
        .bind(range.from)
        .bind(range.through)
        .bind(range.category.as_deref())
        .bind(range.after_date)
        .bind(range.after_key.as_deref())
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last()
            .map(|row| json!({"date":row["date"],"key":row["key"]}))
    } else {
        None
    };
    Ok(Json(json!({
        "revision":range.revision,"current_revision":current,
        "from":range.from,"through":range.through,"category":range.category,
        "rows":rows,"next_cursor":next,"source_history":"current_sources",
        "additive":false
    })))
}
