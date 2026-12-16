mod bills;
pub(super) mod calculations;
mod distributed_bank;
mod distributed_loans;
mod margins;
mod movements;
mod ownership;
mod people;
mod property;
mod routes;
mod schedules;

use axum::Router;
use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth, label};

const KINDS: &[&str] = &[
    "cash",
    "loan",
    "mortgage",
    "deposit",
    "savings",
    "credit_card",
    "installment",
    "portfolio",
    "property",
    "income",
    "expense",
    "other",
];

pub(super) fn routes() -> Router<Cabinet> {
    routes::routes().merge(property::routes())
}

#[derive(Deserialize)]
struct Page {
    after: Option<Uuid>,
}

async fn list(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(page): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut rows = sqlx::query_scalar::<_, Value>(
        "WITH page AS (
            SELECT o.*, EXISTS(SELECT 1 FROM financial_portfolio_objects l
                WHERE l.profile_id=o.profile_id AND l.object_id=o.id) AS portfolio_linked
            FROM financial_objects o WHERE o.profile_id=$1 AND ($2::uuid IS NULL OR o.id>$2)
              AND NOT EXISTS(SELECT 1 FROM financial_margin_links m
                  WHERE m.profile_id=o.profile_id AND m.margin_id=o.id)
            ORDER BY o.id LIMIT 101
         )
         SELECT jsonb_build_object('id',o.id,'kind',o.kind,'label',o.label,'archived',o.archived,
            'configured',o.settings IS NOT NULL OR o.portfolio_linked OR a.id IS NOT NULL,'revision',o.revision,
            'mortgage_purpose',o.mortgage_purpose,'property_object_id',o.property_object_id,
            'preview',jsonb_build_object(
                'as_of',$3::date,'portfolio_linked',o.portfolio_linked,
                'valuation',v.snapshot,'next_event',n.event,
                'cash',CASE WHEN a.id IS NOT NULL THEN jsonb_build_object(
                    'amount',b.balance,'currency',a.currency) ELSE NULL END,
                'initial',CASE WHEN o.kind IN ('loan','mortgage','deposit','savings')
                    AND o.settings IS NOT NULL AND o.settings->>'type' <> 'daily_savings' THEN jsonb_build_object(
                    'date',coalesce(o.settings->>'balance_on',o.settings#>>'{terms,start}'),
                    'value',jsonb_build_object('amount',o.settings#>>'{terms,principal,amount}',
                    'currency',o.settings#>>'{terms,principal,currency}')) ELSE NULL END,
                'monthly_actuals',coalesce(t.totals,'[]'::jsonb)))
         FROM page o
         LEFT JOIN financial_cash_objects c ON c.profile_id=o.profile_id AND c.object_id=o.id
         LEFT JOIN ledger_accounts a ON a.profile_id=c.profile_id AND a.id=c.account_id
         LEFT JOIN LATERAL (
            SELECT coalesce(sum(e.amount),0)::text AS balance FROM ledger_entries e
            WHERE e.profile_id=a.profile_id AND e.account_id=a.id
         ) b ON a.id IS NOT NULL
         LEFT JOIN LATERAL (
            SELECT jsonb_build_object('date',v.valued_on,'value',
                jsonb_build_object('amount',v.amount::text,'currency',v.currency)) AS snapshot
            FROM financial_object_valuations v
            WHERE v.profile_id=o.profile_id AND v.object_id=o.id AND v.valued_on<=$3
              AND NOT o.portfolio_linked
            ORDER BY v.valued_on DESC LIMIT 1
         ) v ON true
         LEFT JOIN LATERAL (
            SELECT jsonb_build_object('date',p.due_on,'label',p.label,
                'direction',CASE WHEN p.amount<0 THEN 'out' ELSE 'in' END,
                'value',jsonb_build_object('amount',r.remaining::text,'currency',a.currency)) AS event
            FROM financial_object_plans m
            JOIN planned_movements p ON p.profile_id=m.profile_id AND p.id=m.plan_id
            JOIN ledger_accounts a ON a.profile_id=p.profile_id AND a.id=p.account_id
            CROSS JOIN LATERAL (SELECT abs(p.amount)-coalesce(sum(x.amount),0) AS remaining
                FROM plan_matches x WHERE x.profile_id=p.profile_id AND x.plan_id=p.id) r
            WHERE m.profile_id=o.profile_id AND m.object_id=o.id AND NOT o.archived
              AND r.remaining>0
            ORDER BY p.due_on,p.id LIMIT 1
         ) n ON true
         LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object('currency',s.currency,
                'income',s.income::text,'expense',s.expense::text,'net',(s.income-s.expense)::text)
                ORDER BY s.currency) AS totals
            FROM (
                SELECT e.currency,coalesce(sum(e.amount) FILTER (WHERE e.amount>0),0) AS income,
                    -coalesce(sum(e.amount) FILTER (WHERE e.amount<0),0) AS expense
                FROM financial_object_actuals m
                JOIN ledger_operations op ON op.profile_id=m.profile_id AND op.id=m.operation_id
                JOIN ledger_entries e ON e.profile_id=m.profile_id AND e.operation_id=m.operation_id
                    AND e.account_id=m.cash_account_id
                WHERE m.profile_id=o.profile_id AND m.object_id=o.id
                  AND o.kind IN ('income','expense','property','other')
                  AND op.happened_on BETWEEN date_trunc('month',$3::date::timestamp)::date AND $3
                GROUP BY e.currency
            ) s
         ) t ON true
         ORDER BY o.id",
    )
    .bind(owner)
    .bind(page.after)
    .bind(chrono::Utc::now().date_naive())
    .fetch_all(&cabinet.pool)
    .await?;
    let next_cursor = if rows.len() > 100 {
        rows.pop();
        rows.last().and_then(|row| row.get("id")).cloned()
    } else {
        None
    };
    Ok(Json(json!({"objects":rows,"next_cursor":next_cursor})))
}

#[derive(Deserialize)]
struct NewObject {
    id: Uuid,
    kind: String,
    label: String,
    mortgage_purpose: Option<String>,
}

async fn create(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(request): Json<NewObject>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    create_in(&mut tx, owner, owner, &request, None, None).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":request.id,"revision":1})))
}

async fn create_in(
    conn: &mut sqlx::PgConnection,
    owner: Uuid,
    person: Uuid,
    request: &NewObject,
    settings: Option<&Value>,
    property_id: Option<Uuid>,
) -> Result<(), ApiError> {
    let name = label(&request.label)?;
    if !KINDS.contains(&request.kind.as_str()) {
        return Err(ApiError::Bad("Выберите тип финансового объекта.".into()));
    }
    if request.mortgage_purpose.as_deref().is_some_and(|purpose| {
        request.kind != "mortgage" || !matches!(purpose, "purchase" | "collateral")
    }) {
        return Err(ApiError::Bad(
            "Укажите допустимое назначение ипотеки.".into(),
        ));
    }
    if let Some(property) = property_id {
        if request.kind != "mortgage" || request.mortgage_purpose.is_none() {
            return Err(ApiError::Bad("Укажите ипотеку и назначение залога.".into()));
        }
        sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM financial_objects
             WHERE profile_id=$1 AND id=$2 AND kind='property' AND NOT archived FOR SHARE",
        )
        .bind(owner)
        .bind(property)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(ApiError::NotFound)?;
    }
    if let Some(settings) = settings {
        calculations::calculate(&request.kind, settings)?;
    }
    people::require_active(&mut *conn, owner, person).await?;
    sqlx::query(
        "INSERT INTO financial_objects (profile_id,id,kind,label,mortgage_purpose,settings,property_object_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(owner)
    .bind(request.id)
    .bind(&request.kind)
    .bind(name)
    .bind(request.mortgage_purpose.as_deref())
    .bind(settings)
    .bind(property_id)
    .execute(&mut *conn)
    .await?;
    ownership::initial_for(conn, owner, request.id, person).await
}

async fn load(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let row = sqlx::query_scalar::<_, Value>(
        "SELECT (to_jsonb(o)-'profile_id') || jsonb_build_object(
            'linked_property', (SELECT jsonb_build_object(
                'id',p.id,'label',p.label,'archived',p.archived,'details',p.property_details,
                'valuation',(SELECT jsonb_build_object('date',v.valued_on,'value',
                    jsonb_build_object('amount',v.amount::text,'currency',v.currency))
                    FROM financial_object_valuations v
                    WHERE v.profile_id=p.profile_id AND v.object_id=p.id
                      AND v.valued_on<=CURRENT_DATE ORDER BY v.valued_on DESC LIMIT 1))
                FROM financial_objects p WHERE p.profile_id=o.profile_id AND p.id=o.property_object_id),
            'linked_mortgages', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id',l.id,'label',l.label,'purpose',l.mortgage_purpose,'archived',l.archived)
                ORDER BY l.id),'[]'::jsonb) FROM financial_objects l
                WHERE l.profile_id=o.profile_id AND l.property_object_id=o.id))
         FROM financial_objects o WHERE o.profile_id=$1 AND o.id=$2",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let mut row = row.ok_or(ApiError::NotFound)?;
    let margin_link = margins::describe(&mut tx, owner, id).await?;
    let ownership_id = margin_link
        .as_ref()
        .and_then(|link| serde_json::from_value(link["portfolio_object_id"].clone()).ok())
        .unwrap_or(id);
    let history = ownership::history(&mut tx, owner, ownership_id).await?;
    row["margin_link"] = json!(margin_link);
    row["schedule_binding"] = schedules::describe(&mut tx, owner, id).await?;
    tx.commit().await?;
    let result = match row.get("settings").filter(|value| !value.is_null()) {
        Some(settings) if settings["type"] == "daily_savings" => json!({"type":"daily_savings"}),
        Some(settings) => {
            calculations::calculate(row["kind"].as_str().ok_or(ApiError::Internal)?, settings)?
        }
        None => Value::Null,
    };
    row["ownership"] = json!(history);
    row["result"] = result;
    Ok(Json(row))
}

#[derive(Deserialize)]
struct UpdateObject {
    revision: i64,
    label: String,
    archived: bool,
    settings: Option<Value>,
}

async fn update(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<UpdateObject>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let name = label(&request.label)?;
    let mut tx = cabinet.pool.begin().await?;
    let linked_currency = margins::lock_parent(&mut tx, owner, id, request.archived).await?;
    let row: Option<(String, i64, Option<Value>)> = sqlx::query_as(
        "SELECT kind,revision,settings FROM financial_objects WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (kind, revision, previous) = row.ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }
    if previous.is_some() && request.settings.is_none() {
        return Err(ApiError::Bad(
            "Настроенный объект можно архивировать, но нельзя очистить его параметры.".into(),
        ));
    }
    let daily = previous
        .as_ref()
        .is_some_and(|settings| settings["type"] == "daily_savings");
    if daily && request.settings != previous {
        return Err(ApiError::Bad(
            "Условия накопительного счёта меняются в его собственном редакторе.".into(),
        ));
    }
    if let Some(settings) = &request.settings {
        if !daily {
            calculations::calculate(&kind, settings)?;
        }
        if let Some(currency) = &linked_currency
            && (settings["terms"]["currency"].as_str() != Some(currency.as_str())
                || settings["terms"]["collateral"]
                    .as_array()
                    .is_some_and(|rows| !rows.is_empty()))
        {
            return Err(ApiError::Bad(
                "Валюта привязана к счёту; произвольное обеспечение не допускается.".into(),
            ));
        }
    }
    if request.archived && (kind == "portfolio" || linked_currency.is_some()) {
        margins::guard_archive(
            &mut tx,
            owner,
            id,
            previous.is_some() || request.settings.is_some(),
            linked_currency.is_some(),
        )
        .await?;
    }
    schedules::synchronize(
        &mut tx,
        owner,
        id,
        &kind,
        name,
        request.settings.as_ref(),
        request.archived,
    )
    .await?;
    let next = sqlx::query_scalar::<_, i64>(
        "UPDATE financial_objects SET label=$3,archived=$4,settings=$5,
         revision=revision+1,updated_at=now() WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(id)
    .bind(name)
    .bind(request.archived)
    .bind(request.settings)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"id":id,"revision":next})))
}
#[derive(Deserialize)]
struct RemoveObject {
    revision: i64,
}

async fn remove(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(request): Json<RemoveObject>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let revision: i64 = sqlx::query_scalar(
        "SELECT revision FROM financial_objects WHERE profile_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(owner)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::NotFound)?;
    if revision != request.revision {
        return Err(ApiError::Conflict);
    }

    // The object lock prevents new references; plan locks serialize against matching.
    let plans: Vec<Uuid> = sqlx::query_scalar(
        "SELECT p.id FROM financial_object_plans m JOIN planned_movements p
           ON p.profile_id=m.profile_id AND p.id=m.plan_id
         WHERE m.profile_id=$1 AND m.object_id=$2 ORDER BY p.id FOR UPDATE OF p",
    )
    .bind(owner)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let blocker: Option<String> = sqlx::query_scalar(
        "SELECT CASE
           WHEN EXISTS (SELECT 1 FROM financial_object_actuals WHERE profile_id=$1 AND object_id=$2)
             OR EXISTS (SELECT 1 FROM financial_movement_corrections WHERE profile_id=$1 AND object_id=$2)
             OR EXISTS (SELECT 1 FROM savings_interest_links WHERE profile_id=$1 AND object_id=$2)
             THEN 'У объекта есть фактические операции или их история. Сохраните объект в архиве.'
           WHEN EXISTS (SELECT 1 FROM plan_matches WHERE profile_id=$1 AND plan_id=ANY($3))
             THEN 'Есть полностью или частично сопоставленные платежи. Удаление нарушит историю.'
           WHEN EXISTS (SELECT 1 FROM financial_property_bills WHERE profile_id=$1 AND object_id=$2)
             THEN 'У объекта есть квитанции. Сначала удалите ошибочные квитанции.'
           WHEN EXISTS (SELECT 1 FROM distributed_loans WHERE profile_id=$1 AND bank_object_id=$2)
             OR EXISTS (SELECT 1 FROM distributed_loan_contracts WHERE profile_id=$1 AND bank_object_id=$2)
             THEN 'Объект связан с распределённым кредитом. Его история защищена.'
           WHEN EXISTS (SELECT 1 FROM financial_margin_links WHERE profile_id=$1 AND portfolio_object_id=$2)
             THEN 'Сначала разберите связанные маржинальные обязательства.'
           WHEN EXISTS (SELECT 1 FROM financial_objects WHERE profile_id=$1 AND property_object_id=$2)
             THEN 'Недвижимость связана с ипотекой или залоговым кредитом. Сначала измените связь.'
           WHEN EXISTS (SELECT 1 FROM financial_situation_members WHERE profile_id=$1 AND object_id=$2)
             THEN 'Объект входит в текущую или историческую финансовую ситуацию. Используйте архив.'
           ELSE NULL END",
    )
    .bind(owner)
    .bind(id)
    .bind(&plans)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(message) = blocker {
        return Err(ApiError::Bad(message));
    }

    // Only unmatched plans are removed; the journal, accounts and portfolios survive.
    sqlx::query("DELETE FROM planned_movements WHERE profile_id=$1 AND id=ANY($2)")
        .bind(owner)
        .bind(&plans)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM financial_objects WHERE profile_id=$1 AND id=$2")
        .bind(owner)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id":id,"removed":true,"removed_plans":plans.len()}),
    ))
}
