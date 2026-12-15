use chrono::NaiveDate;
use fire_core::{
    Currency, DatedLoanTerms, FundingBasis, FundingContract, FundingEventKind, FundingFee,
    FundingInput, FundingPayoffQuote, FundingRefinance, InterestDayCount, LoanKind,
    LoanPaymentCalendar, Money, calculate_combined_financing, calculate_combined_refinance,
};
use rust_decimal::Decimal;

fn d(month: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, month, day).unwrap()
}

fn money(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn loan(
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
            principal: money(amount),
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

fn quote(id: &str, amount: i64) -> FundingPayoffQuote {
    FundingPayoffQuote {
        contract_id: id.into(),
        quote: money(amount),
    }
}

#[test]
fn two_contracts_after_separate_payments_close_without_new_cash() {
    let input = FundingInput {
        as_of: d(1, 10),
        contracts: vec![
            loan("first", 1200, 0, d(1, 1), d(2, 1), 2),
            loan("second", 2400, 0, d(1, 5), d(2, 5), 4),
        ],
    };
    let mut successor = loan("new", 2400, 0, d(2, 10), d(3, 10), 2);
    successor.fees.push(FundingFee {
        date: d(2, 10),
        amount: money(100),
    });
    let request = FundingRefinance {
        on: d(2, 10),
        targets: vec![quote("first", 600), quote("second", 1800)],
        successor,
    };
    let base = calculate_combined_financing(&input).unwrap();
    let result = calculate_combined_refinance(&input, &request).unwrap();
    let r = &result.alternative;
    assert_eq!(r.totals[0].original_draws, money(3600));
    assert_eq!(r.totals[0].principal, base.totals[0].principal);
    assert_eq!(r.totals[0].scheduled_payments, money(3700));
    assert_eq!(r.totals[0].remaining_payments, money(3700));
    assert_eq!(r.totals[0].refinanced_principal, money(2400));
    assert_eq!(r.totals[0].refinanced_interest, money(0));
    let day = r.days.iter().find(|row| row.date == request.on).unwrap();
    assert_eq!(day.draws, money(0));
    assert_eq!(day.payments, money(100));
    assert_eq!(day.principal_paid, money(0));
    assert_eq!(day.internal_principal_paid, money(2400));
    assert_eq!(day.closing_principal, money(2400));
    assert_eq!(
        r.events
            .iter()
            .filter(|row| row.kind == FundingEventKind::RefinancePayoff)
            .count(),
        2
    );
    assert_eq!(
        r.events
            .iter()
            .filter(|row| row.kind == FundingEventKind::RefinanceOpening)
            .count(),
        1
    );
    assert_eq!(result.settlement.new_principal, money(2400));
    assert_eq!(r.days.last().unwrap().closing_principal, money(0));
    assert_eq!(input.contracts.len(), 2);
    assert!(
        input
            .contracts
            .iter()
            .all(|row| row.terms.prepayments.is_empty())
    );
}

#[test]
fn accrued_interest_is_financed_once_and_fee_is_external() {
    // 36500 * 10% * 10/365 = 100. The second loan is interest-free.
    let input = FundingInput {
        as_of: d(1, 5),
        contracts: vec![
            loan("interest", 36500, 10, d(1, 1), d(2, 1), 12),
            loan("zero", 1000, 0, d(1, 1), d(2, 2), 2),
        ],
    };
    let mut successor = loan("new", 37600, 0, d(1, 11), d(2, 11), 1);
    successor.fees.push(FundingFee {
        date: d(1, 11),
        amount: money(20),
    });
    let mut request = FundingRefinance {
        on: d(1, 11),
        targets: vec![quote("interest", 36600), quote("zero", 1000)],
        successor,
    };
    let result = calculate_combined_refinance(&input, &request).unwrap();
    let r = &result.alternative;
    assert_eq!(result.settlement.settled_principal, money(37500));
    assert_eq!(result.settlement.settled_interest, money(100));
    assert_eq!(result.settlement.new_principal, money(37600));
    assert_eq!(r.totals[0].scheduled_interest, money(100));
    assert_eq!(r.totals[0].known_fees, money(20));
    assert_eq!(r.totals[0].scheduled_payments, money(37620));
    assert_eq!(r.totals[0].original_draws, money(37500));
    let day = r.days.iter().find(|row| row.date == request.on).unwrap();
    assert_eq!(day.internal_interest_paid, money(100));
    assert_eq!(day.interest_paid, money(0));
    assert_eq!(day.closing_principal, money(37600));
    request.targets[0].quote = money(36599);
    assert!(calculate_combined_refinance(&input, &request).is_err());
    request.targets[0].quote = money(36600);
    request.successor.terms.principal = money(37601);
    assert!(calculate_combined_refinance(&input, &request).is_err());
    request.successor.terms.principal = money(37600);
    request.targets.push(quote("zero", 1000));
    assert!(calculate_combined_refinance(&input, &request).is_err());
    request.targets.pop();
    request.successor.id = "zero".into();
    assert!(calculate_combined_refinance(&input, &request).is_err());
}
