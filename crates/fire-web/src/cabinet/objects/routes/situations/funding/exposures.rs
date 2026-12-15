use std::collections::{BTreeMap, BTreeSet};

use chrono::{NaiveDate, Utc};
use fire_core::{Currency, FundingProjection, Money};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction, types::Json};
use uuid::Uuid;

use super::super::balance;
use super::{ApiError, Group, invalid};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Object,
    DistributedLoan,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Object => "object",
            Self::DistributedLoan => "distributed_loan",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Exposure {
    pub kind: Kind,
    pub id: Uuid,
}

pub(super) async fn validate(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    situation: Uuid,
    revision: i64,
    exposures: &[Exposure],
) -> Result<(), ApiError> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jsonb_to_recordset($4::jsonb) r(kind text,id uuid)
         JOIN financial_situation_members m ON m.profile_id=$1 AND m.situation_id=$2
           AND m.revision=$3 AND m.kind=r.kind AND m.member_id=r.id
         LEFT JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
         WHERE m.kind='distributed_loan' OR (m.kind='object'
           AND o.kind IN ('loan','mortgage','margin','credit_card','installment')
           AND NOT EXISTS(SELECT 1 FROM distributed_loan_contracts d
              WHERE d.profile_id=$1 AND d.bank_object_id=o.id))",
    )
    .bind(profile)
    .bind(situation)
    .bind(revision)
    .bind(Json(exposures))
    .fetch_one(&mut **tx)
    .await?;
    if count != exposures.len() as i64 {
        return Err(invalid(
            "Выберите долги из состава ситуации. Для распределённого кредита выберите сам кредит, не банковский объект.",
        ));
    }
    Ok(())
}

pub(super) async fn insert(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    situation: Uuid,
    group: Uuid,
    revision: i64,
    situation_revision: i64,
    exposures: &[Exposure],
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO financial_funding_group_exposures
         (profile_id,situation_id,group_id,group_revision,situation_revision,member_kind,member_id)
         SELECT $1,$2,$3,$4,$5,e.kind,e.id FROM jsonb_to_recordset($6::jsonb) e(kind text,id uuid)",
    )
    .bind(profile)
    .bind(situation)
    .bind(group)
    .bind(revision)
    .bind(situation_revision)
    .bind(Json(exposures))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Selected {
    kind: String,
    id: Uuid,
    label: String,
    product_kind: String,
    active_on_date: bool,
}

#[derive(Deserialize)]
struct Line {
    component: String,
    valued_on: NaiveDate,
    included: Money,
    economic_bank_debt: Option<Money>,
}

#[derive(Default)]
struct Total {
    modeled_dated_debt: Decimal,
    other_bank_debt: Decimal,
    economic_bank_debt: Decimal,
    receivables: Decimal,
    personal_debt: Decimal,
    held_liability: Decimal,
}

pub(super) struct Report {
    pub rows: Vec<Value>,
    pub totals: Vec<Value>,
    pub complete: bool,
}

pub(super) async fn report(
    tx: &mut Transaction<'_, Postgres>,
    profile: Uuid,
    situation: Uuid,
    group: &Group,
    baseline: &FundingProjection,
    reconciled_dated: bool,
) -> Result<Report, ApiError> {
    let mut totals = BTreeMap::<Currency, Total>::new();
    for row in &baseline.totals {
        let total = totals.entry(row.currency).or_default();
        total.modeled_dated_debt = row.debt.amount;
        total.economic_bank_debt = row.debt.amount;
    }
    let mut complete = reconciled_dated;
    let mut rows = Vec::new();
    if !group.exposures.is_empty() {
        if baseline.as_of > Utc::now().date_naive() {
            return Err(invalid(
                "Для остатков других долгов выберите дату не позже сегодняшней.",
            ));
        }
        let selected: Vec<Selected> = sqlx::query_as(
            "SELECT e.member_kind AS kind,e.member_id AS id,coalesce(o.label,d.label) AS label,
                coalesce(o.kind,'distributed_loan') AS product_kind,
                m.valid_from<=$5 AND (m.valid_until IS NULL OR $5<m.valid_until) AS active_on_date
             FROM financial_funding_group_exposures e
             JOIN financial_situation_members m ON m.profile_id=e.profile_id AND m.situation_id=e.situation_id
               AND m.revision=e.situation_revision AND m.kind=e.member_kind AND m.member_id=e.member_id
             LEFT JOIN financial_objects o ON o.profile_id=m.profile_id AND o.id=m.object_id
             LEFT JOIN distributed_loans d ON d.profile_id=m.profile_id AND d.id=m.distributed_loan_id
             WHERE e.profile_id=$1 AND e.situation_id=$2 AND e.group_id=$3 AND e.group_revision=$4
             ORDER BY e.member_kind,e.member_id",
        )
        .bind(profile)
        .bind(situation)
        .bind(group.id)
        .bind(group.revision)
        .bind(baseline.as_of)
        .fetch_all(&mut **tx)
        .await?;
        let snapshot = balance::owned_snapshot(
            tx,
            profile,
            situation,
            group.situation_revision,
            baseline.as_of,
        )
        .await?;
        let lines = snapshot["lines"].as_array().ok_or(ApiError::Internal)?;
        let warnings = snapshot["warnings"].as_array().ok_or(ApiError::Internal)?;
        let excluded = snapshot["excluded"].as_array().ok_or(ApiError::Internal)?;
        for source in selected {
            let id = json!(source.id);
            let belongs =
                |row: &&Value| row["source"]["kind"] == source.kind && row["source"]["id"] == id;
            let source_lines: Vec<_> = lines.iter().filter(belongs).cloned().collect();
            let source_warnings: Vec<_> = warnings.iter().filter(belongs).cloned().collect();
            let source_excluded: Vec<_> = excluded.iter().filter(belongs).cloned().collect();
            let parsed: Vec<Line> = source_lines
                .iter()
                .cloned()
                .map(serde_json::from_value)
                .collect::<Result<_, _>>()
                .map_err(|_| ApiError::Internal)?;
            let bank: Vec<_> = parsed
                .iter()
                .filter(|row| row.component == "bank_debt")
                .collect();
            let same_date = source.active_on_date
                && bank.len() == 1
                && parsed.iter().all(|row| row.valued_on == baseline.as_of);
            complete &= same_date && source_warnings.is_empty() && source_excluded.is_empty();
            if same_date {
                for row in parsed {
                    let total = totals.entry(row.included.currency).or_default();
                    match row.component.as_str() {
                        "bank_debt" => {
                            total.other_bank_debt += row.included.amount;
                            if let Some(economic) = row.economic_bank_debt {
                                if economic.currency != row.included.currency {
                                    return Err(ApiError::Internal);
                                }
                                total.economic_bank_debt += economic.amount;
                            }
                        }
                        "receivable" => total.receivables += row.included.amount,
                        "personal_debt" => total.personal_debt += row.included.amount,
                        "held_liability" => total.held_liability += row.included.amount,
                        _ => return Err(ApiError::Internal),
                    }
                }
            }
            rows.push(
                json!({"kind":source.kind,"id":source.id,"label":source.label,
                "product_kind":source.product_kind,"active_on_date":source.active_on_date,
                "same_date":same_date,"lines":source_lines,"warnings":source_warnings,
                "excluded":source_excluded,"forecast":"not_in_dated_schedule"}),
            );
        }
    }
    let totals = totals.into_iter().map(|(currency,total)| {
        let money = |amount| Money::new(amount,currency);
        json!({"currency":currency,"modeled_dated_debt":money(total.modeled_dated_debt),
            "other_bank_debt":money(total.other_bank_debt),
            "bank_debt_subtotal":money(total.modeled_dated_debt+total.other_bank_debt),
            "economic_bank_debt":money(total.economic_bank_debt),
            "nominal_receivables":money(total.receivables),"personal_debt":money(total.personal_debt),
            "held_liability":money(total.held_liability)})
    }).collect();
    Ok(Report {
        rows,
        totals,
        complete,
    })
}

pub(super) fn unique(exposures: &[Exposure], member_ids: &BTreeSet<Uuid>) -> bool {
    let mut keys = BTreeSet::new();
    exposures.iter().all(|row| {
        !row.id.is_nil()
            && keys.insert((row.kind.name(), row.id))
            && (row.kind != Kind::Object || !member_ids.contains(&row.id))
    })
}
