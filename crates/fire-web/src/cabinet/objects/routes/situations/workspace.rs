//! Atomic situation-first creation and attachment. The canonical object and
//! distributed-loan validators run on the same connection as the revision.
use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::{HeaderMap, header};
use axum::routing::{get, post};
use chrono::NaiveDate;
use fire_core::{DatedLoanTerms, DistributedCashTerms, Money};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};
use uuid::Uuid;

use super::super::super::{NewObject, create_in, distributed_loans, people};
use super::{
    ApiError, Cabinet, Definition, Kind, Member, auth, insert_revision, label, links, validate,
};
use links::{Link, Relation};

#[derive(Deserialize)]
struct Request {
    revision: i64,
    action: Action,
}

#[derive(Deserialize)]
struct NewProperty {
    id: Uuid,
    label: String,
}

#[derive(Deserialize)]
struct Product {
    id: Uuid,
    kind: String,
    label: String,
    person_id: Uuid,
    valid_from: NaiveDate,
    mortgage_purpose: Option<String>,
    settings: Option<Value>,
    property_id: Option<Uuid>,
    new_property: Option<NewProperty>,
    funding_bank_id: Option<Uuid>,
}

#[derive(Deserialize)]
struct Share {
    person_id: Uuid,
    amount: Decimal,
}

#[derive(Deserialize)]
struct Distribution {
    id: Uuid,
    bank_object_id: Uuid,
    bank_revision: i64,
    label: String,
    shares: Vec<Share>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Action {
    Attach {
        kind: Kind,
        id: Uuid,
        valid_from: NaiveDate,
    },
    Person {
        label: String,
        valid_from: NaiveDate,
    },
    Product(Box<Product>),
    Distribute(Distribution),
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/situation-workspace.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../../static/situation-workspace.js"),
                )
            }),
        )
        .route("/api/v1/cabinet/situations/{id}/workspace", post(change))
}

fn bad(message: &str) -> ApiError {
    ApiError::Bad(message.into())
}

struct Draft {
    definition: Definition,
    links: Vec<Link>,
}

impl Draft {
    fn include(&mut self, kind: Kind, id: Uuid, from: NaiveDate) {
        if !self
            .definition
            .members
            .iter()
            .any(|row| row.kind == kind && row.id == id)
        {
            self.definition.members.push(Member {
                kind,
                id,
                valid_from: from.max(self.definition.starts_on),
                valid_until: None,
            });
        }
    }

    fn link(
        &mut self,
        kind: Relation,
        from: (Kind, Uuid),
        to: (Kind, Uuid),
        note: &str,
    ) -> Result<(), ApiError> {
        if self.links.iter().any(|row| {
            row.kind == kind
                && (row.from_kind, row.from_id) == from
                && (row.to_kind, row.to_id) == to
        }) {
            return Ok(());
        }
        let member = |key| {
            self.definition
                .members
                .iter()
                .find(|row| (row.kind, row.id) == key)
                .ok_or(ApiError::Internal)
        };
        let a = member(from)?;
        let b = member(to)?;
        let start = a.valid_from.max(b.valid_from);
        let end = [a.valid_until, b.valid_until].into_iter().flatten().min();
        if end.is_some_and(|end| end <= start) {
            return Err(bad(
                "Периоды участия не пересекаются. Измените состав ситуации.",
            ));
        }
        self.links.push(Link {
            id: Uuid::new_v4(),
            kind,
            from_kind: from.0,
            from_id: from.1,
            to_kind: to.0,
            to_id: to.1,
            valid_from: start,
            valid_until: end,
            note: note.into(),
        });
        Ok(())
    }
}

async fn include_owners(
    conn: &mut PgConnection,
    profile: Uuid,
    draft: &mut Draft,
    object: Uuid,
    from: NaiveDate,
) -> Result<(), ApiError> {
    // A linked margin inherits the portfolio's assignment.
    let persons: Vec<Uuid> = sqlx::query_scalar(
        "WITH assignment AS (
            SELECT * FROM financial_ownership_sets
            WHERE profile_id=$1 AND object_id=coalesce((
                SELECT portfolio_object_id FROM financial_margin_links
                WHERE profile_id=$1 AND margin_id=$2),$2)
              AND effective_on<=$3 ORDER BY effective_on DESC,revision DESC LIMIT 1
         )
         SELECT contract_person_id FROM assignment
         UNION SELECT flow_person_id FROM assignment
         UNION SELECT s.person_id FROM financial_object_shares s JOIN assignment a
           ON a.profile_id=s.profile_id AND a.object_id=s.object_id
           AND a.revision=s.ownership_revision",
    )
    .bind(profile)
    .bind(object)
    .bind(from)
    .fetch_all(conn)
    .await?;
    for person in persons {
        draft.include(Kind::Person, person, from);
    }
    Ok(())
}

async fn attach_object(
    conn: &mut PgConnection,
    profile: Uuid,
    draft: &mut Draft,
    id: Uuid,
    from: NaiveDate,
) -> Result<String, ApiError> {
    let (kind, purpose, property): (String, Option<String>, Option<Uuid>) = sqlx::query_as(
        "SELECT kind,mortgage_purpose,property_object_id FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND NOT archived FOR SHARE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    draft.include(Kind::Object, id, from);
    include_owners(conn, profile, draft, id, from).await?;
    if let Some(property) = property {
        // An archived linked property can still be part of a live contract.
        draft.include(Kind::Object, property, from);
        include_owners(conn, profile, draft, property, from).await?;
        draft.link(
            Relation::Collateral,
            (Kind::Object, property),
            (Kind::Object, id),
            "Залог из карточки кредита",
        )?;
        if purpose.as_deref() == Some("purchase") {
            draft.link(
                Relation::Finances,
                (Kind::Object, id),
                (Kind::Object, property),
                "Ипотека на покупку",
            )?;
        }
    }
    Ok(kind)
}

async fn attach_distribution(
    conn: &mut PgConnection,
    profile: Uuid,
    draft: &mut Draft,
    id: Uuid,
    from: NaiveDate,
) -> Result<(), ApiError> {
    let borrower: Uuid = sqlx::query_scalar(
        "SELECT borrower_id FROM distributed_loans WHERE profile_id=$1 AND id=$2 FOR SHARE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    draft.include(Kind::DistributedLoan, id, from);
    draft.include(Kind::Person, borrower, from);
    let contracts: Vec<(Uuid, NaiveDate, bool)> = sqlx::query_as(
        "SELECT c.bank_object_id,c.starts_on,o.archived FROM distributed_loan_contracts c
         JOIN financial_objects o ON o.profile_id=c.profile_id AND o.id=c.bank_object_id
         WHERE c.profile_id=$1 AND c.loan_id=$2 ORDER BY c.contract_index",
    )
    .bind(profile)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for (bank, start, archived) in contracts {
        let start = from.max(start);
        if archived {
            draft.include(Kind::Object, bank, start);
            include_owners(conn, profile, draft, bank, start).await?;
        } else {
            attach_object(conn, profile, draft, bank, start).await?;
        }
    }
    let participants: Vec<Uuid> = sqlx::query_scalar(
        "SELECT person_id FROM distributed_loan_people WHERE profile_id=$1 AND loan_id=$2",
    )
    .bind(profile)
    .bind(id)
    .fetch_all(conn)
    .await?;
    for person in participants {
        draft.include(Kind::Person, person, from);
        draft.link(
            Relation::AllocatesTo,
            (Kind::DistributedLoan, id),
            (Kind::Person, person),
            "Доля по распределённому кредиту",
        )?;
    }
    Ok(())
}

async fn product(
    conn: &mut PgConnection,
    profile: Uuid,
    draft: &mut Draft,
    input: Product,
) -> Result<Uuid, ApiError> {
    if input.kind == "margin"
        || (input.property_id.is_some() && input.new_property.is_some())
        || ((input.property_id.is_some() || input.new_property.is_some())
            && input.kind != "mortgage")
    {
        return Err(bad("Выберите допустимый продукт и одну недвижимость."));
    }
    let property_id = if let Some(property) = input.new_property {
        create_in(
            conn,
            profile,
            input.person_id,
            &NewObject {
                id: property.id,
                kind: "property".into(),
                label: property.label,
                mortgage_purpose: None,
            },
            None,
            None,
        )
        .await?;
        Some(property.id)
    } else {
        input.property_id
    };
    create_in(
        conn,
        profile,
        input.person_id,
        &NewObject {
            id: input.id,
            kind: input.kind,
            label: input.label,
            mortgage_purpose: input.mortgage_purpose.clone(),
        },
        input.settings.as_ref(),
        property_id,
    )
    .await?;
    attach_object(conn, profile, draft, input.id, input.valid_from).await?;
    if let Some(bank) = input.funding_bank_id {
        let property = property_id
            .filter(|_| input.mortgage_purpose.as_deref() == Some("purchase"))
            .ok_or_else(|| {
                bad("Источник первоначального взноса указывается для покупки недвижимости.")
            })?;
        if bank == input.id
            || !matches!(
                attach_object(conn, profile, draft, bank, input.valid_from)
                    .await?
                    .as_str(),
                "loan" | "mortgage"
            )
        {
            return Err(bad(
                "Выберите другой банковский кредит как источник взноса.",
            ));
        }
        draft.link(
            Relation::Finances,
            (Kind::Object, bank),
            (Kind::Object, property),
            "Источник первоначального взноса, указан пользователем",
        )?;
    }
    Ok(input.id)
}

async fn distribute(
    conn: &mut PgConnection,
    profile: Uuid,
    draft: &mut Draft,
    input: Distribution,
) -> Result<Uuid, ApiError> {
    let (revision, settings): (i64, Option<Value>) = sqlx::query_as(
        "SELECT revision,settings FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND kind IN ('loan','mortgage') AND NOT archived FOR SHARE",
    )
    .bind(profile)
    .bind(input.bank_object_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != input.bank_revision {
        return Err(ApiError::Conflict);
    }
    let settings = settings
        .filter(|s| s["type"] == "dated_loan")
        .ok_or_else(|| bad("Сначала сохраните условия кредита с графиком по фактическим дням."))?;
    let terms: DatedLoanTerms = serde_json::from_value(settings["terms"].clone())
        .map_err(|_| bad("Не удалось прочитать условия банковского кредита."))?;
    let borrower: Uuid = sqlx::query_scalar(
        "SELECT contract_person_id FROM financial_ownership_sets
         WHERE profile_id=$1 AND object_id=$2 AND effective_on<=$3
         ORDER BY effective_on DESC,revision DESC LIMIT 1",
    )
    .bind(profile)
    .bind(input.bank_object_id)
    .bind(terms.issued_on)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| bad("Не указан заёмщик на дату исходного остатка."))?;
    if input.shares.is_empty() || input.shares.len() > 100 {
        return Err(bad("Укажите от 1 до 100 получателей."));
    }
    let mut remaining = terms.principal.amount;
    let mut seen = std::collections::BTreeSet::new();
    let mut shares = Vec::new();
    for share in input.shares {
        if share.person_id == borrower
            || !seen.insert(share.person_id)
            || share.amount <= Decimal::ZERO
            || share.amount.normalize().scale() > 2
            || share.amount > remaining
        {
            return Err(bad(
                "Проверьте получателей и суммы: разные люди, положительные доли, не больше суммы кредита.",
            ));
        }
        remaining -= share.amount;
        shares.push(json!({"participant_id":share.person_id,"principal":Money::new(share.amount,terms.principal.currency)}));
    }
    if !remaining.is_zero() {
        shares.push(json!({"participant_id":borrower,"principal":Money::new(remaining,terms.principal.currency)}));
    }
    let loan: DistributedCashTerms = serde_json::from_value(json!({
        "owner":{"owner_id":borrower,"loan":{"principal":terms.principal,
          "shares":shares,"annual_percent":terms.annual_percent,"rate_changes":terms.rate_changes,
          "balance_on":terms.issued_on,"as_of":terms.issued_on,"day_count":terms.day_count,"payments":[]},
          "advances":[],"reimbursements":[]},"movements":[]
    })).map_err(|_| ApiError::Internal)?;
    distributed_loans::create_in(
        conn,
        profile,
        &distributed_loans::NewLoan {
            id: input.id,
            bank_object_id: input.bank_object_id,
            label: input.label,
            terms: loan,
        },
    )
    .await?;
    attach_distribution(conn, profile, draft, input.id, terms.issued_on).await?;
    Ok(input.id)
}

async fn change(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let revision: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_situations WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(profile)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    let (name, description, starts_on, archived): (String, String, NaiveDate, bool) =
        sqlx::query_as(
            "SELECT label,description,starts_on,archived FROM financial_situation_revisions
         WHERE profile_id=$1 AND situation_id=$2 AND revision=$3",
        )
        .bind(profile)
        .bind(id)
        .bind(revision)
        .fetch_one(&mut *tx)
        .await?;
    if archived {
        return Err(bad("Архивная ситуация доступна только для просмотра."));
    }
    let DbJson(members): DbJson<Vec<Member>> = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',member_id,
         'valid_from',valid_from,'valid_until',valid_until)),'[]'::jsonb)
         FROM financial_situation_members WHERE profile_id=$1 AND situation_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(id)
    .bind(revision)
    .fetch_one(&mut *tx)
    .await?;
    let mut draft = Draft {
        definition: Definition {
            label: name,
            description,
            starts_on,
            archived,
            members,
            links: None,
        },
        links: links::previous(&mut tx, profile, id, revision).await?,
    };
    let before = (draft.definition.members.len(), draft.links.len());
    let member_id = match request.action {
        Action::Attach {
            kind,
            id,
            valid_from,
        } => {
            match kind {
                Kind::Person => {
                    people::require_active(&mut tx, profile, id).await?;
                    draft.include(kind, id, valid_from);
                }
                Kind::Object => {
                    attach_object(&mut tx, profile, &mut draft, id, valid_from).await?;
                }
                Kind::DistributedLoan => {
                    attach_distribution(&mut tx, profile, &mut draft, id, valid_from).await?;
                }
            }
            id
        }
        Action::Person {
            label: name,
            valid_from,
        } => {
            let person = Uuid::new_v4();
            sqlx::query("INSERT INTO financial_people (profile_id,id,label) VALUES ($1,$2,$3)")
                .bind(profile)
                .bind(person)
                .bind(label(&name)?)
                .execute(&mut *tx)
                .await?;
            draft.include(Kind::Person, person, valid_from);
            person
        }
        Action::Product(input) => product(&mut tx, profile, &mut draft, *input).await?,
        Action::Distribute(input) => distribute(&mut tx, profile, &mut draft, input).await?,
    };
    if before == (draft.definition.members.len(), draft.links.len()) {
        tx.commit().await?;
        return Ok(Json(
            json!({"id":id,"revision":revision,"member_id":member_id}),
        ));
    }
    validate(&draft.definition)?;
    let next = revision.checked_add(1).ok_or(ApiError::Internal)?;
    insert_revision(&mut tx, profile, id, next, &draft.definition, &draft.links).await?;
    sqlx::query("UPDATE financial_situations SET revision=$3,updated_at=now() WHERE profile_id=$1 AND id=$2")
        .bind(profile).bind(id).bind(next).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":next,"member_id":member_id})))
}
