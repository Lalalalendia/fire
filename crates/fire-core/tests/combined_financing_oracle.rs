use chrono::{Datelike, NaiveDate};
use fire_core::{
    Currency, DatedLoanTerms, FundingBasis, FundingContract, FundingEventKind, FundingFee,
    FundingInput, FundingRateStatus, InterestDayCount, LoanKind, LoanPaymentCalendar,
    LoanRateChange, Money, PrepaymentMode, ScheduledLoanPrepayment, calculate_combined_financing,
    dated_loan_schedule,
};
use rust_decimal::Decimal;

fn d(y: i32, m: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, day).unwrap()
}

fn money(amount: i64, currency: Currency) -> Money {
    Money::new(Decimal::from(amount), currency)
}

fn contract(
    id: &str,
    amount: i64,
    rate: u32,
    issue: NaiveDate,
    first: NaiveDate,
    months: u32,
) -> FundingContract {
    FundingContract {
        id: id.into(),
        label: id.into(),
        basis: FundingBasis::Origination,
        terms: DatedLoanTerms {
            principal: money(amount, Currency::Rub),
            annual_percent: Decimal::from(rate),
            rate_changes: vec![],
            prepayments: vec![],
            issued_on: issue,
            first_payment: first,
            payment_day: None,
            months,
            kind: LoanKind::EqualPrincipal,
            day_count: InterestDayCount::Actual365Fixed,
            as_of: None,
            calendar: LoanPaymentCalendar::default(),
        },
        fees: vec![],
        fees_complete: true,
    }
}

#[test]
fn different_dates_rates_terms_and_currency_are_exact() {
    let first = contract("A", 1200, 0, d(2027, 1, 5), d(2027, 2, 5), 2);
    let second = contract("B", 2400, 0, d(2027, 1, 20), d(2027, 2, 20), 4);
    let mut third = contract("USD", 100, 0, d(2027, 1, 20), d(2027, 2, 20), 1);
    third.terms.principal.currency = Currency::Usd;
    let input = FundingInput {
        as_of: d(2027, 3, 5),
        contracts: vec![second, first, third],
    };
    let result = calculate_combined_financing(&input).unwrap();
    let rub = &result.totals[0];
    assert_eq!(rub.original_draws, money(3600, Currency::Rub));
    assert_eq!(rub.principal, money(1800, Currency::Rub));
    assert_eq!(rub.remaining_payments, money(1800, Currency::Rub));
    assert_eq!(rub.last_payment, Some(d(2027, 5, 20)));
    assert_eq!(rub.weighted_annual_percent, Some(Decimal::ZERO));
    let feb: Vec<_> = result
        .events
        .iter()
        .filter(|row| row.date.month() == 2 && row.cash.currency == Currency::Rub)
        .map(|row| (row.date, row.cash.amount))
        .collect();
    assert_eq!(
        feb,
        vec![
            (d(2027, 2, 5), Decimal::from(-600)),
            (d(2027, 2, 20), Decimal::from(-600))
        ]
    );
    assert_eq!(
        result
            .months
            .iter()
            .find(|row| row.month == 2 && row.currency == Currency::Rub)
            .unwrap()
            .payments,
        money(1200, Currency::Rub)
    );
    assert_eq!(result.totals[1].principal, money(0, Currency::Usd));
    assert_eq!(rub.full_schedule_rate.status, FundingRateStatus::Unique);
    assert!(rub.full_schedule_rate.annual_percent.unwrap().abs() < 1e-8);
}

#[test]
fn thirty_year_portfolio_matches_each_original_schedule() {
    let mut a = contract("consumer", 1_000_000, 21, d(2027, 1, 5), d(2027, 2, 5), 60);
    a.terms.kind = LoanKind::Annuity;
    a.terms.rate_changes.push(LoanRateChange {
        effective_on: d(2028, 1, 7),
        annual_percent: Decimal::from(19),
    });
    a.terms.prepayments.push(ScheduledLoanPrepayment {
        date: d(2029, 3, 17),
        amount: money(100_000, Currency::Rub),
        mode: PrepaymentMode::ReduceTerm,
    });
    let mut b = contract(
        "mortgage",
        7_000_000,
        8,
        d(2027, 1, 20),
        d(2027, 2, 20),
        360,
    );
    b.terms.kind = LoanKind::Annuity;
    let mut input = FundingInput {
        as_of: d(2027, 1, 20),
        contracts: vec![a, b],
    };
    let result = calculate_combined_financing(&input).unwrap();
    assert_eq!(result.totals[0].principal, money(8_000_000, Currency::Rub));
    assert_eq!(
        result.totals[0].weighted_annual_percent,
        Some(Decimal::new(9625, 3))
    );
    for source in &input.contracts {
        let mut terms = source.terms.clone();
        terms.as_of = Some(input.as_of);
        let expected = dated_loan_schedule(terms).unwrap();
        let actual: Vec<_> = result
            .events
            .iter()
            .filter(|row| {
                row.contract_id == source.id && row.kind == FundingEventKind::RegularPayment
            })
            .map(|row| {
                (
                    row.date,
                    -row.cash.amount,
                    -row.principal_change.amount,
                    row.interest_paid.amount,
                )
            })
            .collect();
        let oracle: Vec<_> = expected
            .payments
            .iter()
            .map(|row| {
                (
                    row.payment.date,
                    row.payment.payment.amount,
                    row.payment.principal.amount,
                    row.payment.interest.amount,
                )
            })
            .collect();
        assert_eq!(actual, oracle);
    }
    input.as_of = d(2033, 1, 21);
    let later = calculate_combined_financing(&input).unwrap();
    assert_eq!(
        later
            .contracts
            .iter()
            .find(|row| row.id == "consumer")
            .unwrap()
            .principal
            .amount,
        Decimal::ZERO
    );
    assert_eq!(
        later.totals[0].weighted_annual_percent,
        Some(Decimal::from(8))
    );
    assert_eq!(later.totals[0].last_payment, Some(d(2057, 1, 20)));
    assert_eq!(
        later.days.last().unwrap().closing_principal.amount,
        Decimal::ZERO
    );
}

#[test]
fn annual_effective_rate_accounts_for_upfront_fee_and_statement_basis() {
    // Exactly 365 days: 1000 draw minus 100 fee, then 1100 repayment.
    // 1100/900 - 1 = 22.222...%; remaining cost after fee = 10%.
    let mut loan = contract("fee", 1000, 10, d(2027, 1, 1), d(2028, 1, 1), 1);
    loan.fees.push(FundingFee {
        date: d(2027, 1, 1),
        amount: money(100, Currency::Rub),
    });
    let mut input = FundingInput {
        as_of: d(2027, 1, 1),
        contracts: vec![loan],
    };
    let value = calculate_combined_financing(&input).unwrap();
    let t = &value.totals[0];
    assert_eq!(t.scheduled_payments, money(1200, Currency::Rub));
    assert!((t.full_schedule_rate.annual_percent.unwrap() - 22.2222222222).abs() < 1e-8);
    assert!((t.remaining_schedule_rate.annual_percent.unwrap() - 10.0).abs() < 1e-8);
    input.contracts[0].basis = FundingBasis::StatementBalance;
    input.contracts[0].fees_complete = false;
    let value = calculate_combined_financing(&input).unwrap();
    assert_eq!(
        value.totals[0].full_schedule_rate.status,
        FundingRateStatus::IncompleteHistory
    );
    assert_eq!(value.totals[0].original_draws, money(0, Currency::Rub));
    assert_eq!(
        value.totals[0].statement_opening_principal,
        money(1000, Currency::Rub)
    );
    assert!(!value.totals[0].fees_complete);
}

#[test]
fn later_draw_after_repayment_does_not_invent_unique_rate_and_duplicates_fail() {
    let first = contract("first", 1000, 0, d(2027, 1, 1), d(2027, 2, 1), 1);
    let second = contract("second", 1000, 0, d(2027, 3, 1), d(2027, 4, 1), 1);
    let mut input = FundingInput {
        as_of: d(2027, 1, 1),
        contracts: vec![first, second],
    };
    let result = calculate_combined_financing(&input).unwrap();
    assert_eq!(
        result.totals[0].full_schedule_rate.status,
        FundingRateStatus::NonConventional
    );
    input.contracts[1].id = "first".into();
    assert!(calculate_combined_financing(&input).is_err());
    input.contracts[1].id = "second".into();
    input.contracts[1].fees.push(FundingFee {
        date: d(2027, 3, 1),
        amount: money(1, Currency::Usd),
    });
    assert!(calculate_combined_financing(&input).is_err());
}
