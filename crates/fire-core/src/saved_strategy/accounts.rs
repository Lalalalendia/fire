use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Serialize;

use super::{SavedSavingsInput, SavedSavingsProjection, SavedStrategyInput, savings};
use crate::money::check_amount;
use crate::{CalculationError, CashEvent, Flow, Forecast, Money, forecast};

#[derive(Serialize)]
pub struct SavedAccountInput {
    pub opening: Money,
    pub other_plans: Vec<CashEvent>,
}

/// An explicit hypothetical transfer, shared by every alternative.
#[derive(Clone, Debug, Serialize)]
pub struct SavedTransfer {
    pub date: NaiveDate,
    pub from: usize,
    pub to: usize,
    pub amount: Money,
}

#[derive(Default, Serialize)]
pub struct SavedAccountScope {
    /// Additional accounts in the funding account's currency.
    pub extra_accounts: Vec<SavedAccountInput>,
    /// Account index per loan, with index zero denoting the funding account.
    /// Empty is the legacy scope, where every loan belongs to account zero.
    pub loan_accounts: Vec<usize>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub transfers: Vec<SavedTransfer>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub savings: Vec<SavedSavingsInput>,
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
        if scope.transfers.len() > 8 {
            return Err(CalculationError::TooManyEvents);
        }
        for transfer in &scope.transfers {
            if transfer.from == transfer.to
                || transfer.from > scope.extra_accounts.len()
                || transfer.to > scope.extra_accounts.len()
            {
                return Err(CalculationError::InvalidTerms("счета перевода"));
            }
            if !(decision_on..=input.horizon).contains(&transfer.date) {
                return Err(CalculationError::InvalidDate("дата перевода"));
            }
            if transfer
                .amount
                .checked(currency, "сумма перевода")?
                .is_zero()
            {
                return Err(CalculationError::InvalidAmount("сумма перевода"));
            }
        }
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
        let openings = std::iter::once(input.opening)
            .chain(scope.extra_accounts.iter().map(|account| account.opening))
            .collect::<Vec<_>>();
        savings::validate(&scope.savings, &openings, input.as_of, input.horizon)?;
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
        mut events: Vec<Vec<CashEvent>>,
    ) -> Result<(Forecast, Vec<Forecast>, Vec<SavedSavingsProjection>), CalculationError> {
        if events.iter().map(Vec::len).sum::<usize>() + 2 * self.scope.transfers.len() > 4096 {
            return Err(CalculationError::TooManyEvents);
        }
        // A transfer conserves total money. Exclude both legs from the
        // aggregate BEFORE adding them to the individual account projections.
        // Otherwise out-before-in would invent an aggregate intraday dip.
        let mut pooled = events.iter().flatten().cloned().collect::<Vec<_>>();
        for transfer in &self.scope.transfers {
            for (index, direction, label) in [
                (transfer.from, Flow::Out, "Сценарный перевод: списание"),
                (transfer.to, Flow::In, "Сценарный перевод: зачисление"),
            ] {
                events[index].push(CashEvent {
                    date: transfer.date,
                    direction,
                    amount: transfer.amount,
                    label: label.into(),
                });
            }
        }
        let plans = std::iter::once(self.input.other_plans.as_slice())
            .chain(
                self.scope
                    .extra_accounts
                    .iter()
                    .map(|account| account.other_plans.as_slice()),
            )
            .collect::<Vec<_>>();
        let interest = savings::apply(
            &self.scope.savings,
            self.input.as_of,
            &plans,
            &mut events,
            &mut pooled,
        );
        if events.iter().map(Vec::len).sum::<usize>() > 4096 {
            return Err(CalculationError::TooManyEvents);
        }
        let total = forecast(&[self.total_opening], &[self.input.reserve], &pooled)?;
        if self.scope.extra_accounts.is_empty() {
            return Ok((total, vec![], interest));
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
        // The aggregate does not certify the solvency of individual accounts.
        Ok((total, separate, interest))
    }
}
