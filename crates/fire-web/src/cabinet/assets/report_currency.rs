use std::collections::BTreeMap;

use chrono::NaiveDate;
use fire_core::Currency;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::super::{ApiError, fx};
use super::summary::Totals;

pub(super) struct ReportRates {
    currency: Currency,
    rates: BTreeMap<Currency, (fx::Rate, Value)>,
}

pub(super) async fn load_rates(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    date: NaiveDate,
    currency: Currency,
    allow_older: bool,
) -> Result<ReportRates, ApiError> {
    let query = fx::ValuationQuery {
        date,
        currency,
        allow_older,
    };
    let mut rates = BTreeMap::new();
    for base in [
        Currency::Rub,
        Currency::Byn,
        Currency::Kzt,
        Currency::Usd,
        Currency::Eur,
    ] {
        let rate = if base == currency {
            Some((
                fx::Rate::direct(Decimal::ONE),
                json!({"source":"same_currency"}),
            ))
        } else {
            fx::find_rate(tx, owner, fx::code(base), &query).await?
        };
        if let Some(rate) = rate {
            rates.insert(base, rate);
        }
    }
    Ok(ReportRates { currency, rates })
}

impl ReportRates {
    pub(super) fn report(self, source: &BTreeMap<Currency, Totals>) -> Result<Value, ApiError> {
        let mut converted = Totals::default();
        let mut used = Vec::new();
        let mut missing = Vec::new();
        for (&currency, total) in source {
            if total.cash.is_zero()
                && total.assets.is_zero()
                && total.debt.is_zero()
                && total.contract_debt.is_zero()
            {
                continue;
            }
            let Some((rate, provenance)) = self.rates.get(&currency) else {
                missing.push(currency);
                continue;
            };
            converted.cash = add(converted.cash, total.cash, rate)?;
            converted.assets = add(converted.assets, total.assets, rate)?;
            converted.debt = add(converted.debt, total.debt, rate)?;
            converted.contract_debt = add(converted.contract_debt, total.contract_debt, rate)?;
            used.push(json!({"currency":currency,"rate":rate.display,"provenance":provenance}));
        }
        let net = converted
            .assets
            .checked_sub(converted.debt)
            .ok_or_else(fx::conversion_limit)?;
        let subtotal = json!({
            "cash":converted.cash,"assets":converted.assets,"debt":converted.debt,
            "contract_debt":converted.contract_debt,"net":net
        });
        Ok(json!({
            "currency":self.currency,"complete":missing.is_empty(),
            "totals":missing.is_empty().then_some(&subtotal),"valued_subtotal":subtotal,
            "missing_rates":missing,"rates":used
        }))
    }
}

fn add(sum: Decimal, amount: Decimal, rate: &fx::Rate) -> Result<Decimal, ApiError> {
    sum.checked_add(rate.convert(amount)?)
        .ok_or_else(fx::conversion_limit)
}
