use std::collections::BTreeSet;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::distributed_loan::DistributedLoanTerms;
use crate::money::{check_amount, check_horizon};
use crate::{CalculationError, Money};

pub const MAX_STATEMENT_ROWS: usize = 200;

/// A stable bank-provided identity, scoped to one bank loan.
/// Amounts describe only the bank's actual principal and interest application.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DistributedStatementPayment {
    pub external_id: String,
    pub date: NaiveDate,
    pub principal: Money,
    pub interest: Money,
}

pub fn validate_statement_id(id: &str) -> Result<(), CalculationError> {
    if id.is_empty()
        || id.len() > 128
        || id.trim() != id
        || id.chars().any(char::is_control)
    {
        return Err(CalculationError::InvalidTerms("идентификатор операции банка"));
    }
    Ok(())
}

pub fn validate_statement_payments(
    loan: &DistributedLoanTerms,
    rows: &[DistributedStatementPayment],
) -> Result<(), CalculationError> {
    if rows.len() > MAX_STATEMENT_ROWS {
        return Err(CalculationError::TooManyEvents);
    }
    if rows.is_empty() {
        return Err(CalculationError::InvalidTerms("пустая банковская выписка"));
    }
    let currency = loan.principal.currency;
    let mut ids = BTreeSet::new();
    for row in rows {
        validate_statement_id(&row.external_id)?;
        if !ids.insert(row.external_id.as_str()) {
            return Err(CalculationError::InvalidTerms("повтор операции в выписке"));
        }
        check_horizon(loan.balance_on, row.date)?;
        let principal = row.principal.checked(currency, "тело платежа из выписки")?;
        let interest = row.interest.checked(currency, "проценты из выписки")?;
        let total = principal + interest;
        check_amount(total, "сумма платежа из выписки")?;
        if total.is_zero() {
            return Err(CalculationError::InvalidAmount("сумма платежа из выписки"));
        }
    }
    Ok(())
}

/// Exact component-level candidates in this snapshot. No automatic match,
/// no tolerance and no inference from the aggregate payment amount.
pub fn statement_payment_candidates(
    loan: &DistributedLoanTerms,
    row: &DistributedStatementPayment,
) -> Vec<usize> {
    loan.payments
        .iter()
        .enumerate()
        .filter(|(_, payment)| {
            payment.date == row.date
                && payment.bank_principal == row.principal
                && payment.bank_interest == row.interest
        })
        .map(|(index, _)| index)
        .collect()
}
