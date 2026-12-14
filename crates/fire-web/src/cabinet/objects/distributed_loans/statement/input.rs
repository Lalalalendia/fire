use chrono::NaiveDate;
use fire_core::{Currency, DistributedStatementPayment, MAX_STATEMENT_ROWS, Money};
use rust_decimal::Decimal;
use serde::Deserialize;

use super::ApiError;

const MAX_CSV_BYTES: usize = 128 * 1024;

#[derive(Deserialize)]
#[serde(tag = "format", rename_all = "snake_case")]
pub(super) enum StatementInput {
    Json {
        rows: Vec<DistributedStatementPayment>,
    },
    Csv {
        csv: String,
    },
}

#[derive(Deserialize)]
struct CsvRow {
    external_id: String,
    date: NaiveDate,
    principal: Decimal,
    interest: Decimal,
    currency: Currency,
}

impl StatementInput {
    pub(super) fn into_rows(self) -> Result<Vec<DistributedStatementPayment>, ApiError> {
        match self {
            Self::Json { rows } => Ok(rows),
            Self::Csv { csv } => parse_csv(&csv),
        }
    }
}

fn parse_csv(input: &str) -> Result<Vec<DistributedStatementPayment>, ApiError> {
    let bad = || ApiError::Bad("Неверный формат CSV банковской выписки.".into());
    if input.len() > MAX_CSV_BYTES {
        return Err(bad());
    }
    let mut reader = csv::Reader::from_reader(input.as_bytes());
    if !reader.headers().map_err(|_| bad())?.iter().eq([
        "external_id",
        "date",
        "principal",
        "interest",
        "currency",
    ]) {
        return Err(bad());
    }
    let mut rows = Vec::new();
    for row in reader.deserialize::<CsvRow>() {
        if rows.len() == MAX_STATEMENT_ROWS {
            return Err(ApiError::Bad("Не более 200 операций за импорт.".into()));
        }
        let row = row.map_err(|_| bad())?;
        rows.push(DistributedStatementPayment {
            external_id: row.external_id,
            date: row.date,
            principal: Money::new(row.principal, row.currency),
            interest: Money::new(row.interest, row.currency),
        });
    }
    Ok(rows)
}
