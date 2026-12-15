use std::collections::BTreeSet;

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as SqlJson};
use uuid::Uuid;

use crate::cabinet::{auth, label};

use super::{ApiError, Cabinet, Group, Member, Role, exposures, invalid};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    id: Uuid,
    group_revision: i64,
    situation_revision: i64,
    label: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    archived: bool,
    members: Vec<Member>,
    #[serde(default)]
    exposures: Vec<exposures::Exposure>,
}

#[derive(Deserialize)]
pub(super) struct Selected {
    revision: Option<i64>,
}

pub(super) async fn load(
    conn: &mut PgConnection,
    profile: Uuid,
    situation: Uuid,
    id: Uuid,
    revision: Option<i64>,
) -> Result<Group, ApiError> {
    let group: SqlJson<Group> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',g.id,'revision',g.revision,
            'situation_revision',g.situation_revision,'label',g.label,
            'description',g.description,'archived',g.archived,
            'members',coalesce((SELECT jsonb_agg(jsonb_build_object(
                'object_id',m.object_id,'role',m.role,'fees',m.fees,
                'fees_complete',m.fees_complete) ORDER BY m.role,m.object_id)
                FROM financial_funding_group_members m
                WHERE m.profile_id=g.profile_id AND m.situation_id=g.situation_id
                  AND m.group_id=g.id AND m.group_revision=g.revision),'[]'::jsonb),
            'exposures',coalesce((SELECT jsonb_agg(jsonb_build_object('kind',e.member_kind,'id',e.member_id)
                ORDER BY e.member_kind,e.member_id) FROM financial_funding_group_exposures e
                WHERE e.profile_id=g.profile_id AND e.situation_id=g.situation_id
                  AND e.group_id=g.id AND e.group_revision=g.revision),'[]'::jsonb))
         FROM financial_funding_group_versions g
         WHERE g.profile_id=$1 AND g.situation_id=$2 AND g.id=$3
           AND ($4::bigint IS NULL OR g.revision=$4)
         ORDER BY g.revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(situation)
    .bind(id)
    .bind(revision)
    .fetch_optional(conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(group.0)
}

fn validate(input: &Save) -> Result<(), ApiError> {
    let contracts = input
        .members
        .iter()
        .filter(|row| row.role == Role::Contract)
        .count();
    let mut ids = BTreeSet::new();
    if input.id.is_nil()
        || !(0..32).contains(&input.group_revision)
        || !(1..=32).contains(&contracts.saturating_add(input.exposures.len()))
        || input.members.len() - contracts > 32
        || input.description.chars().count() > 2000
        || input.members.iter().any(|row| {
            !ids.insert(row.object_id)
                || row.fees.len() > 128
                || (row.role == Role::Asset && (!row.fees.is_empty() || row.fees_complete))
                || row.fees.iter().any(|fee| {
                    fee.amount.amount <= Decimal::ZERO
                        || fee.amount.amount > Decimal::from(1_000_000_000_000_u64)
                        || fee.amount.amount.normalize().scale() > 2
                })
        })
        || !exposures::unique(&input.exposures, &ids)
    {
        return Err(invalid(
            "Проверьте состав группы, версии и допущения по комиссиям.",
        ));
    }
    Ok(())
}

pub(super) async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(situation): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let title = label(&input.label)?;
    validate(&input)?;
    let mut tx = cabinet.pool.begin().await?;
    let latest: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_situations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(situation)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if latest != input.situation_revision {
        return Err(ApiError::Conflict);
    }
    let stored: i64 = sqlx::query_scalar(
        "SELECT coalesce(max(revision),0) FROM financial_funding_group_versions
         WHERE profile_id=$1 AND situation_id=$2 AND id=$3",
    )
    .bind(profile)
    .bind(situation)
    .bind(input.id)
    .fetch_one(&mut *tx)
    .await?;
    if stored != input.group_revision {
        return Err(ApiError::Conflict);
    }
    let (groups, versions): (i64, i64) = sqlx::query_as(
        "SELECT count(DISTINCT id),count(*) FROM financial_funding_group_versions
         WHERE profile_id=$1 AND situation_id=$2",
    )
    .bind(profile)
    .bind(situation)
    .fetch_one(&mut *tx)
    .await?;
    if (stored == 0 && groups >= 32) || versions >= 128 {
        return Err(invalid("Достигнут лимит групп финансирования."));
    }
    // Validate the entire requested composition before inserting any version.
    let matched: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jsonb_to_recordset($4::jsonb) r(object_id uuid,role text,fees jsonb)
         JOIN financial_situation_members m ON m.profile_id=$1 AND m.situation_id=$2
           AND m.revision=$3 AND m.kind='object' AND m.object_id=r.object_id
         JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
         WHERE (r.role='contract' AND o.kind IN ('loan','mortgage')
            AND o.settings->>'type'='dated_loan'
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r.fees) fee
                WHERE fee->'amount'->>'currency' IS DISTINCT FROM o.settings->'terms'->'principal'->>'currency'
                  OR (fee->>'date')::date < (o.settings->'terms'->>'issued_on')::date
                  OR (fee->>'date')::date - (o.settings->'terms'->>'issued_on')::date > 18300)
            AND NOT EXISTS(SELECT 1 FROM distributed_loan_contracts d
                WHERE d.profile_id=$1 AND d.bank_object_id=o.id))
         OR (r.role='asset' AND o.kind IN ('property','portfolio'))",
    )
    .bind(profile)
    .bind(situation)
    .bind(latest)
    .bind(SqlJson(&input.members))
    .fetch_one(&mut *tx)
    .await?;
    if matched != input.members.len() as i64 {
        return Err(invalid(
            "Выберите датированные кредиты и активы из состава ситуации.",
        ));
    }
    exposures::validate(&mut tx, profile, situation, latest, &input.exposures).await?;
    let revision = stored + 1;
    sqlx::query(
        "INSERT INTO financial_funding_group_versions
         (profile_id,situation_id,id,revision,situation_revision,label,description,archived)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    )
    .bind(profile)
    .bind(situation)
    .bind(input.id)
    .bind(revision)
    .bind(latest)
    .bind(title)
    .bind(input.description.trim())
    .bind(input.archived)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO financial_funding_group_members
         (profile_id,situation_id,group_id,group_revision,situation_revision,object_id,role,fees,fees_complete)
         SELECT $1,$2,$3,$4,$5,m.object_id,m.role,m.fees,m.fees_complete
         FROM jsonb_to_recordset($6::jsonb) AS
           m(object_id uuid,role text,fees jsonb,fees_complete boolean)",
    )
    .bind(profile)
    .bind(situation)
    .bind(input.id)
    .bind(revision)
    .bind(latest)
    .bind(SqlJson(&input.members))
    .execute(&mut *tx)
    .await?;
    exposures::insert(
        &mut tx,
        profile,
        situation,
        input.id,
        revision,
        latest,
        &input.exposures,
    )
    .await?;
    let group = load(&mut tx, profile, situation, input.id, Some(revision)).await?;
    tx.commit().await?;
    Ok(Json(
        serde_json::to_value(group).map_err(|_| ApiError::Internal)?,
    ))
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(situation): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let rows: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('current_situation_revision',s.revision,'groups',coalesce((
            SELECT jsonb_agg(to_jsonb(g) ORDER BY g.id) FROM (
                SELECT DISTINCT ON (id) id,revision,situation_revision,label,description,archived
                FROM financial_funding_group_versions
                WHERE profile_id=s.profile_id AND situation_id=s.id
                ORDER BY id,revision DESC
            ) g),'[]'::jsonb))
         FROM financial_situations s WHERE s.profile_id=$1 AND s.id=$2",
    )
    .bind(profile)
    .bind(situation)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(rows))
}

pub(super) async fn get(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, id)): Path<(Uuid, Uuid)>,
    Query(query): Query<Selected>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut conn = cabinet.pool.acquire().await?;
    let group = load(&mut conn, profile, situation, id, query.revision).await?;
    Ok(Json(
        serde_json::to_value(group).map_err(|_| ApiError::Internal)?,
    ))
}

pub(super) async fn history(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let profile = auth::profile(&cabinet, &headers).await?;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('revision',revision,'situation_revision',situation_revision,
            'label',label,'archived',archived,'created_at',created_at)
         FROM financial_funding_group_versions
         WHERE profile_id=$1 AND situation_id=$2 AND id=$3 ORDER BY revision DESC",
    )
    .bind(profile)
    .bind(situation)
    .bind(id)
    .fetch_all(&cabinet.pool)
    .await?;
    if rows.is_empty() {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"id":id,"revisions":rows})))
}
