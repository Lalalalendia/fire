use axum::Router;
use axum::extract::{Json, Query, State};
use axum::http::HeaderMap;
use axum::routing::get;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, Kind, auth, workspace};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/situation-catalog", get(list))
        .merge(workspace::routes())
}

#[derive(Deserialize)]
pub(super) struct Page {
    kind: Kind,
    after: Option<Uuid>,
}

/// Unlike the top-level object list, the catalog includes nested margins.
/// It reads metadata only; linked products are never copied.
pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(c) FROM (
            SELECT o.id,o.label,o.kind AS object_kind,o.archived AS source_archived,
                o.revision AS source_revision,NULL::uuid AS bank_object_id,
                m.portfolio_object_id,o.mortgage_purpose,o.settings IS NOT NULL AS configured,
                NULL::boolean AS is_self,
                EXISTS(SELECT 1 FROM distributed_loan_contracts d
                       WHERE d.profile_id=o.profile_id AND d.bank_object_id=o.id) AS distributed_bank_used
            FROM financial_objects o LEFT JOIN financial_margin_links m
              ON m.profile_id=o.profile_id AND m.margin_id=o.id
            WHERE $2='object' AND o.profile_id=$1 AND ($3::uuid IS NULL OR o.id>$3)
            UNION ALL
            SELECT p.id,p.label,NULL,p.archived,NULL,NULL,NULL,NULL,NULL,p.id=p.profile_id,NULL
            FROM financial_people p
            WHERE $2='person' AND p.profile_id=$1 AND ($3::uuid IS NULL OR p.id>$3)
            UNION ALL
            SELECT d.id,d.label,NULL,false,d.revision,d.bank_object_id,NULL,NULL,NULL,NULL,NULL
            FROM distributed_loans d
            WHERE $2='distributed_loan' AND d.profile_id=$1 AND ($3::uuid IS NULL OR d.id>$3)
         ) c ORDER BY c.id LIMIT 101",
    )
    .bind(profile)
    .bind(page.kind.name())
    .bind(page.after)
    .fetch_all(&cabinet.pool)
    .await?;
    let next = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"rows":rows,"next_cursor":next})))
}
