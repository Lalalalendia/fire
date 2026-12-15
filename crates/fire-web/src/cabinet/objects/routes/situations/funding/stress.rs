use std::collections::BTreeSet;

use fire_core::{
    FundingInput, FundingRateShock, Money, calculate_funding_asset_stress,
    calculate_funding_rate_stress,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{ApiError, exposures, invalid};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Case {
    label: String,
    rate_shock: Option<FundingRateShock>,
    asset_drop_bps: Option<u32>,
}

pub(super) fn evaluate(
    cases: &[Case],
    input: &FundingInput,
    assets: &[Option<Money>],
    exposures: &exposures::Report,
) -> Result<Vec<Value>, ApiError> {
    if cases.len() > 8 {
        return Err(invalid("Не более восьми стресс-тестов."));
    }
    let mut labels = BTreeSet::new();
    let mut results = Vec::new();
    for case in cases {
        let title = case.label.trim();
        if title.is_empty()
            || title.chars().count() > 120
            || !labels.insert(title)
            || (case.rate_shock.is_none() && case.asset_drop_bps.is_none())
        {
            return Err(invalid("Проверьте название и параметры стресс-теста."));
        }
        let rates = case
            .rate_shock
            .as_ref()
            .map(|shock| {
                calculate_funding_rate_stress(input, shock)
                    .map_err(|error| invalid(&error.to_string()))
            })
            .transpose()?;
        let asset = if let Some(drop) = case.asset_drop_bps {
            if !exposures.complete
                || exposures.totals.len() != 1
                || assets.is_empty()
                || assets.iter().any(Option::is_none)
            {
                return Err(invalid(
                    "Для стресс-теста активов нужны сверенные долги и оценки всех активов на одну дату в одной валюте.",
                ));
            }
            let debt: Money =
                serde_json::from_value(exposures.totals[0]["bank_debt_subtotal"].clone())
                    .map_err(|_| ApiError::Internal)?;
            let marks: Vec<_> = assets.iter().flatten().copied().collect();
            Some(
                calculate_funding_asset_stress(&marks, debt, drop)
                    .map_err(|error| invalid(&error.to_string()))?,
            )
        } else {
            None
        };
        results.push(json!({"label":title,"assumptions":case,"rate_results":rates,
            "asset_result":asset,"basis":"conditional_baseline_sensitivity","accounting_effect":"none"}));
    }
    Ok(results)
}
