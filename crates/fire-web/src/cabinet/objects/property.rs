use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label};
use super::ownership;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route("/api/v1/cabinet/properties", get(properties))
        .route(
            "/api/v1/cabinet/objects/{id}/property-details",
            post(save_details),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/mortgage-link",
            post(save_link),
        )
}

#[derive(Deserialize)]
struct PropertyPage {
    after: Option<Uuid>,
}

async fn properties(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<PropertyPage>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id',id,'label',label)
         FROM financial_objects WHERE profile_id=$1 AND kind='property' AND NOT archived
           AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101",
    )
    .bind(owner)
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

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PurchasePrice {
    amount: Decimal,
    currency: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Details {
    property_type: String,
    address: String,
    area_m2: Option<Decimal>,
    purchase_price: Option<PurchasePrice>,
}

impl Details {
    fn validate(&mut self) -> Result<(), ApiError> {
        self.address = self.address.trim().to_owned();
        if !matches!(
            self.property_type.as_str(),
            "apartment" | "house" | "land" | "commercial" | "other"
        ) || self.address.chars().count() > 240
            || self.area_m2.is_some_and(|area| {
                area <= Decimal::ZERO
                    || area > Decimal::from(1_000_000_000_u64)
                    || area.normalize().scale() > 2
            })
            || self.purchase_price.as_ref().is_some_and(|price| {
                price.amount <= Decimal::ZERO
                    || price.amount > Decimal::from(1_000_000_000_000_u64)
                    || price.amount.normalize().scale() > 2
                    || !matches!(
                        price.currency.as_str(),
                        "RUB" | "BYN" | "KZT" | "USD" | "EUR"
                    )
            })
        {
            return Err(ApiError::Bad(
                "Проверьте характеристики недвижимости.".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct UpdateDetails {
    revision: i64,
    details: Details,
}

async fn save_details(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(mut request): Json<UpdateDetails>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    request.details.validate()?;
    let mut tx = cabinet.pool.begin().await?;
    let row: Option<(String, i64, bool)> = sqlx::query_as(
        "SELECT kind,revision,archived FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (kind, revision, archived) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision || archived {
        return Err(ApiError::Conflict);
    }
    if kind != "property" {
        return Err(ApiError::Bad("Выберите объект недвижимости.".into()));
    }
    let revision: i64 = sqlx::query_scalar(
        "UPDATE financial_objects SET property_details=$3,revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(id)
    .bind(json!(request.details))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":revision})))
}

#[derive(Deserialize)]
struct NewProperty {
    id: Uuid,
    label: String,
}

#[derive(Deserialize)]
struct LinkRequest {
    revision: i64,
    purpose: String,
    property_id: Option<Uuid>,
    new_property: Option<NewProperty>,
}

async fn save_link(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<LinkRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if !matches!(request.purpose.as_str(), "purchase" | "collateral")
        || request.property_id.is_some() && request.new_property.is_some()
    {
        return Err(ApiError::Bad(
            "Выберите назначение кредита и один объект недвижимости.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let row: Option<(String, i64, bool, Option<Uuid>)> = sqlx::query_as(
        "SELECT kind,revision,archived,property_object_id FROM financial_objects
         WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (kind, revision, archived, current_property) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision || archived {
        return Err(ApiError::Conflict);
    }
    if kind != "mortgage" {
        return Err(ApiError::Bad(
            "Выберите ипотеку или залоговый кредит.".into(),
        ));
    }
    let property_id = if let Some(new_property) = request.new_property {
        let name = label(&new_property.label)?;
        sqlx::query(
            "INSERT INTO financial_objects(profile_id,id,kind,label) VALUES ($1,$2,'property',$3)",
        )
        .bind(owner)
        .bind(new_property.id)
        .bind(name)
        .execute(&mut *tx)
        .await?;
        ownership::initial(&mut tx, owner, new_property.id).await?;
        Some(new_property.id)
    } else if let Some(property_id) = request.property_id {
        let property: Option<(String, bool)> = sqlx::query_as(
            "SELECT kind,archived FROM financial_objects
             WHERE profile_id=$1 AND id=$2 AND kind='property' FOR SHARE",
        )
        .bind(owner)
        .bind(property_id)
        .fetch_optional(&mut *tx)
        .await?;
        let (kind, archived) = property.ok_or(ApiError::NotFound)?;
        // An existing archived link is historical context, not a new attachment.
        if kind != "property" || archived && current_property != Some(property_id) {
            return Err(ApiError::Bad(
                "Выберите действующий объект недвижимости.".into(),
            ));
        }
        Some(property_id)
    } else {
        None
    };
    let revision: i64 = sqlx::query_scalar(
        "UPDATE financial_objects SET mortgage_purpose=$3,property_object_id=$4,
         revision=revision+1,updated_at=now() WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(id)
    .bind(request.purpose)
    .bind(property_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id":id,"revision":revision,"property_id":property_id}),
    ))
}
