//! Explicit column mapping for a single-currency, single-account statement.
use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Deserialize;
use uuid::Uuid;

use super::{Account, ApiError, ResolvedRow};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Delimiter {
    Semicolon,
    Comma,
    Tab,
}

impl Delimiter {
    fn byte(self) -> u8 {
        match self {
            Self::Semicolon => b';',
            Self::Comma => b',',
            Self::Tab => b'\t',
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum DateFormat {
    Iso,
    DayMonthYear,
}

#[derive(Deserialize)]
pub(super) struct Mapping {
    delimiter: Delimiter,
    date_format: DateFormat,
    id: usize,
    date: usize,
    label: usize,
    amount: usize,
    currency_column: Option<usize>,
    pub(super) statement_account: Uuid,
    income_account: Option<Uuid>,
    expense_account: Option<Uuid>,
    #[serde(default)]
    row_accounts: BTreeMap<String, Uuid>,
}

pub(super) fn reader(csv: &str, delimiter: Delimiter) -> Result<csv::Reader<&[u8]>, ApiError> {
    if csv.len() > 48 * 1024 {
        return Err(ApiError::Bad("CSV должен быть не больше 48 КиБ.".into()));
    }
    Ok(csv::ReaderBuilder::new()
        .delimiter(delimiter.byte())
        .trim(csv::Trim::All)
        .from_reader(csv.trim_start_matches('\u{feff}').as_bytes()))
}

pub(super) fn columns(reader: &mut csv::Reader<&[u8]>) -> Result<Vec<String>, ApiError> {
    let headers = reader
        .headers()
        .map_err(|_| ApiError::Bad("Не удалось прочитать заголовок CSV.".into()))?;
    if headers.is_empty()
        || headers.len() > 80
        || headers.iter().any(|name| name.chars().count() > 120)
    {
        return Err(ApiError::Bad(
            "Нужна строка заголовков, не больше 80 колонок по 120 символов.".into(),
        ));
    }
    Ok(headers.iter().map(str::to_owned).collect())
}

fn invalid(line: usize, message: &str) -> ApiError {
    ApiError::Bad(format!("Строка {line}: {message}"))
}

fn amount(text: &str) -> Option<Decimal> {
    let text = text.trim();
    let (sign, text) = if let Some(rest) = text.strip_prefix('-') {
        ("-", rest)
    } else {
        ("", text.strip_prefix('+').unwrap_or(text))
    };
    let mut parts = text.split(['.', ',']);
    let whole = parts.next()?;
    let fraction = parts.next();
    if parts.next().is_some() {
        return None;
    }
    let groups: Vec<_> = whole.split([' ', '\u{a0}', '\u{202f}']).collect();
    if groups
        .iter()
        .any(|group| group.is_empty() || !group.bytes().all(|byte| byte.is_ascii_digit()))
        || (groups.len() > 1
            && (groups[0].len() > 3 || groups[1..].iter().any(|group| group.len() != 3)))
    {
        return None;
    }
    let mut normalized = format!("{sign}{}", groups.concat());
    if let Some(fraction) = fraction {
        if fraction.is_empty()
            || fraction.len() > 2
            || !fraction.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        normalized.push('.');
        normalized.push_str(fraction);
    }
    let value: Decimal = normalized.parse().ok()?;
    (!value.is_zero()).then_some(value.normalize())
}

fn date(text: &str, format: &DateFormat) -> Option<NaiveDate> {
    let pattern = match format {
        DateFormat::Iso => "%Y-%m-%d",
        DateFormat::DayMonthYear => "%d.%m.%Y",
    };
    let date = NaiveDate::parse_from_str(text, pattern).ok()?;
    (date.format(pattern).to_string() == text).then_some(date)
}

fn counterpart(
    accounts: &BTreeMap<Uuid, Account>,
    statement_account: Uuid,
    id: Option<Uuid>,
    kind: &str,
    line: usize,
) -> Result<Uuid, ApiError> {
    let id = id.ok_or_else(|| invalid(line, "выберите счёт для этого направления."))?;
    if id == statement_account
        || !accounts
            .get(&id)
            .is_some_and(|account| account.kind == kind || account.kind == "cash")
    {
        return Err(invalid(
            line,
            "счёт направления должен быть другим доступным счётом нужного типа и валюты.",
        ));
    }
    Ok(id)
}

pub(super) fn rows(
    csv: &str,
    mapping: &Mapping,
    accounts: &BTreeMap<Uuid, Account>,
    currency: &str,
) -> Result<Vec<ResolvedRow>, ApiError> {
    if accounts
        .get(&mapping.statement_account)
        .is_none_or(|account| account.kind != "cash")
    {
        return Err(ApiError::Bad(
            "Выберите доступный денежный счёт в валюте выписки.".into(),
        ));
    }
    let mut reader = reader(csv, mapping.delimiter)?;
    let headers = columns(&mut reader)?;
    let mut selected = vec![mapping.id, mapping.date, mapping.label, mapping.amount];
    selected.extend(mapping.currency_column);
    if selected.iter().any(|index| *index >= headers.len())
        || selected.iter().collect::<BTreeSet<_>>().len() != selected.len()
    {
        return Err(ApiError::Bad(
            "Выберите разные существующие колонки выписки.".into(),
        ));
    }
    if mapping.row_accounts.len() > 300 {
        return Err(ApiError::Bad("Сопоставьте до 300 строк за раз.".into()));
    }
    let mut unused: BTreeSet<_> = mapping.row_accounts.keys().map(String::as_str).collect();
    let mut rows = Vec::new();
    for (index, record) in reader.records().enumerate() {
        let line = index + 2;
        if index >= 300 {
            return Err(ApiError::Bad("Импортируйте до 300 операций за раз.".into()));
        }
        let record = record.map_err(|_| invalid(line, "проверьте структуру CSV."))?;
        if mapping
            .currency_column
            .is_some_and(|index| &record[index] != currency)
        {
            return Err(invalid(line, "валюта не совпадает с валютой счёта."));
        }
        let date = date(&record[mapping.date], &mapping.date_format)
            .ok_or_else(|| invalid(line, "дата не соответствует выбранному формату."))?;
        let amount = amount(&record[mapping.amount]).ok_or_else(|| {
            invalid(
                line,
                "нужна ненулевая сумма со знаком и не более двух знаков после разделителя.",
            )
        })?;
        let source_id = record[mapping.id].to_owned();
        unused.remove(source_id.as_str());
        let explicit = mapping.row_accounts.get(&source_id).copied();
        let (from, to) = if amount.is_sign_negative() {
            (
                mapping.statement_account,
                counterpart(
                    accounts,
                    mapping.statement_account,
                    explicit.or(mapping.expense_account),
                    "expense",
                    line,
                )?,
            )
        } else {
            (
                counterpart(
                    accounts,
                    mapping.statement_account,
                    explicit.or(mapping.income_account),
                    "income",
                    line,
                )?,
                mapping.statement_account,
            )
        };
        rows.push(ResolvedRow {
            id: source_id,
            date,
            label: record[mapping.label].to_owned(),
            from,
            to,
            amount: amount.abs(),
        });
    }
    if !unused.is_empty() {
        return Err(ApiError::Bad(
            "Сопоставление содержит ID, которых нет в выписке.".into(),
        ));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_signed_amounts() {
        for (text, expected) in [
            ("+1 000,20", "1000.2"),
            ("-20,01", "-20.01"),
            ("1\u{202f}234,56", "1234.56"),
            ("0.01", "0.01"),
        ] {
            assert_eq!(amount(text).unwrap().to_string(), expected);
        }
        for text in ["0", "1,234", "1.234,56", "1 00", "1e2", "1.001", "--1", ""] {
            assert!(amount(text).is_none(), "{text}");
        }
    }
}
