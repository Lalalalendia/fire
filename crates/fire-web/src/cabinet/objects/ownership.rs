use std::collections::BTreeSet;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth};
use super::people;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/people",
            get(people::list).post(people::create),
        )
        .route("/api/v1/cabinet/people/{id}", post(people::change))
        .route("/api/v1/cabinet/objects/{id}/ownership", post(change))
}

#[derive(Clone, Deserialize)]
struct Share {
    person_id: Uuid,
    share_bps: i32,
}

#[derive(Deserialize)]
pub(super) struct Assignment {
    revision: i64,
    effective_on: NaiveDate,
    contract_person_id: Uuid,
    flow_person_id: Uuid,
    shares: Vec<Share>,
}

impl Assignment {
    fn validate(&self) -> Result<(), ApiError> {
        let ids: BTreeSet<_> = self.shares.iter().map(|share| share.person_id).collect();
        let sum: i64 = self
            .shares
            .iter()
            .map(|share| i64::from(share.share_bps))
            .sum();
        if self.shares.is_empty()
            || self.shares.len() > 100
            || ids.len() != self.shares.len()
            || self
                .shares
                .iter()
                .any(|share| !(1..=10_000).contains(&share.share_bps))
            || sum != 10_000
        {
            return Err(ApiError::Bad(
                "Укажите разные имена и положительные доли, в сумме ровно 100%.".into(),
            ));
        }
        Ok(())
    }
}

pub(super) async fn initial(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
) -> Result<(), ApiError> {
    initial_for(conn, owner, id, owner).await
}

pub(super) async fn initial_for(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
    person: Uuid,
) -> Result<(), ApiError> {
    people::require_active(&mut *conn, owner, person).await?;
    sqlx::query(
        "INSERT INTO financial_ownership_sets
         (profile_id,object_id,revision,effective_on,contract_person_id,flow_person_id)
         VALUES ($1,$2,1,DATE '1900-01-01',$3,$3)",
    )
    .bind(owner)
    .bind(id)
    .bind(person)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO financial_object_shares
         (profile_id,object_id,ownership_revision,person_id,share_bps)
         VALUES ($1,$2,1,$3,10000)",
    )
    .bind(owner)
    .bind(id)
    .bind(person)
    .execute(conn)
    .await?;
    Ok(())
}

pub(super) async fn change(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Assignment>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    request.validate()?;
    let mut tx = cabinet.pool.begin().await?;
    let row: Option<(i64, bool)> = sqlx::query_as(
        "SELECT revision,archived FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (revision, archived) = row.ok_or(ApiError::NotFound)?;
    let linked: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_margin_links WHERE profile_id=$1 AND margin_id=$2)",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if linked {
        return Err(ApiError::Bad(
            "Маржинальная задолженность наследует принадлежность портфеля.".into(),
        ));
    }
    if revision != request.revision || archived {
        return Err(ApiError::Conflict);
    }
    let latest = sqlx::query_scalar::<_, NaiveDate>(
        "SELECT effective_on FROM financial_ownership_sets
         WHERE profile_id=$1 AND object_id=$2 ORDER BY effective_on DESC LIMIT 1",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if request.effective_on < latest {
        return Err(ApiError::Bad(
            "Новая дата принадлежности не может предшествовать последнему распределению.".into(),
        ));
    }
    let mut ids: BTreeSet<_> = request.shares.iter().map(|share| share.person_id).collect();
    ids.insert(request.contract_person_id);
    ids.insert(request.flow_person_id);
    for person in ids {
        people::require_active(&mut tx, owner, person).await?;
    }
    let next = sqlx::query_scalar::<_, i64>(
        "UPDATE financial_objects SET revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO financial_ownership_sets
         (profile_id,object_id,revision,effective_on,contract_person_id,flow_person_id)
         VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(owner)
    .bind(id)
    .bind(next)
    .bind(request.effective_on)
    .bind(request.contract_person_id)
    .bind(request.flow_person_id)
    .execute(&mut *tx)
    .await?;
    for share in request.shares {
        sqlx::query(
            "INSERT INTO financial_object_shares
             (profile_id,object_id,ownership_revision,person_id,share_bps)
             VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(owner)
        .bind(id)
        .bind(next)
        .bind(share.person_id)
        .bind(share.share_bps)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":next})))
}

pub(super) async fn history(
    conn: &mut PgConnection,
    owner: Uuid,
    id: Uuid,
) -> Result<Vec<Value>, ApiError> {
    Ok(sqlx::query_scalar::<_, Value>(
        "SELECT to_jsonb(o)-'profile_id'-'object_id' || jsonb_build_object('shares',
           (SELECT jsonb_agg(jsonb_build_object('person_id',s.person_id,'share_bps',s.share_bps)
                    ORDER BY s.person_id)
            FROM financial_object_shares s WHERE s.profile_id=o.profile_id
              AND s.object_id=o.object_id AND s.ownership_revision=o.revision))
         FROM financial_ownership_sets o WHERE profile_id=$1 AND object_id=$2
         ORDER BY effective_on DESC,revision DESC",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(conn)
    .await?)
}
