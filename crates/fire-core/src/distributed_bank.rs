use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::money::{check_horizon, round_money};
use crate::{CalculationError, Money};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedBankExpected {
    pub as_of: NaiveDate,
    pub principal: Money,
    pub accrued_interest: Money,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedBankNextPayment {
    pub date: NaiveDate,
    pub amount: Money,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedBankObservation {
    pub as_of: NaiveDate,
    pub principal: Money,
    /// Unpaid accrued interest, not total interest paid or future interest.
    #[serde(default)]
    pub accrued_interest: Option<Money>,
    /// Information from the statement, not an internally verified schedule.
    #[serde(default)]
    pub next_payment: Option<DistributedBankNextPayment>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DistributedBankCheckStatus {
    Match,
    PrincipalOnly,
    Mismatch,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DistributedBankCheck {
    pub expected: DistributedBankExpected,
    pub observed: DistributedBankObservation,
    /// Bank minus calculated amount; signed and exact to the minor unit.
    pub principal_delta: Money,
    pub interest_delta: Option<Money>,
    pub status: DistributedBankCheckStatus,
}

/// Compare independent statement amounts to one dated calculation snapshot.
/// An omitted interest amount is unknown, not zero. Nothing is reallocated.
pub fn reconcile_distributed_bank(
    expected: DistributedBankExpected,
    observed: DistributedBankObservation,
) -> Result<DistributedBankCheck, CalculationError> {
    if expected.as_of != observed.as_of {
        return Err(CalculationError::InvalidDate("дата банковской сверки"));
    }
    let currency = expected.principal.currency;
    let principal = expected.principal.checked(currency, "расчётный долг")?;
    let interest = expected
        .accrued_interest
        .checked(currency, "расчётные проценты")?;
    let bank_principal = observed.principal.checked(currency, "банковский долг")?;
    let bank_interest = observed
        .accrued_interest
        .map(|amount| amount.checked(currency, "банковские проценты"))
        .transpose()?;
    if let Some(payment) = observed.next_payment {
        check_horizon(observed.as_of, payment.date)?;
        if payment
            .amount
            .checked(currency, "следующий платёж по выписке")?
            .is_zero()
        {
            return Err(CalculationError::InvalidAmount(
                "следующий платёж по выписке",
            ));
        }
    }

    let principal_delta = Money::new(round_money(bank_principal - principal), currency);
    let interest_delta =
        bank_interest.map(|amount| Money::new(round_money(amount - interest), currency));
    let status = if !principal_delta.amount.is_zero()
        || interest_delta.is_some_and(|delta| !delta.amount.is_zero())
    {
        DistributedBankCheckStatus::Mismatch
    } else if interest_delta.is_none() {
        DistributedBankCheckStatus::PrincipalOnly
    } else {
        DistributedBankCheckStatus::Match
    };

    Ok(DistributedBankCheck {
        expected,
        observed,
        principal_delta,
        interest_delta,
        status,
    })
}
