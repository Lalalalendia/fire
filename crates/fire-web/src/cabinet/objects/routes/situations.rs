mod balance;
mod catalog;
mod funding;
mod links;
mod read;
mod timeline;
mod workspace;

use std::collections::BTreeSet;

use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::super::super::{ApiError, Cabinet, auth, label};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Object,
    Person,
    DistributedLoan,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Object => "object",
            Self::Person => "person",
            Self::DistributedLoan => "distributed_loan",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Member {
    kind: Kind,
    id: Uuid,
    valid_from: NaiveDate,
    valid_until: Option<NaiveDate>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    label: String,
    #[serde(default)]
    description: String,
    starts_on: NaiveDate,
    #[serde(default)]
    archived: bool,
    members: Vec<Member>,
    links: Option<Vec<links::Link>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewSituation {
    id: Uuid,
    definition: Definition,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeSituation {
    revision: i64,
    definition: Definition,
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/situations.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../static/situations.js"),
                )
            }),
        )
        .route(
            "/situation-scenarios.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../static/situation-scenarios.js"),
                )
            }),
        )
        .route(
            "/situation-graph.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../static/situation-graph.js"),
                )
            }),
        )
        .route(
            "/situation-scenario-editors.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../static/situation-scenario-editors.js"),
                )
            }),
        )
        .route("/api/v1/cabinet/situations", get(read::list).post(create))
        .route(
            "/api/v1/cabinet/situations/{id}",
            get(read::current).post(change),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/revisions",
            get(read::history),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/revisions/{revision}",
            get(read::historical),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/timeline",
            get(timeline::list),
        )
        .merge(balance::routes())
        .merge(funding::routes())
        .merge(workspace::routes())
        .route("/api/v1/cabinet/situation-catalog", get(catalog::list))
}

fn validate(definition: &Definition) -> Result<(), ApiError> {
    label(&definition.label)?;
    if definition.description.chars().count() > 2000 || definition.members.len() > 128 {
        return Err(ApiError::Bad("Слишком большая ситуация.".into()));
    }
    let mut keys = BTreeSet::new();
    for member in &definition.members {
        if member.valid_from < definition.starts_on
            || member
                .valid_until
                .is_some_and(|end| end <= member.valid_from)
        {
            return Err(ApiError::Bad("Некорректный период участия.".into()));
        }
        if !keys.insert((member.kind, member.id)) {
            return Err(ApiError::Bad("Повтор объекта или человека.".into()));
        }
    }
    Ok(())
}

async fn insert_revision(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    id: Uuid,
    revision: i64,
    definition: &Definition,
    links: &[links::Link],
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO financial_situation_revisions
         (profile_id,situation_id,revision,label,description,starts_on,archived)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(label(&definition.label)?)
    .bind(definition.description.trim())
    .bind(definition.starts_on)
    .bind(definition.archived)
    .execute(&mut **tx)
    .await?;
    // Generated target columns enforce typed, profile-scoped foreign keys.
    // The entire revision fails if any of the selected records is foreign.
    sqlx::query(
        "INSERT INTO financial_situation_members
         (profile_id,situation_id,revision,kind,member_id,valid_from,valid_until)
         SELECT $1,$2,$3,m.kind,m.id,m.valid_from,m.valid_until
         FROM jsonb_to_recordset($4::jsonb) AS
           m(kind text,id uuid,valid_from date,valid_until date)",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(sqlx::types::Json(&definition.members))
    .execute(&mut **tx)
    .await?;
    links::insert(tx, profile, id, revision, &definition.members, links).await
}

async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewSituation>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    validate(&request.definition)?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("INSERT INTO financial_situations (profile_id,id,revision) VALUES ($1,$2,1)")
        .bind(profile)
        .bind(request.id)
        .execute(&mut *tx)
        .await?;
    insert_revision(
        &mut tx,
        profile,
        request.id,
        1,
        &request.definition,
        request.definition.links.as_deref().unwrap_or_default(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":request.id,"revision":1})))
}

async fn change(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<ChangeSituation>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    validate(&request.definition)?;
    let mut tx = cabinet.pool.begin().await?;
    let revision: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_situations
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let next = revision.checked_add(1).ok_or(ApiError::Internal)?;
    let inherited;
    let links = if let Some(links) = &request.definition.links {
        links.as_slice()
    } else {
        inherited = links::previous(&mut tx, profile, id, revision).await?;
        &inherited
    };
    insert_revision(&mut tx, profile, id, next, &request.definition, links).await?;
    sqlx::query(
        "UPDATE financial_situations SET revision=$3,updated_at=now()
         WHERE profile_id=$1 AND id=$2",
    )
    .bind(profile)
    .bind(id)
    .bind(next)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":next})))
}
