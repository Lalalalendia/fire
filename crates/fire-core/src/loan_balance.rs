use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

use crate::money::{CalculationError, Currency, Money, check_amount};

pub(crate) const MAX_LOAN_PAYMENTS: usize = 512;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanPayoffPayment {
    pub date: NaiveDate,
    pub amount: Money,
    pub paid_interest: Money,
    pub paid_principal: Money,
    pub remaining_principal: Money,
    pub remaining_interest: Money,
    pub excess: Money,
}

pub(crate) struct LoanBalance {
    pub principal: Decimal,
    pub interest: Decimal,
}

impl LoanBalance {
    pub(crate) fn apply(
        &mut self,
        date: NaiveDate,
        amount: Money,
    ) -> Result<LoanPayoffPayment, CalculationError> {
        let money = |value| Money::new(value, amount.currency);
        let paid_interest = amount.amount.min(self.interest);
        let paid_principal = (amount.amount - paid_interest).min(self.principal);
        self.interest -= paid_interest;
        self.principal -= paid_principal;
        check_amount(self.interest, "начисленные проценты по кредиту")?;
        Ok(LoanPayoffPayment {
            date,
            amount,
            paid_interest: money(paid_interest),
            paid_principal: money(paid_principal),
            remaining_principal: money(self.principal),
            remaining_interest: money(self.interest),
            excess: money(amount.amount - paid_interest - paid_principal),
        })
    }
}

pub(crate) fn check_payment(amount: Money, currency: Currency) -> Result<(), CalculationError> {
    let field = "платёж по кредиту";
    if amount.checked(currency, field)?.is_zero() {
        return Err(CalculationError::InvalidAmount(field));
    }
    Ok(())
}
