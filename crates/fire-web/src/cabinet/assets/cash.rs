use axum::Router;
use axum::extract::{Json, Path, State};
use axum::http::{HeaderMap, header};
use axum::routing::get;
use chrono::{NaiveDate, Utc};
use fire_core::Currency;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::super::{ApiError, Cabinet, auth, ledger};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/objects/{id}/cash",
            get(describe).post(connect),
        )
        .route(
            "/object-cash.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-cash.js"),
                )
            }),
        )
}

async fn describe(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let row = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'account',CASE WHEN a.id IS NULL THEN NULL ELSE jsonb_build_object(
                'id',a.id,'label',a.label,'currency',a.currency,'linked_on',l.linked_on,
                'person_id',coalesce(a.person_id,a.profile_id),'balance',b.balance) END,
            'history',coalesce(h.rows,'[]'::jsonb),
            'available',CASE WHEN a.id IS NULL AND NOT o.archived THEN (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                    'id',c.id,'label',c.label,'currency',c.currency,'person_id',coalesce(c.person_id,c.profile_id))
                    ORDER BY c.label,c.id),'[]'::jsonb)
                FROM ledger_accounts c WHERE c.profile_id=o.profile_id AND c.kind='cash' AND c.system_key IS NULL
                  AND NOT EXISTS(SELECT 1 FROM financial_cash_objects used
                      WHERE used.profile_id=c.profile_id AND used.account_id=c.id)
            ) ELSE '[]'::jsonb END)
         FROM financial_objects o
         LEFT JOIN financial_cash_objects l ON l.profile_id=o.profile_id AND l.object_id=o.id
         LEFT JOIN ledger_accounts a ON a.profile_id=l.profile_id AND a.id=l.account_id
         LEFT JOIN LATERAL (
             SELECT coalesce(sum(e.amount),0)::text AS balance FROM ledger_entries e
             WHERE e.profile_id=a.profile_id AND e.account_id=a.id
         ) b ON a.id IS NOT NULL
         LEFT JOIN LATERAL (
             SELECT jsonb_agg(to_jsonb(row) ORDER BY row.happened_on DESC,row.created_at DESC,row.id DESC) AS rows
             FROM (SELECT op.id,op.label,op.happened_on,op.created_at,e.amount::text AS amount
                 FROM ledger_entries e JOIN ledger_operations op
                   ON op.profile_id=e.profile_id AND op.id=e.operation_id
                 WHERE e.profile_id=a.profile_id AND e.account_id=a.id
                 ORDER BY op.happened_on DESC,op.created_at DESC,op.id DESC LIMIT 50) row
         ) h ON a.id IS NOT NULL
         WHERE o.profile_id=$1 AND o.id=$2 AND o.kind='cash'",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&cabinet.pool)
    .await?
    .ok_or(ApiError::NotFound)?;
    Ok(Json(row))
}

#[derive(Deserialize)]
struct Binding {
    revision: i64,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Action {
    Connect {
        account_id: Uuid,
    },
    Create {
        currency: Currency,
        person_id: Option<Uuid>,
        opening_balance: Option<OpeningBalance>,
    },
}

#[derive(Deserialize)]
struct OpeningBalance {
    date: NaiveDate,
    amount: Decimal,
}

impl OpeningBalance {
    fn validate(&self) -> Result<(), ApiError> {
        if self.date > Utc::now().date_naive()
            || self.amount < Decimal::ZERO
            || self.amount.normalize().scale() > 2
            || self.amount > Decimal::from(1_000_000_000_000u64)
        {
            return Err(ApiError::Bad(
                "Укажите неотрицательный начальный остаток с точностью до двух знаков и дату не позже сегодняшней.".into(),
            ));
        }
        Ok(())
    }
}

async fn connect(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(object): Path<Uuid>,
    Json(request): Json<Binding>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    let row: Option<(String, i64, bool)> = sqlx::query_as(
        "SELECT label,revision,archived FROM financial_objects
         WHERE profile_id=$1 AND id=$2 AND kind='cash' FOR UPDATE",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    let (label, revision, archived) = row.ok_or(ApiError::NotFound)?;
    let existing: Option<Uuid> = sqlx::query_scalar(
        "SELECT account_id FROM financial_cash_objects WHERE profile_id=$1 AND object_id=$2",
    )
    .bind(owner)
    .bind(object)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(account) = existing {
        if matches!(request.action, Action::Connect { account_id } if account_id == account) {
            return Ok(Json(json!({"account_id":account,"revision":revision})));
        }
        return Err(ApiError::Bad("К карточке уже подключён счёт.".into()));
    }
    if archived || request.revision != revision {
        return Err(ApiError::Conflict);
    }
    let (account, account_person) = match request.action {
        Action::Connect { account_id } => sqlx::query_scalar(
            "SELECT coalesce(person_id,profile_id) FROM ledger_accounts
             WHERE profile_id=$1 AND id=$2 AND kind='cash' AND system_key IS NULL",
        )
        .bind(owner)
        .bind(account_id)
        .fetch_optional(&mut *tx)
        .await?
        .map(|person| (account_id, person))
        .ok_or(ApiError::NotFound)?,
        Action::Create {
            currency,
            person_id,
            opening_balance,
        } => {
            if let Some(opening) = &opening_balance {
                opening.validate()?;
            }
            let account = ledger::insert_account(
                &mut tx,
                owner,
                ledger::NewAccount {
                    label,
                    currency,
                    kind: ledger::Kind::Cash,
                    person_id,
                },
            )
            .await?;
            let id =
                serde_json::from_value(account["id"].clone()).map_err(|_| ApiError::Internal)?;
            if let Some(opening) = opening_balance {
                let code = account["currency"].as_str().ok_or(ApiError::Internal)?;
                record_opening(&mut tx, owner, id, code, opening).await?;
            }
            (id, person_id.unwrap_or(owner))
        }
    };
    let next = bind_account(&mut tx, owner, object, account, account_person).await?;
    tx.commit().await?;
    Ok(Json(json!({"account_id":account,"revision":next})))
}

// Opening money already belongs to the user. Balance it against equity,
// not income, and commit the account, entries and object binding together.
async fn record_opening(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: Uuid,
    account: Uuid,
    currency: &str,
    opening: OpeningBalance,
) -> Result<(), ApiError> {
    if opening.amount.is_zero() {
        return Ok(());
    }
    let equity = ledger::system_account(
        tx,
        owner,
        currency,
        "cash:opening",
        "equity",
        "Начальные остатки",
    )
    .await?;
    ledger::write_operation(
        tx,
        owner,
        ledger::NewOperation {
            id: Uuid::new_v4(),
            happened_on: opening.date,
            label: "Начальный остаток".into(),
            entries: vec![
                ledger::Entry {
                    account_id: account,
                    amount: opening.amount,
                },
                ledger::Entry {
                    account_id: equity,
                    amount: -opening.amount,
                },
            ],
        },
    )
    .await
}

pub(super) async fn bind_account(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    owner: Uuid,
    object: Uuid,
    account: Uuid,
    account_person: Uuid,
) -> Result<i64, ApiError> {
    let linked_on = Utc::now().date_naive();
    let inserted = sqlx::query(
        "INSERT INTO financial_cash_objects (profile_id,object_id,account_id,linked_on)
         VALUES ($1,$2,$3,$4) ON CONFLICT (profile_id,account_id) DO NOTHING",
    )
    .bind(owner)
    .bind(object)
    .bind(account)
    .bind(linked_on)
    .execute(&mut **tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(ApiError::Bad("У этого счёта уже есть карточка.".into()));
    }
    let next: i64 = sqlx::query_scalar(
        "UPDATE financial_objects SET revision=revision+1,updated_at=now()
         WHERE profile_id=$1 AND id=$2 RETURNING revision",
    )
    .bind(owner)
    .bind(object)
    .fetch_one(&mut **tx)
    .await?;
    if account_person != owner {
        sqlx::query(
            "WITH assigned AS (
                INSERT INTO financial_ownership_sets
                    (profile_id,object_id,revision,effective_on,contract_person_id,flow_person_id)
                SELECT $1,$2,$3,$4,$5,$5 WHERE NOT EXISTS (
                    SELECT 1 FROM financial_ownership_sets
                    WHERE profile_id=$1 AND object_id=$2 AND revision>1)
                RETURNING profile_id,object_id,revision
             )
             INSERT INTO financial_object_shares
                (profile_id,object_id,ownership_revision,person_id,share_bps)
             SELECT profile_id,object_id,revision,$5,10000 FROM assigned",
        )
        .bind(owner)
        .bind(object)
        .bind(next)
        .bind(linked_on)
        .bind(account_person)
        .execute(&mut **tx)
        .await?;
    }
    Ok(next)
}
