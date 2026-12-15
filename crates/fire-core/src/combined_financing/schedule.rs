use chrono::{Days, NaiveDate};
use rust_decimal::Decimal;

use crate::money::check_horizon;
use crate::{CalculationError, Money, dated_loan_schedule};

use super::{FundingBasis, FundingContract, FundingEvent, FundingEventKind, FundingPosition};

pub(super) fn project(
    contract: &FundingContract,
    as_of: NaiveDate,
) -> Result<(FundingPosition, Vec<FundingEvent>), CalculationError> {
    let start = contract.terms.issued_on;
    if contract.basis == FundingBasis::StatementBalance && as_of < start {
        return Err(CalculationError::InvalidDate(
            "дата до подтверждённого остатка",
        ));
    }
    if contract.fees.len() > 128 || contract.terms.rate_changes.len() > 512 {
        return Err(CalculationError::TooManyEvents);
    }
    let currency = contract.terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let zero = money(Decimal::ZERO);
    let mut terms = contract.terms.clone();
    let max = start
        .checked_add_days(Days::new(18_300))
        .unwrap_or(NaiveDate::MAX);
    terms.as_of = Some(as_of.max(start).min(max));
    let schedule = dated_loan_schedule(terms)?;
    let rate_at = |date| {
        contract
            .terms
            .rate_changes
            .iter()
            .filter(|change| change.effective_on <= date)
            .max_by_key(|change| change.effective_on)
            .map_or(contract.terms.annual_percent, |change| {
                change.annual_percent
            })
    };
    let mut rows = Vec::new();
    let event = |date, kind| FundingEvent {
        date,
        contract_id: contract.id.clone(),
        kind,
        cash: zero,
        principal_change: zero,
        interest_paid: zero,
        fee: zero,
        annual_percent: None,
        scheduled_on: None,
        accrual_through: None,
    };
    let mut draw = event(
        start,
        match contract.basis {
            FundingBasis::Origination => FundingEventKind::Draw,
            FundingBasis::StatementBalance => FundingEventKind::StatementOpening,
        },
    );
    draw.principal_change = contract.terms.principal;
    draw.annual_percent = Some(contract.terms.annual_percent);
    if contract.basis == FundingBasis::Origination {
        draw.cash = contract.terms.principal;
    }
    rows.push(draw);
    for row in &schedule.payments {
        let mut out = event(row.payment.date, FundingEventKind::RegularPayment);
        out.cash = money(-row.payment.payment.amount);
        out.principal_change = money(-row.payment.principal.amount);
        out.interest_paid = row.payment.interest;
        out.scheduled_on = Some(row.scheduled_on);
        out.accrual_through = Some(row.accrual_through);
        rows.push(out);
    }
    for row in &schedule.prepayments {
        let p = &row.allocation;
        if !p.excess.amount.is_zero() {
            return Err(CalculationError::InvalidAmount(
                "избыточный досрочный платёж",
            ));
        }
        let mut out = event(p.date, FundingEventKind::Prepayment);
        out.cash = money(-p.amount.amount);
        out.principal_change = money(-p.paid_principal.amount);
        out.interest_paid = p.paid_interest;
        out.accrual_through = Some(p.date);
        rows.push(out);
    }
    let last = rows
        .iter()
        .filter(|row| row.cash.amount.is_sign_negative())
        .map(|row| row.date)
        .max();
    for change in &contract.terms.rate_changes {
        if last.is_some_and(|date| change.effective_on <= date) {
            let mut out = event(change.effective_on, FundingEventKind::RateChange);
            out.annual_percent = Some(change.annual_percent);
            rows.push(out);
        }
    }
    for fee in &contract.fees {
        check_horizon(start, fee.date)?;
        let amount = fee.amount.checked(currency, "комиссия финансирования")?;
        if amount.is_zero() {
            return Err(CalculationError::InvalidAmount("комиссия финансирования"));
        }
        let mut out = event(fee.date, FundingEventKind::Fee);
        out.cash = money(-amount);
        out.fee = fee.amount;
        rows.push(out);
    }
    let principal = if as_of < start {
        zero
    } else {
        schedule.outstanding_principal
    };
    let accrued_interest = if as_of < start {
        zero
    } else {
        schedule.accrued_interest
    };
    let last_payment = rows
        .iter()
        .filter(|row| row.cash.amount.is_sign_negative())
        .map(|row| row.date)
        .max();
    Ok((
        FundingPosition {
            id: contract.id.clone(),
            label: contract.label.clone(),
            basis: contract.basis,
            start,
            currency,
            starting_principal: contract.terms.principal,
            principal,
            accrued_interest,
            annual_percent: (!principal.amount.is_zero()).then(|| rate_at(as_of)),
            last_payment,
            fees_complete: contract.fees_complete,
        },
        rows,
    ))
}
