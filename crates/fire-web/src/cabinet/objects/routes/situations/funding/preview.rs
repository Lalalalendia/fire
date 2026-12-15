use std::collections::BTreeSet;

use axum::extract::{Json, Path, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::{
    FundingAllocation, FundingBasis, FundingContract, FundingInput, FundingProjection,
    FundingRefinance, FundingRefinanceStep, FundingSettlement, LoanRateChange, Money,
    ScheduledLoanPrepayment, calculate_combined_financing, calculate_combined_refinance,
    calculate_funding_allocation, calculate_funding_strategy, calculate_refinance_chain,
};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::types::Json as SqlJson;
use uuid::Uuid;

use crate::cabinet::{auth, objects::calculations::scenario_loan};

use super::{ApiError, Cabinet, Role, exposures, groups, invalid, stress};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Amendment {
    object_id: Uuid,
    #[serde(default)]
    rate_changes: Vec<LoanRateChange>,
    #[serde(default)]
    prepayments: Vec<ScheduledLoanPrepayment>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Strategy {
    #[serde(default)]
    amendments: Vec<Amendment>,
    #[serde(default)]
    refinance_chain: Vec<FundingRefinanceStep>,
    allocation: Option<FundingAllocation>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in super::super) struct Request {
    pub(in super::super) revision: i64,
    pub(in super::super) as_of: NaiveDate,
    #[serde(default)]
    amendments: Vec<Amendment>,
    refinance: Option<FundingRefinance>,
    allocation: Option<FundingAllocation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    refinance_chain: Vec<FundingRefinanceStep>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    stress_cases: Vec<stress::Case>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    strategy: Option<Strategy>,
}

#[derive(sqlx::FromRow)]
struct Source {
    id: Uuid,
    label: String,
    kind: String,
    revision: i64,
    settings: Option<Value>,
    archived: bool,
    role: String,
    valid_from: NaiveDate,
    valid_until: Option<NaiveDate>,
    valuation: Option<SqlJson<Money>>,
    owned: bool,
    distributed: bool,
}

fn calculate(input: &FundingInput) -> Result<FundingProjection, ApiError> {
    if input.contracts.is_empty() {
        return Ok(FundingProjection {
            calculation_version: "cfin-exposure-v1",
            basis: "no_dated_contracts",
            as_of: input.as_of,
            contracts: Vec::new(),
            totals: Vec::new(),
            events: Vec::new(),
            days: Vec::new(),
            weeks: Vec::new(),
            months: Vec::new(),
            years: Vec::new(),
        });
    }
    calculate_combined_financing(input).map_err(|error| invalid(&error.to_string()))
}

fn amended_input(
    input: &FundingInput,
    changes: &[Amendment],
    refinance: Option<&FundingRefinance>,
    chain: &[FundingRefinanceStep],
) -> Result<FundingInput, ApiError> {
    let mut next = input.clone();
    let mut ids = BTreeSet::new();
    for row in changes {
        if !ids.insert(row.object_id)
            || row.rate_changes.len() > 100
            || row.prepayments.len() > 100
            || (row.rate_changes.is_empty() && row.prepayments.is_empty())
            || row
                .rate_changes
                .iter()
                .any(|event| event.effective_on <= input.as_of)
            || row
                .prepayments
                .iter()
                .any(|event| event.date <= input.as_of)
        {
            return Err(invalid(
                "Изменения должны относиться к уникальным договорам и будущим датам.",
            ));
        }
        let closes = chain
            .iter()
            .filter(|step| {
                step.targets.iter().any(|target| {
                    target.contract_id == row.object_id.to_string() && target.mode.is_none()
                })
            })
            .map(|step| step.on)
            .min();
        if closes.is_some_and(|on| {
            row.rate_changes
                .iter()
                .any(|event| event.effective_on >= on)
                || row.prepayments.iter().any(|event| event.date >= on)
        }) || refinance.is_some_and(|request| {
            request
                .targets
                .iter()
                .any(|target| target.contract_id == row.object_id.to_string())
                && (row
                    .rate_changes
                    .iter()
                    .any(|event| event.effective_on >= request.on)
                    || row.prepayments.iter().any(|event| event.date >= request.on))
        }) {
            return Err(invalid(
                "Нельзя менять старый договор после даты его закрытия.",
            ));
        }
        let contract = next
            .contracts
            .iter_mut()
            .find(|c| c.id == row.object_id.to_string())
            .ok_or_else(|| invalid("Договор отсутствует в группе."))?;
        contract.terms.rate_changes.extend(&row.rate_changes);
        contract.terms.prepayments.extend(&row.prepayments);
    }
    Ok(next)
}

fn preserves_opening(
    baseline: &FundingProjection,
    result: &FundingProjection,
    as_of: NaiveDate,
) -> Result<(), ApiError> {
    if !baseline
        .events
        .iter()
        .filter(|row| row.date <= as_of)
        .eq(result.events.iter().filter(|row| row.date <= as_of))
        || baseline.contracts.iter().any(|a| {
            result
                .contracts
                .iter()
                .find(|b| b.id == a.id)
                .is_none_or(|b| {
                    a.principal != b.principal
                        || a.accrued_interest != b.accrued_interest
                        || a.annual_percent != b.annual_percent
                })
        })
    {
        return Err(invalid("Изменение затрагивает расчёт до выбранной даты."));
    }
    Ok(())
}

fn alternative(
    input: &FundingInput,
    baseline: &FundingProjection,
    changes: &[Amendment],
    refinance: Option<&FundingRefinance>,
) -> Result<(Option<FundingProjection>, Option<FundingSettlement>), ApiError> {
    if changes.is_empty() && refinance.is_none() {
        return Ok((None, None));
    }
    let next = amended_input(input, changes, refinance, &[])?;
    let (result, settlement) = if let Some(request) = refinance {
        let result = calculate_combined_refinance(&next, request)
            .map_err(|error| invalid(&error.to_string()))?;
        (result.alternative, Some(result.settlement))
    } else {
        (calculate(&next)?, None)
    };
    preserves_opening(baseline, &result, input.as_of)?;
    Ok((Some(result), settlement))
}

pub(super) async fn preview(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path((situation, id)): Path<(Uuid, Uuid)>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let profile = auth::profile(&cabinet, &headers).await?;
    Ok(Json(
        calculate_preview(&cabinet, profile, situation, id, &request).await?,
    ))
}

pub(super) async fn calculate_preview(
    cabinet: &Cabinet,
    profile: Uuid,
    situation: Uuid,
    id: Uuid,
    request: &Request,
) -> Result<Value, ApiError> {
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let computed = compute(&mut tx, profile, situation, id, request).await?;
    tx.commit().await?;
    Ok(computed.report)
}

pub(in super::super) struct Computed {
    pub situation_revision: i64,
    pub baseline: FundingProjection,
    pub alternative: Option<FundingProjection>,
    pub report: Value,
}

pub(in super::super) async fn compute(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    profile: Uuid,
    situation: Uuid,
    id: Uuid,
    request: &Request,
) -> Result<Computed, ApiError> {
    let group = groups::load(tx, profile, situation, id, Some(request.revision)).await?;
    let starts_on: NaiveDate = sqlx::query_scalar(
        "SELECT starts_on FROM financial_situation_revisions
         WHERE profile_id=$1 AND situation_id=$2 AND revision=$3",
    )
    .bind(profile)
    .bind(situation)
    .bind(group.situation_revision)
    .fetch_one(&mut **tx)
    .await?;
    if request.as_of < starts_on {
        return Err(invalid("Дата раньше начала выбранной ситуации."));
    }
    let sources: Vec<Source> = sqlx::query_as(include_str!("preview.sql"))
        .bind(profile)
        .bind(situation)
        .bind(id)
        .bind(group.revision)
        .bind(request.as_of)
        .fetch_all(&mut **tx)
        .await?;
    let mut input = FundingInput {
        as_of: request.as_of,
        contracts: Vec::new(),
    };
    let mut assets = Vec::new();
    let mut asset_values = Vec::new();
    for row in &sources {
        let member = group
            .members
            .iter()
            .find(|m| m.object_id == row.id)
            .ok_or(ApiError::Internal)?;
        if member.role == Role::Asset {
            let active = row.valid_from <= request.as_of
                && row.valid_until.is_none_or(|end| request.as_of < end);
            let value = row
                .valuation
                .as_ref()
                .filter(|_| row.owned && active)
                .map(|v| v.0);
            asset_values.push(value);
            assets.push(
                json!({"id":row.id,"label":row.label,"kind":row.kind,"revision":row.revision,
                "same_date_value":value,"sole_owned":row.owned,"archived":row.archived}),
            );
            continue;
        }
        if !row.owned || row.distributed || !matches!(row.kind.as_str(), "loan" | "mortgage") {
            return Err(invalid(
                "Группа содержит неподдерживаемый договор или договор другого собственника.",
            ));
        }
        let settings = row
            .settings
            .as_ref()
            .ok_or_else(|| invalid("У договора нет условий."))?;
        let terms = scenario_loan(settings, request.as_of.min(Utc::now().date_naive()))?;
        let basis = if settings["loan_origin"] == "original" {
            FundingBasis::Origination
        } else {
            FundingBasis::StatementBalance
        };
        input.contracts.push(FundingContract {
            id: row.id.to_string(),
            label: row.label.clone(),
            basis,
            terms,
            fees: member.fees.clone(),
            fees_complete: member.fees_complete,
        });
    }
    let baseline = calculate(&input)?;
    let mut refinance_chain = Vec::new();
    let mut allocation_after = None;
    let (changes, refinance_settlement, allocation_days) = if let Some(strategy) = &request.strategy
    {
        if !request.amendments.is_empty()
            || request.refinance.is_some()
            || !request.refinance_chain.is_empty()
            || request.allocation.is_some()
            || (strategy.amendments.is_empty()
                && strategy.refinance_chain.is_empty()
                && strategy.allocation.is_none())
        {
            return Err(invalid(
                "Составная стратегия должна задавать единственный порядок изменений.",
            ));
        }
        let next = amended_input(
            &input,
            &strategy.amendments,
            None,
            &strategy.refinance_chain,
        )?;
        let result = calculate_funding_strategy(
            &next,
            &strategy.refinance_chain,
            strategy.allocation.as_ref(),
        )
        .map_err(|error| invalid(&error.to_string()))?;
        preserves_opening(&baseline, &result.alternative, input.as_of)?;
        refinance_chain = result.settlements;
        allocation_after = result.allocation_after;
        (
            Some(result.alternative),
            None,
            strategy.allocation.as_ref().map(|_| result.allocation_days),
        )
    } else if !request.refinance_chain.is_empty() {
        if !request.amendments.is_empty()
            || request.refinance.is_some()
            || request.allocation.is_some()
        {
            return Err(invalid(
                "Сравните цепочку рефинансирования отдельно от других стратегий.",
            ));
        }
        let result = calculate_refinance_chain(&input, &request.refinance_chain)
            .map_err(|error| invalid(&error.to_string()))?;
        refinance_chain = result.settlements;
        (Some(result.alternative), None, None)
    } else if let Some(allocation) = &request.allocation {
        if !request.amendments.is_empty() || request.refinance.is_some() {
            return Err(invalid(
                "Сравните автоматическое распределение отдельно от ручных изменений и рефинансирования.",
            ));
        }
        let result = calculate_funding_allocation(&input, allocation)
            .map_err(|error| invalid(&error.to_string()))?;
        (Some(result.alternative), None, Some(result.days))
    } else {
        let (changes, settlement) = alternative(
            &input,
            &baseline,
            &request.amendments,
            request.refinance.as_ref(),
        )?;
        (changes, settlement, None)
    };
    let reconciliation = sources.iter().filter(|row| row.role == "contract").map(|row| {
        let position = baseline.contracts.iter().find(|p| p.id == row.id.to_string()).ok_or(ApiError::Internal)?;
        let value = row.valuation.as_ref().map(|value| value.0);
        let status = match value {
            Some(money) if money == position.principal => "principal_matches",
            Some(_) => "principal_mismatch",
            None => "no_same_date_valuation",
        };
        Ok(json!({"id":row.id,"label":row.label,"revision":row.revision,"status":status,
            "model_principal":position.principal,"same_date_valuation":value,"archived":row.archived,
            "member_from":row.valid_from,"member_until":row.valid_until,
            "active_on_date":row.valid_from<=request.as_of&&row.valid_until.is_none_or(|end| request.as_of<end)}))
    }).collect::<Result<Vec<_>,ApiError>>()?;
    let deltas: Vec<_> = changes.iter().flat_map(|next| baseline.totals.iter().zip(&next.totals))
        .map(|(a,b)| {
            let money = |value| Money::new(value,a.currency);
            json!({"currency":a.currency,
                "remaining_payments_delta":money(b.remaining_payments.amount-a.remaining_payments.amount),
                "remaining_interest_delta":money(b.remaining_interest.amount-a.remaining_interest.amount),
                "remaining_fees_delta":money(b.remaining_fees.amount-a.remaining_fees.amount),
                "baseline_last_payment":a.last_payment,"alternative_last_payment":b.last_payment})
        }).collect();
    let reconciled_dated = reconciliation
        .iter()
        .all(|row| row["status"] == "principal_matches" && row["active_on_date"] == true);
    let exposure_report =
        exposures::report(tx, profile, situation, &group, &baseline, reconciled_dated).await?;
    let asset_coverage = if group.exposures.is_empty()
        && !asset_values.is_empty()
        && baseline.totals.len() == 1
        && asset_values
            .iter()
            .all(|value| value.is_some_and(|v| v.currency == baseline.totals[0].currency))
    {
        let debt = baseline.totals[0].debt;
        let value: Decimal = asset_values
            .iter()
            .flatten()
            .map(|value| value.amount)
            .sum();
        let ratio =
            (!value.is_zero()).then(|| (debt.amount / value * Decimal::from(100)).round_dp(4));
        Some(
            json!({"asset_value":Money::new(value,debt.currency),"modeled_debt":debt,
            "equity":Money::new(value-debt.amount,debt.currency),"debt_to_value_percent":ratio,
            "basis":"analytical_group_not_legal_collateral"}),
        )
    } else {
        None
    };
    let stress_results = stress::evaluate(
        &request.stress_cases,
        &input,
        &asset_values,
        &exposure_report,
    )?;
    let mut result = json!({"group":group,"baseline":baseline,"alternative":changes,
        "stress_results":stress_results,
        "asset_coverage":asset_coverage,"refinance_settlement":refinance_settlement,
        "allocation_days":allocation_days,"refinance_chain":refinance_chain,
        "exposures":exposure_report.rows,"debt_exposure_totals":exposure_report.totals,
        "debt_exposure_complete":exposure_report.complete,
        "deltas":deltas,"reconciliation":reconciliation,"assets":assets,
        "source_history":"current_contract_settings_not_historical_facts",
        "liquidity_effect":"not_applied","accounting_effect":"none"});
    // Bind the exact server-side input, requested assumptions, and returned
    // calculation, not just revision numbers or a client-supplied result.
    if let Some(boundary) = allocation_after {
        result["strategy_allocation_after"] = json!(boundary);
    }
    let bytes = serde_json::to_vec(&json!({"input":input,"request":request,"result":result}))
        .map_err(|_| ApiError::Internal)?;
    result["preview_token"] = json!(format!("{:x}", Sha256::digest(bytes)));
    Ok(Computed {
        situation_revision: group.situation_revision,
        baseline,
        alternative: changes,
        report: result,
    })
}
