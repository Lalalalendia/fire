use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::{ApiError, Kind, Member};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Relation {
    Collateral,
    Finances,
    AllocatesTo,
    Repays,
    Transfer,
    Refinances,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Link {
    pub(super) id: Uuid,
    pub(super) kind: Relation,
    pub(super) from_kind: Kind,
    pub(super) from_id: Uuid,
    pub(super) to_kind: Kind,
    pub(super) to_id: Uuid,
    pub(super) valid_from: NaiveDate,
    pub(super) valid_until: Option<NaiveDate>,
    #[serde(default)]
    pub(super) note: String,
}

fn contains(member: &Member, link: &Link) -> bool {
    member.valid_from <= link.valid_from
        && member
            .valid_until
            .is_none_or(|end| link.valid_until.is_some_and(|until| until <= end))
}

fn debt(role: &str) -> bool {
    matches!(
        role,
        "loan" | "mortgage" | "margin" | "credit_card" | "installment"
    )
}

fn liquid(role: &str) -> bool {
    matches!(
        role,
        "cash" | "deposit" | "savings" | "portfolio" | "person"
    )
}

fn compatible(relation: Relation, from: &str, to: &str) -> bool {
    match relation {
        Relation::Collateral => {
            matches!(
                from,
                "property" | "portfolio" | "cash" | "deposit" | "savings"
            ) && debt(to)
        }
        Relation::Finances => {
            (debt(from) || liquid(from) || matches!(from, "income" | "other"))
                && (debt(to)
                    || liquid(to)
                    || matches!(to, "property" | "expense" | "other" | "distributed_loan"))
        }
        Relation::AllocatesTo => from == "distributed_loan" && to == "person",
        Relation::Repays => {
            (liquid(from) || matches!(from, "income" | "distributed_loan" | "other"))
                && (debt(to) || to == "distributed_loan")
        }
        Relation::Transfer => liquid(from) && liquid(to),
        Relation::Refinances => debt(from) && debt(to),
    }
}

pub(super) async fn previous(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    id: Uuid,
    revision: i64,
) -> Result<Vec<Link>, ApiError> {
    let Json(links): Json<Vec<Link>> = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(to_jsonb(l)-'profile_id'-'situation_id'-'revision'
                ORDER BY l.id),'[]'::jsonb)
         FROM financial_situation_links l
         WHERE profile_id=$1 AND situation_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_one(&mut **tx)
    .await?;
    Ok(links)
}

pub(super) async fn insert(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    id: Uuid,
    revision: i64,
    members: &[Member],
    links: &[Link],
) -> Result<(), ApiError> {
    if links.is_empty() {
        return Ok(());
    }
    if links.len() > 256 {
        return Err(ApiError::Bad("Не более 256 связей.".into()));
    }
    let members: BTreeMap<_, _> = members
        .iter()
        .map(|member| ((member.kind, member.id), member))
        .collect();
    let mut ids = BTreeSet::new();
    let mut tuples = BTreeSet::new();
    for link in links {
        let from = (link.from_kind, link.from_id);
        let to = (link.to_kind, link.to_id);
        if from == to
            || !ids.insert(link.id)
            || !tuples.insert((link.kind, from, to))
            || link.note.chars().count() > 500
            || link.valid_until.is_some_and(|end| end <= link.valid_from)
        {
            return Err(ApiError::Bad("Некорректная или повторная связь.".into()));
        }
        if !members
            .get(&from)
            .is_some_and(|member| contains(member, link))
            || !members
                .get(&to)
                .is_some_and(|member| contains(member, link))
        {
            return Err(ApiError::Bad(
                "Связь должна действовать в пределах участия обеих записей.".into(),
            ));
        }
    }

    // Existing membership foreign keys have already verified profile ownership.
    let rows: Vec<(String, Uuid, String)> = sqlx::query_as(
        "SELECT m.kind,m.member_id,coalesce(o.kind,m.kind)
         FROM financial_situation_members m LEFT JOIN financial_objects o
           ON o.profile_id=m.profile_id AND o.id=m.object_id
         WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_all(&mut **tx)
    .await?;
    let roles: BTreeMap<_, _> = rows
        .iter()
        .map(|(kind, id, role)| ((kind.as_str(), *id), role.as_str()))
        .collect();
    let participants: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT d.loan_id,d.person_id FROM distributed_loan_people d
         JOIN financial_situation_members m ON m.profile_id=d.profile_id
           AND m.distributed_loan_id=d.loan_id
         WHERE m.profile_id=$1 AND m.situation_id=$2 AND m.revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_all(&mut **tx)
    .await?;
    let participants: BTreeSet<_> = participants.into_iter().collect();
    for link in links {
        let from = roles
            .get(&(link.from_kind.name(), link.from_id))
            .ok_or(ApiError::Internal)?;
        let to = roles
            .get(&(link.to_kind.name(), link.to_id))
            .ok_or(ApiError::Internal)?;
        if !compatible(link.kind, from, to)
            || (link.kind == Relation::AllocatesTo
                && !participants.contains(&(link.from_id, link.to_id)))
        {
            return Err(ApiError::Bad(
                "Тип связи не подходит выбранным записям.".into(),
            ));
        }
    }

    sqlx::query(
        "INSERT INTO financial_situation_links
         (profile_id,situation_id,revision,id,kind,from_kind,from_id,to_kind,to_id,
          valid_from,valid_until,note)
         SELECT $1,$2,$3,l.id,l.kind,l.from_kind,l.from_id,l.to_kind,l.to_id,
                l.valid_from,l.valid_until,l.note
         FROM jsonb_to_recordset($4::jsonb) AS l(
            id uuid,kind text,from_kind text,from_id uuid,to_kind text,to_id uuid,
            valid_from date,valid_until date,note text)",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .bind(Json(links))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Relation, compatible};

    #[test]
    fn directed_roles_do_not_treat_every_record_as_money() {
        assert!(compatible(Relation::Collateral, "portfolio", "margin"));
        assert!(!compatible(Relation::Collateral, "margin", "portfolio"));
        assert!(compatible(
            Relation::Finances,
            "mortgage",
            "distributed_loan"
        ));
        assert!(compatible(
            Relation::AllocatesTo,
            "distributed_loan",
            "person"
        ));
        assert!(!compatible(Relation::AllocatesTo, "loan", "person"));
        assert!(compatible(Relation::Repays, "person", "distributed_loan"));
        assert!(!compatible(Relation::Repays, "property", "loan"));
        assert!(compatible(Relation::Transfer, "cash", "portfolio"));
        assert!(!compatible(Relation::Transfer, "loan", "loan"));
        assert!(compatible(Relation::Refinances, "loan", "mortgage"));
    }
}
