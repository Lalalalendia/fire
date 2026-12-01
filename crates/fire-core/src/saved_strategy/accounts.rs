use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Serialize;

use super::SavedStrategyInput;
use crate::money::check_amount;
use crate::{CalculationError, CashEvent, Flow, Forecast, Money, forecast};

#[derive(Serialize)]
pub struct SavedAccountInput {
    pub opening: Money,
    pub other_plans: Vec<CashEvent>,
}

#[derive(Default, Serialize)]
pub struct SavedAccountScope {
    /// Additional accounts in the funding account's currency.
    pub extra_accounts: Vec<SavedAccountInput>,
    /// Account index per loan, with index zero denoting the funding account.
    /// Empty is the legacy scope, where every loan belongs to account zero.
    pub loan_accounts: Vec<usize>,
}

pub(super) struct AccountProjection<'a> {
    pub input: &'a SavedStrategyInput,
    pub decision_on: NaiveDate,
    scope: &'a SavedAccountScope,
    total_opening: Money,
}

impl<'a> AccountProjection<'a> {
    pub fn new(
        input: &'a SavedStrategyInput,
        scope: &'a SavedAccountScope,
        decision_on: NaiveDate,
        loan_count: usize,
    ) -> Result<Self, CalculationError> {
        if scope.extra_accounts.len() > 3
            || (!scope.loan_accounts.is_empty() && scope.loan_accounts.len() != loan_count)
            || scope
                .loan_accounts
                .iter()
                .any(|&i| i > scope.extra_accounts.len())
            || (!scope.extra_accounts.is_empty() && scope.loan_accounts.is_empty())
        {
            return Err(CalculationError::InvalidTerms("набор счетов и кредитов"));
        }
        let currency = input.opening.currency;
        let mut total = Decimal::ZERO;
        let mut event_count = 0;
        for (opening, plans) in std::iter::once((input.opening, &input.other_plans)).chain(
            scope
                .extra_accounts
                .iter()
                .map(|account| (account.opening, &account.other_plans)),
        ) {
            if opening.currency != currency {
                return Err(CalculationError::CurrencyMismatch);
            }
            check_amount(opening.amount.abs(), "начальный остаток счёта")?;
            total += opening.amount;
            event_count += plans.len() + 1;
            if event_count > 4096 {
                return Err(CalculationError::TooManyEvents);
            }
            for plan in plans {
                plan.amount.checked(currency, "сумма плана")?;
                if !(decision_on..=input.horizon).contains(&plan.date) {
                    return Err(CalculationError::InvalidDate("дата плана"));
                }
            }
        }
        check_amount(total.abs(), "общий начальный остаток")?;
        Ok(Self {
            input,
            decision_on,
            scope,
            total_opening: Money::new(total, currency),
        })
    }

    pub fn loan_account(&self, index: usize) -> usize {
        self.scope.loan_accounts.get(index).copied().unwrap_or(0)
    }

    pub fn events(&self) -> Vec<Vec<CashEvent>> {
        std::iter::once(&self.input.other_plans)
            .chain(
                self.scope
                    .extra_accounts
                    .iter()
                    .map(|account| &account.other_plans),
            )
            .map(|plans| {
                let mut events = plans.clone();
                events.push(CashEvent {
                    date: self.input.as_of,
                    direction: Flow::In,
                    amount: Money::new(Decimal::ZERO, self.input.opening.currency),
                    label: "Остаток по журналу".into(),
                });
                events
            })
            .collect()
    }

    pub fn forecasts(
        &self,
        events: Vec<Vec<CashEvent>>,
    ) -> Result<(Forecast, Vec<Forecast>), CalculationError> {
        if events.iter().map(Vec::len).sum::<usize>() > 4096 {
            return Err(CalculationError::TooManyEvents);
        }
        if self.scope.extra_accounts.is_empty() {
            return Ok((
                forecast(&[self.input.opening], &[self.input.reserve], &events[0])?,
                vec![],
            ));
        }
        let separate = std::iter::once(self.input.opening)
            .chain(
                self.scope
                    .extra_accounts
                    .iter()
                    .map(|account| account.opening),
            )
            .zip(&events)
            .enumerate()
            .map(|(index, (opening, events))| {
                let reserve = if index == 0 {
                    self.input.reserve
                } else {
                    Money::new(Decimal::ZERO, opening.currency)
                };
                forecast(&[opening], &[reserve], events)
            })
            .collect::<Result<Vec<_>, _>>()?;
        // This is a nominal aggregate, not proof that funds are available
        // on the account where an obligation is due.
        let pooled = events.into_iter().flatten().collect::<Vec<_>>();
        let total = forecast(&[self.total_opening], &[self.input.reserve], &pooled)?;
        Ok((total, separate))
    }
}
