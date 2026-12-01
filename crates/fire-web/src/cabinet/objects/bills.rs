use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{Datelike, NaiveDate, Utc};
use fire_core::{Money, UtilityInput, calculate_utility};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, label};

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Payer {
    #[default]
    Unknown,
    Owner,
    Tenant,
}

#[derive(Deserialize)]
pub(super) struct Bill {
    id: Uuid,
    revision: Option<i64>,
    service: String,
    period_on: NaiveDate,
    due_on: NaiveDate,
    amount: Option<Money>,
    details: Option<UtilityInput>,
    unit: Option<String>,
    #[serde(default)]
    payer: Payer,
    paid_on: Option<NaiveDate>,
    account_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct Stored {
    revision: i64,
    request: Value,
    plan_id: Option<Uuid>,
}

async fn property(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    object: Uuid,
) -> Result<(), ApiError> {
    let kind: String = sqlx::query_scalar(
        "SELECT kind FROM financial_objects WHERE profile_id=$1 AND id=$2 AND NOT archived FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if kind != "property" {
        return Err(ApiError::Bad("Квитанции доступны для недвижимости.".into()));
    }
    Ok(())
}

pub(super) async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM financial_objects WHERE profile_id=$1 AND id=$2 AND kind='property')",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&cabinet.pool)
    .await?;
    if !exists {
        return Err(ApiError::NotFound);
    }
    let rows = sqlx::query_scalar::<_, Value>(
        "SELECT (to_jsonb(b)-'profile_id'-'object_id'-'request')
         || jsonb_build_object('amount',b.amount::text,'computed_amount',b.computed_amount::text,
            'account_id',p.account_id,'remaining',CASE WHEN p.id IS NULL THEN NULL ELSE
              (abs(p.amount)-coalesce((SELECT sum(m.amount) FROM plan_matches m
                WHERE m.profile_id=p.profile_id AND m.plan_id=p.id),0))::text END)
         FROM financial_property_bills b LEFT JOIN planned_movements p
           ON p.profile_id=b.profile_id AND p.id=b.plan_id
         WHERE b.profile_id=$1 AND b.object_id=$2 ORDER BY b.period_on DESC,b.due_on DESC,b.id LIMIT 200",
    )
    .bind(owner)
    .bind(object)
    .fetch_all(&cabinet.pool)
    .await?;
    Ok(Json(json!(rows)))
}

async fn protect_plan(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    plan: Uuid,
) -> Result<(), ApiError> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM planned_movements WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(plan)
    .fetch_one(&mut **tx)
    .await?;
    let matched: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM plan_matches WHERE profile_id=$1 AND plan_id=$2)",
    )
    .bind(owner)
    .bind(plan)
    .fetch_one(&mut **tx)
    .await?;
    if matched {
        return Err(ApiError::Bad(
            "Квитанция связана с фактической оплатой; изменять её нельзя.".into(),
        ));
    }
    Ok(())
}

async fn remove_plan(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    plan: Uuid,
) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM planned_movements WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(plan)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(super) async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(input): Json<Bill>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let service = label(&input.service)?;
    let unit = input
        .unit
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let computed = input
        .details
        .map(calculate_utility)
        .transpose()
        .map_err(|error| ApiError::Bad(error.to_string()))?;
    let value = input
        .amount
        .or(computed.as_ref().map(|charge| charge.total))
        .ok_or_else(|| ApiError::Bad("Укажите сумму или параметры начисления.".into()))?;
    let amount = value.amount.normalize();
    if input.period_on.day() != 1
        || amount.is_sign_negative()
        || amount.scale() > 2
        || amount > Decimal::from(1_000_000_000_000_u64)
        || unit.is_some_and(|s| s.chars().count() > 40)
        || computed
            .as_ref()
            .is_some_and(|charge| charge.total.currency != value.currency)
        || input.payer == Payer::Tenant && input.account_id.is_some()
        || input
            .paid_on
            .is_some_and(|date| input.payer != Payer::Tenant || date > Utc::now().date_naive())
    {
        return Err(ApiError::Bad(
            "Проверьте период, сумму, валюту, единицы и плательщика.".into(),
        ));
    }
    let currency = json!(value.currency);
    let payer = json!(input.payer);
    let details = input.details.map(|details| json!(details));
    let computed_amount = computed.map(|charge| charge.total.amount);
    let request = json!({"service":service,"period_on":input.period_on,"due_on":input.due_on,
        "amount":Money::new(amount,value.currency),"payer":input.payer,"paid_on":input.paid_on,
        "details":details,"unit":unit,"account_id":input.account_id});
    let mut tx = cabinet.pool.begin().await?;
    property(&mut tx, owner, object).await?;
    let old = sqlx::query_as::<_, Stored>(
        "SELECT revision,request,plan_id FROM financial_property_bills
         WHERE profile_id=$1 AND object_id=$2 AND id=$3 FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .bind(input.id)
    .fetch_optional(&mut *tx)
    .await?;
    let revision = if let Some(old) = old {
        if old.request == request {
            return Ok(Json(json!({"id":input.id,"revision":old.revision})));
        }
        if input.revision != Some(old.revision) {
            return Err(ApiError::Conflict);
        }
        if let Some(plan) = old.plan_id {
            protect_plan(&mut tx, owner, plan).await?;
            sqlx::query(
                "UPDATE financial_property_bills SET plan_id=NULL WHERE profile_id=$1 AND id=$2",
            )
            .bind(owner)
            .bind(input.id)
            .execute(&mut *tx)
            .await?;
            remove_plan(&mut tx, owner, plan).await?;
        }
        old.revision + 1
    } else {
        if input.revision.is_some() {
            return Err(ApiError::NotFound);
        }
        1
    };
    let plan = if let Some(account) = input.account_id {
        let (account_currency, person): (String, Uuid) = sqlx::query_as(
            "SELECT a.currency,coalesce(a.person_id,a.profile_id)
             FROM ledger_accounts a JOIN financial_people p ON p.profile_id=a.profile_id
               AND p.id=coalesce(a.person_id,a.profile_id)
             WHERE a.profile_id=$1 AND a.id=$2 AND a.kind='cash' AND NOT p.archived FOR SHARE OF a,p",
        )
        .bind(owner)
        .bind(account)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::NotFound)?;
        if Some(account_currency.as_str()) != currency.as_str() {
            return Err(ApiError::Bad(
                "Валюта квитанции и счёта не совпадает.".into(),
            ));
        }
        if amount.is_zero() {
            None
        } else {
            let plan = Uuid::new_v4();
            sqlx::query(
                "INSERT INTO planned_movements(profile_id,id,account_id,due_on,label,amount)
                 VALUES($1,$2,$3,$4,$5,$6)",
            )
            .bind(owner)
            .bind(plan)
            .bind(account)
            .bind(input.due_on)
            .bind(service)
            .bind(-amount)
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "INSERT INTO financial_object_plans(profile_id,object_id,plan_id,person_id,generated)
                 VALUES($1,$2,$3,$4,true)",
            )
            .bind(owner)
            .bind(object)
            .bind(plan)
            .bind(person)
            .execute(&mut *tx)
            .await?;
            Some(plan)
        }
    } else {
        None
    };
    let saved: Option<i64> = sqlx::query_scalar(
        "INSERT INTO financial_property_bills(profile_id,object_id,id,revision,service,period_on,due_on,
           amount,currency,payer,paid_on,details,computed_amount,unit,plan_id,request)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT(profile_id,id) DO UPDATE SET revision=EXCLUDED.revision,service=EXCLUDED.service,
           period_on=EXCLUDED.period_on,due_on=EXCLUDED.due_on,amount=EXCLUDED.amount,
           currency=EXCLUDED.currency,payer=EXCLUDED.payer,paid_on=EXCLUDED.paid_on,
           details=EXCLUDED.details,computed_amount=EXCLUDED.computed_amount,unit=EXCLUDED.unit,
           plan_id=EXCLUDED.plan_id,request=EXCLUDED.request
         WHERE financial_property_bills.object_id=EXCLUDED.object_id RETURNING revision",
    )
    .bind(owner)
    .bind(object)
    .bind(input.id)
    .bind(revision)
    .bind(service)
    .bind(input.period_on)
    .bind(input.due_on)
    .bind(amount)
    .bind(currency.as_str())
    .bind(payer.as_str())
    .bind(input.paid_on)
    .bind(details)
    .bind(computed_amount)
    .bind(unit)
    .bind(plan)
    .bind(request)
    .fetch_optional(&mut *tx)
    .await?;
    saved.ok_or(ApiError::Conflict)?;
    tx.commit().await?;
    Ok(Json(json!({"id":input.id,"revision":revision})))
}

pub(super) async fn remove(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((object, id)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    property(&mut tx, owner, object).await?;
    let plan: Option<Uuid> = sqlx::query_scalar(
        "SELECT plan_id FROM financial_property_bills WHERE profile_id=$1 AND object_id=$2 AND id=$3 FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if let Some(plan) = plan {
        protect_plan(&mut tx, owner, plan).await?;
    }
    sqlx::query("DELETE FROM financial_property_bills WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if let Some(plan) = plan {
        remove_plan(&mut tx, owner, plan).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id":id})))
}
