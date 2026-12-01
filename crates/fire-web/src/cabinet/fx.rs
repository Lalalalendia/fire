use std::collections::{BTreeMap, BTreeSet};

use axum::extract::{Json, Path, Query, State};
use axum::http::HeaderMap;
use chrono::{NaiveDate, Utc};
use fire_core::Currency;
use rust_decimal::{Decimal, RoundingStrategy};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use super::{ApiError, Cabinet, auth};

#[derive(Deserialize)]
pub(super) struct NewRate {
    base: Currency,
    quote: Currency,
    starts_on: NaiveDate,
    ends_on: NaiveDate,
    rate: Decimal,
}

#[derive(Deserialize)]
pub(super) struct ValuationQuery {
    pub(super) date: NaiveDate,
    pub(super) currency: Currency,
    #[serde(default)]
    pub(super) allow_older: bool,
}

#[derive(Deserialize)]
pub(super) struct CbrRequest {
    date: NaiveDate,
}

#[derive(Deserialize)]
struct CbrDocument {
    #[serde(rename = "@Date")]
    date: String,
    #[serde(rename = "Valute")]
    values: Vec<CbrCurrency>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CbrCurrency {
    char_code: String,
    nominal: i32,
    value: String,
}

struct CbrRate {
    currency: Currency,
    nominal: i32,
    value: Decimal,
}

pub(super) fn code(currency: Currency) -> &'static str {
    match currency {
        Currency::Rub => "RUB",
        Currency::Byn => "BYN",
        Currency::Kzt => "KZT",
        Currency::Usd => "USD",
        Currency::Eur => "EUR",
    }
}

fn parse(document: &[u8]) -> Result<(NaiveDate, Vec<CbrRate>), ApiError> {
    let (xml, _, _) = encoding_rs::WINDOWS_1251.decode(document);
    let response: CbrDocument = quick_xml::de::from_str(&xml).map_err(|_| ApiError::Source)?;
    let date =
        NaiveDate::parse_from_str(&response.date, "%d.%m.%Y").map_err(|_| ApiError::Source)?;
    let mut rates = Vec::new();
    let mut seen = BTreeSet::new();
    for row in response.values {
        let currency = match row.char_code.as_str() {
            "BYN" => Currency::Byn,
            "KZT" => Currency::Kzt,
            "USD" => Currency::Usd,
            "EUR" => Currency::Eur,
            _ => continue,
        };
        let value: Decimal = row
            .value
            .replace(',', ".")
            .parse()
            .map_err(|_| ApiError::Source)?;
        if row.nominal <= 0 || !rate_valid(value) || !seen.insert(currency) {
            return Err(ApiError::Source);
        }
        rates.push(CbrRate {
            currency,
            nominal: row.nominal,
            value,
        });
    }
    if rates.is_empty() {
        return Err(ApiError::Source);
    }
    Ok((date, rates))
}

fn rate_valid(value: Decimal) -> bool {
    value > Decimal::ZERO
        && value <= Decimal::from(1_000_000_000u32)
        && value.normalize().scale() <= 12
}

pub(super) async fn save(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<NewRate>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    if input.base == input.quote || !rate_valid(input.rate) || input.starts_on > input.ends_on {
        return Err(ApiError::Bad(
            "Проверьте валютную пару, период и курс.".into(),
        ));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO exchange_rate_overrides(profile_id, base_code, quote_code, starts_on, ends_on, rate) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(owner).bind(code(input.base)).bind(code(input.quote)).bind(input.starts_on).bind(input.ends_on).bind(input.rate)
        .fetch_one(&cabinet.pool).await?;
    Ok(Json(json!({"id": id})))
}

pub(super) async fn reset(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let found = sqlx::query("UPDATE exchange_rate_overrides SET reset_at=coalesce(reset_at,now()) WHERE profile_id=$1 AND id=$2")
        .bind(owner).bind(id).execute(&cabinet.pool).await?.rows_affected();
    if found == 0 {
        return Err(ApiError::NotFound);
    }
    Ok(Json(json!({"id": id})))
}

pub(super) async fn fetch_cbr(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<CbrRequest>,
) -> Result<Json<Value>, ApiError> {
    cabinet.check_origin(&headers)?;
    auth::profile(&cabinet, &headers).await?;
    if input.date > Utc::now().date_naive() {
        return Err(ApiError::Bad(
            "Исторический курс загружается на прошедшую дату или сегодня.".into(),
        ));
    }
    let (date, currencies) = store_cbr(&cabinet, input.date).await?;
    Ok(Json(
        json!({"source": "cbr", "effective_on": date, "currencies": currencies}),
    ))
}

pub(super) async fn sync_daily(cabinet: Cabinet) {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
    while let Some(day) = next_missing_day(&cabinet, &mut interval).await {
        match store_cbr(&cabinet, day).await {
            Ok((actual, count)) => {
                eprintln!("FIRE rates: loaded {count} currency rates effective {actual}");
                // The official source may return the preceding rate on a non-publication day.
                // Recheck it on the next interval so a publication later today is picked up.
            }
            Err(_) => eprintln!("FIRE rates: official daily update failed for {day}"),
        }
    }
}

async fn next_missing_day(
    cabinet: &Cabinet,
    interval: &mut tokio::time::Interval,
) -> Option<NaiveDate> {
    loop {
        interval.tick().await;
        let today = (Utc::now() + chrono::Duration::hours(3)).date_naive();
        match sqlx::query_scalar::<_, i64>(
            "SELECT count(DISTINCT currency) FROM cbr_exchange_rates WHERE effective_on=$1",
        )
        .bind(today)
        .fetch_one(&cabinet.pool)
        .await
        {
            Ok(4..) => (),
            Ok(_) => return Some(today),
            Err(sqlx::Error::PoolClosed) => return None,
            Err(_) => eprintln!("FIRE rates: could not check the currency reference"),
        }
    }
}

async fn store_cbr(
    cabinet: &Cabinet,
    requested: NaiveDate,
) -> Result<(NaiveDate, usize), ApiError> {
    let _permit = cabinet
        .source_slots
        .try_acquire()
        .map_err(|_| ApiError::Busy)?;
    let mut response = cabinet
        .http
        .get("https://www.cbr.ru/scripts/XML_daily.asp")
        .query(&[("date_req", requested.format("%d/%m/%Y").to_string())])
        .send()
        .await
        .map_err(|_| ApiError::Source)?
        .error_for_status()
        .map_err(|_| ApiError::Source)?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ApiError::Source)? {
        if body.len() + chunk.len() > 256 * 1024 {
            return Err(ApiError::Source);
        }
        body.extend_from_slice(&chunk);
    }
    let (date, rates) = parse(&body)?;
    if date > requested {
        return Err(ApiError::Source);
    }
    let mut tx = cabinet.pool.begin().await?;
    for rate in &rates {
        sqlx::query("INSERT INTO cbr_exchange_rates(effective_on,currency,nominal,value_rub) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
            .bind(date).bind(code(rate.currency)).bind(rate.nominal).bind(rate.value).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok((date, rates.len()))
}

pub(super) async fn valuation(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Query(query): Query<ValuationQuery>,
) -> Result<Json<Value>, ApiError> {
    let owner = auth::profile(&cabinet, &headers).await?;
    let mut tx = cabinet.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let balances: Vec<(String, Decimal)> = sqlx::query_as(
        "SELECT a.currency, coalesce(sum(e.amount) FILTER (WHERE o.happened_on <= $2),0)
         FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.profile_id=a.profile_id AND e.account_id=a.id
         LEFT JOIN ledger_operations o ON o.profile_id=e.profile_id AND o.id=e.operation_id
         WHERE a.profile_id=$1 AND a.kind IN ('cash','asset','debt') GROUP BY a.currency ORDER BY a.currency",
    ).bind(owner).bind(query.date).fetch_all(&mut *tx).await?;

    let mut total = Decimal::ZERO;
    let mut complete = true;
    let mut details = Vec::new();
    for (base, amount) in balances {
        let result = if amount.is_zero() || base == code(query.currency) {
            Some((Decimal::ONE, json!({"source": "same_currency"})))
        } else {
            find_rate(&mut tx, owner, &base, &query).await?
        };
        let mut item = json!({"currency": base, "amount": amount, "converted": null, "rate": null, "provenance": null});
        if let Some((rate, provenance)) = result {
            let converted = convert(amount, rate)?;
            total = total.checked_add(converted).ok_or_else(conversion_limit)?;
            item["converted"] = json!(converted);
            item["rate"] = json!(rate);
            item["provenance"] = provenance;
        } else {
            complete = false;
        }
        details.push(item);
    }
    tx.commit().await?;
    Ok(Json(
        json!({"date": query.date, "currency": query.currency, "complete": complete,
        "total": complete.then_some(total), "valued_subtotal": total, "balances": details}),
    ))
}

pub(super) fn convert(amount: Decimal, rate: Decimal) -> Result<Decimal, ApiError> {
    amount
        .checked_mul(rate)
        .map(|amount| amount.round_dp_with_strategy(2, RoundingStrategy::MidpointAwayFromZero))
        .ok_or_else(conversion_limit)
}

pub(super) fn conversion_limit() -> ApiError {
    ApiError::Bad("Сумма после переоценки слишком велика.".into())
}

pub(super) async fn find_rate(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    base: &str,
    query: &ValuationQuery,
) -> Result<Option<(Decimal, Value)>, ApiError> {
    let quote = code(query.currency);
    let manual: Option<(i64, Decimal, NaiveDate, NaiveDate)> = sqlx::query_as(
        "SELECT id,rate,starts_on,ends_on FROM exchange_rate_overrides
         WHERE profile_id=$1 AND base_code=$2 AND quote_code=$3 AND reset_at IS NULL AND $4 BETWEEN starts_on AND ends_on
         ORDER BY (starts_on=ends_on) DESC,id DESC LIMIT 1",
    ).bind(owner).bind(base).bind(quote).bind(query.date).fetch_optional(&mut **tx).await?;
    if let Some((id, rate, starts_on, ends_on)) = manual {
        return Ok(Some((
            rate,
            json!({"source": "manual", "id": id, "starts_on": starts_on, "ends_on": ends_on}),
        )));
    }

    let currencies: Vec<_> = [base, quote]
        .into_iter()
        .filter(|currency| *currency != "RUB")
        .collect();
    let date: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT effective_on FROM cbr_exchange_rates WHERE currency=ANY($1)
         AND (effective_on=$2 OR ($3 AND effective_on<$2))
         GROUP BY effective_on HAVING count(DISTINCT currency)=$4 ORDER BY effective_on DESC LIMIT 1",
    ).bind(&currencies).bind(query.date).bind(query.allow_older).bind(currencies.len() as i64)
    .fetch_optional(&mut **tx).await?;
    let Some(date) = date else {
        return Ok(None);
    };
    let rows: Vec<(String, i64, i32, Decimal)> = sqlx::query_as(
        "SELECT DISTINCT ON (currency) currency,id,nominal,value_rub FROM cbr_exchange_rates
         WHERE currency=ANY($1) AND effective_on=$2 ORDER BY currency,id DESC",
    )
    .bind(&currencies)
    .bind(date)
    .fetch_all(&mut **tx)
    .await?;
    let rub_values: BTreeMap<_, _> = rows
        .iter()
        .map(|(currency, _, nominal, rate)| (currency.as_str(), *rate / Decimal::from(*nominal)))
        .chain([("RUB", Decimal::ONE)])
        .collect();
    let rate = rub_values
        .get(base)
        .zip(rub_values.get(quote))
        .and_then(|(base, quote)| base.checked_div(*quote))
        .ok_or(ApiError::Source)?;
    let ids: Vec<_> = rows.into_iter().map(|(_, id, _, _)| id).collect();
    Ok(Some((
        rate,
        json!({"source": "cbr", "effective_on": date, "ids": ids}),
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cbr_data_keeps_nominal_and_effective_date() {
        let xml = br#"<ValCurs Date="27.11.2026"><Valute ID="a"><CharCode>KZT</CharCode><Nominal>100</Nominal><Value>17,4500</Value></Valute><Valute ID="b"><CharCode>USD</CharCode><Nominal>1</Nominal><Value>90,2500</Value></Valute></ValCurs>"#;
        let (date, rates) = parse(xml).unwrap();
        assert_eq!(date.to_string(), "2026-11-27");
        assert_eq!(rates[0].currency, Currency::Kzt);
        assert_eq!(
            rates[0].value / Decimal::from(rates[0].nominal),
            "0.1745".parse::<Decimal>().unwrap()
        );
        assert_eq!(rates[1].value, "90.25".parse::<Decimal>().unwrap());
    }
}

#[derive(Deserialize)]
pub(super) struct ExchangeInput {
    id: Uuid,
    happened_on: NaiveDate,
    pay_from: Uuid,
    receive_to: Uuid,
    paid: Decimal,
    received: Decimal,
    fee: Decimal,
}

pub(super) async fn exchange(
    State(cabinet): State<Cabinet>,
    headers: HeaderMap,
    Json(input): Json<ExchangeInput>,
) -> Result<Json<Value>, ApiError> {
    use super::ledger::{Entry, NewOperation, write_operation};

    cabinet.check_origin(&headers)?;
    let owner = auth::profile(&cabinet, &headers).await?;
    let limit = Decimal::from(1_000_000_000_000u64);
    if input.paid <= Decimal::ZERO
        || input.received <= Decimal::ZERO
        || input.fee < Decimal::ZERO
        || [input.paid, input.received, input.fee]
            .iter()
            .any(|value| *value > limit || value.normalize().scale() > 2)
        || input.paid + input.fee > limit
        || input.pay_from == input.receive_to
    {
        return Err(ApiError::Bad(
            "Проверьте счета, суммы обмена и комиссию.".into(),
        ));
    }
    let mut tx = cabinet.pool.begin().await?;
    let rows: Vec<(Uuid,String)> = sqlx::query_as(
        "SELECT id,currency FROM ledger_accounts WHERE profile_id=$1 AND id=ANY($2) AND kind='cash'",
    ).bind(owner).bind([input.pay_from,input.receive_to]).fetch_all(&mut *tx).await?;
    let currencies: BTreeMap<_, _> = rows.into_iter().collect();
    let paid_currency = currencies.get(&input.pay_from).ok_or(ApiError::NotFound)?;
    let received_currency = currencies
        .get(&input.receive_to)
        .ok_or(ApiError::NotFound)?;
    if paid_currency == received_currency {
        return Err(ApiError::Bad(
            "Для обмена укажите счета в разных валютах.".into(),
        ));
    }
    // Acquire the same two currency accounts in a stable order.
    let mut ordered = [paid_currency, received_currency];
    ordered.sort();
    let mut clearing = BTreeMap::new();
    for currency in ordered {
        let id = system_account(
            &mut tx,
            owner,
            currency,
            "fx_clearing",
            "equity",
            "Расчёты по обмену валют",
        )
        .await?;
        clearing.insert(currency.as_str(), id);
    }
    let mut entries = vec![
        Entry {
            account_id: input.pay_from,
            amount: -(input.paid + input.fee),
        },
        Entry {
            account_id: clearing[paid_currency.as_str()],
            amount: input.paid,
        },
        Entry {
            account_id: input.receive_to,
            amount: input.received,
        },
        Entry {
            account_id: clearing[received_currency.as_str()],
            amount: -input.received,
        },
    ];
    if !input.fee.is_zero() {
        let id = system_account(
            &mut tx,
            owner,
            paid_currency,
            "fx_fee",
            "expense",
            "Комиссии обмена валют",
        )
        .await?;
        entries.push(Entry {
            account_id: id,
            amount: input.fee,
        });
    }
    write_operation(
        &mut tx,
        owner,
        NewOperation {
            id: input.id,
            happened_on: input.happened_on,
            label: "Обмен валюты".into(),
            entries,
        },
    )
    .await?;
    sqlx::query("INSERT INTO exchange_operations(profile_id,operation_id,paid_amount,received_amount,fee,paid_currency,received_currency)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING")
        .bind(owner).bind(input.id).bind(input.paid).bind(input.received).bind(input.fee)
        .bind(paid_currency).bind(received_currency).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"id":input.id,"rate":input.received/input.paid,
        "paid_currency":paid_currency,"received_currency":received_currency})))
}

async fn system_account(
    tx: &mut Transaction<'_, Postgres>,
    owner: Uuid,
    currency: &str,
    key: &str,
    kind: &str,
    label: &str,
) -> Result<Uuid, ApiError> {
    sqlx::query_scalar(
        "INSERT INTO ledger_accounts(profile_id,id,label,currency,kind,system_key) VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(profile_id,currency,system_key) WHERE system_key IS NOT NULL DO UPDATE SET system_key=EXCLUDED.system_key
         RETURNING id",
    ).bind(owner).bind(Uuid::new_v4()).bind(label).bind(currency).bind(kind).bind(key)
    .fetch_one(&mut **tx).await.map_err(ApiError::from)
}
