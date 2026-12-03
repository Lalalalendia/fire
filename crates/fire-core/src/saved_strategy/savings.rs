use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::Serialize;

use crate::{
    CalculationError, CashEvent, Flow, Money, SavingsInput, SavingsMovement, SavingsPayment,
    calculate_savings_from_ledger, calculate_savings_with_plans,
};

/// History from the actual journal, never a second opening balance. Future
/// movements are supplied separately by each alternative's cash forecast.
#[derive(Clone, Debug, Serialize)]
pub struct SavedSavingsInput {
    pub account: usize,
    pub payout_account: usize,
    pub history: SavingsInput,
}

#[derive(Serialize)]
pub struct SavedSavingsCredit {
    pub date: NaiveDate,
    pub interest: Money,
    pub manual_plan: bool,
}

#[derive(Serialize)]
pub struct SavedSavingsProjection {
    pub account: usize,
    pub payout_account: usize,
    pub added_interest: Money,
    pub pending_interest: Option<Money>,
    pub credits: Vec<SavedSavingsCredit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub(super) fn validate(
    sources: &[SavedSavingsInput],
    openings: &[Money],
    as_of: NaiveDate,
    horizon: NaiveDate,
) -> Result<(), CalculationError> {
    let ids = sources
        .iter()
        .map(|source| source.account)
        .collect::<BTreeSet<_>>();
    if ids.len() != sources.len() || sources.len() > openings.len() {
        return Err(CalculationError::InvalidTerms("набор накопительных счетов"));
    }
    for source in sources {
        let opening = openings
            .get(source.account)
            .ok_or(CalculationError::InvalidTerms("накопительный счёт"))?;
        let payout = openings
            .get(source.payout_account)
            .ok_or(CalculationError::InvalidTerms("счёт выплаты процентов"))?;
        let history = &source.history;
        if history.opening.currency != opening.currency || opening.currency != payout.currency {
            return Err(CalculationError::CurrencyMismatch);
        }
        let same_account = source.account == source.payout_account;
        if same_account != (history.payment == SavingsPayment::MonthlyCapitalization)
            || (!same_account && ids.contains(&source.payout_account))
        {
            return Err(CalculationError::InvalidTerms("маршрут выплаты процентов"));
        }
        if history.through != horizon || history.movements.iter().any(|row| row.date > as_of) {
            return Err(CalculationError::InvalidDate("история накоплений"));
        }
        let mut actual = history.clone();
        actual.through = as_of;
        let actual = calculate_savings_from_ledger(&actual, as_of)?;
        if actual.balance != *opening {
            return Err(CalculationError::InvalidTerms(
                "остаток накопительного счёта",
            ));
        }
    }
    Ok(())
}

pub(super) fn apply(
    sources: &[SavedSavingsInput],
    as_of: NaiveDate,
    plans: &[&[CashEvent]],
    events: &mut [Vec<CashEvent>],
    pooled: &mut Vec<CashEvent>,
) -> Vec<SavedSavingsProjection> {
    let mut results = Vec::with_capacity(sources.len());
    for source in sources {
        let mut input = source.history.clone();
        let currency = input.opening.currency;
        let money = |amount| Money::new(amount, currency);
        // Keep the manual-plan rule of the calendar. Do not mistake a new
        // deposit redemption or an explicit transfer for an interest plan.
        let manual_dates = plans[source.payout_account]
            .iter()
            .filter(|event| {
                event.date > as_of && event.direction == Flow::In && !event.amount.amount.is_zero()
            })
            .map(|event| event.date)
            .collect::<BTreeSet<_>>();
        let mut daily = BTreeMap::<NaiveDate, Decimal>::new();
        for event in events[source.account]
            .iter()
            .filter(|event| event.date > as_of)
        {
            let signed = match event.direction {
                Flow::In => event.amount.amount,
                Flow::Out => -event.amount.amount,
            };
            *daily.entry(event.date).or_default() += signed;
        }
        // Savings use daily closing balances. The account forecast separately
        // checks conservative intraday shortfalls, even when the close is >= 0.
        input.movements.extend(
            daily
                .into_iter()
                .filter(|(_, amount)| !amount.is_zero())
                .map(|(date, amount)| SavingsMovement {
                    date,
                    amount: money(amount.abs()),
                    direction: if amount.is_sign_negative() {
                        Flow::Out
                    } else {
                        Flow::In
                    },
                }),
        );
        let mut result = SavedSavingsProjection {
            account: source.account,
            payout_account: source.payout_account,
            added_interest: money(Decimal::ZERO),
            pending_interest: None,
            credits: Vec::new(),
            error: None,
        };
        match calculate_savings_with_plans(&input, as_of, &manual_dates) {
            Ok(projected) => {
                result.pending_interest = Some(projected.pending_interest);
                for credit in projected.credits.into_iter().filter(|row| row.date > as_of) {
                    let manual_plan = manual_dates.contains(&credit.date);
                    if !manual_plan && !credit.interest.amount.is_zero() {
                        let event = CashEvent {
                            date: credit.date,
                            amount: credit.interest,
                            direction: Flow::In,
                            label: "Проценты накоплений (прогноз)".into(),
                        };
                        result.added_interest.amount += credit.interest.amount;
                        events[source.payout_account].push(event.clone());
                        pooled.push(event);
                    }
                    result.credits.push(SavedSavingsCredit {
                        date: credit.date,
                        interest: credit.interest,
                        manual_plan,
                    });
                }
            }
            Err(error) => {
                // A failed projection is not a zero-rate contract. Preserve
                // the cash/debt scenario, but explicitly mark missing interest.
                result.error = Some(error.to_string());
            }
        }
        results.push(result);
    }
    results
}
