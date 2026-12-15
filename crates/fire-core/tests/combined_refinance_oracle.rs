use chrono::NaiveDate;
use fire_core::{
    Currency, DatedLoanTerms, FundingBasis, FundingContract, FundingEventKind, FundingFee,
    FundingInput, FundingPayoffQuote, FundingRefinance, FundingRefinanceStep,
    FundingRefinanceTarget, InterestDayCount, LoanKind, LoanPaymentCalendar, Money, PrepaymentMode,
    calculate_combined_financing, calculate_combined_refinance, calculate_refinance_chain,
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

#[test]
fn partial_then_full_chain_preserves_external_cash_and_all_prior_payments() {
    // At 0%, partial refinancing of 600 leaves 600 on the old
    // 1200 loan. The new 600 loan later combines with the old 600.
    let input = FundingInput {
        as_of: d(1, 2),
        contracts: vec![loan("old", 1200, 0, d(1, 1), d(3, 1), 2)],
    };
    let mut first = loan("intermediate", 600, 0, d(1, 10), d(3, 10), 2);
    first.fees.push(FundingFee {
        date: d(1, 10),
        amount: money(10),
    });
    let mut last = loan("final", 1200, 0, d(2, 1), d(3, 15), 2);
    last.fees.push(FundingFee {
        date: d(2, 1),
        amount: money(20),
    });
    let steps = vec![
        FundingRefinanceStep {
            on: d(1, 10),
            targets: vec![FundingRefinanceTarget {
                contract_id: "old".into(),
                amount: money(600),
                mode: Some(PrepaymentMode::ReducePayment),
            }],
            successor: first,
        },
        FundingRefinanceStep {
            on: d(2, 1),
            targets: vec![
                FundingRefinanceTarget {
                    contract_id: "old".into(),
                    amount: money(600),
                    mode: None,
                },
                FundingRefinanceTarget {
                    contract_id: "intermediate".into(),
                    amount: money(600),
                    mode: None,
                },
            ],
            successor: last,
        },
    ];
    let partial = calculate_refinance_chain(&input, &steps[..1]).unwrap();
    assert_eq!(
        partial.settlements[0].targets[0].remaining_principal,
        money(600)
    );
    assert!(!partial.settlements[0].targets[0].full_close);
    assert_eq!(
        partial
            .alternative
            .events
            .iter()
            .filter(|row| row.contract_id == "old" && row.kind == FundingEventKind::RegularPayment)
            .map(|row| -row.cash.amount)
            .sum::<Decimal>(),
        Decimal::from(600)
    );
    let result = calculate_refinance_chain(&input, &steps).unwrap();
    let r = &result.alternative;
    assert_eq!(r.totals[0].original_draws, money(1200));
    assert_eq!(r.totals[0].scheduled_payments, money(1230));
    assert_eq!(r.totals[0].refinanced_principal, money(1800));
    assert_eq!(r.totals[0].principal, money(1200));
    assert_eq!(r.totals[0].known_fees, money(30));
    assert_eq!(r.days.last().unwrap().closing_principal, money(0));
    for (on, fee) in [(d(1, 10), 10), (d(2, 1), 20)] {
        let day = r.days.iter().find(|row| row.date == on).unwrap();
        assert_eq!(day.draws, money(0));
        assert_eq!(day.payments, money(fee));
        assert_eq!(day.closing_principal, money(1200));
    }
    assert!(
        r.events
            .iter()
            .filter(|row| row.kind == FundingEventKind::RefinancePayoff
                || row.kind == FundingEventKind::RefinanceOpening)
            .all(|row| row.cash.amount.is_zero())
    );
    let mut bad = steps.clone();
    bad.swap(0, 1);
    assert!(calculate_refinance_chain(&input, &bad).is_err());
    let mut bad = steps.clone();
    bad[0].targets[0].amount = money(1200);
    assert!(calculate_refinance_chain(&input, &bad).is_err());
    let mut bad = steps.clone();
    bad[1].successor.id = "intermediate".into();
    assert!(calculate_refinance_chain(&input, &bad).is_err());
    assert!(input.contracts[0].terms.prepayments.is_empty());
}

#[test]
fn partial_refinance_transfers_interest_only_once() {
    let input = FundingInput {
        as_of: d(1, 5),
        contracts: vec![loan("old", 36500, 10, d(1, 1), d(2, 1), 12)],
    };
    let step = FundingRefinanceStep {
        on: d(1, 11),
        targets: vec![FundingRefinanceTarget {
            contract_id: "old".into(),
            amount: money(1100),
            mode: Some(PrepaymentMode::ReducePayment),
        }],
        successor: loan("new", 1100, 0, d(1, 11), d(2, 11), 2),
    };
    let result = calculate_refinance_chain(&input, std::slice::from_ref(&step)).unwrap();
    let target = &result.settlements[0].targets[0];
    assert_eq!(target.principal, money(1000));
    assert_eq!(target.interest, money(100));
    assert_eq!(target.remaining_principal, money(35500));
    let day = result
        .alternative
        .days
        .iter()
        .find(|row| row.date == step.on)
        .unwrap();
    assert_eq!(day.closing_principal, money(36600));
    assert_eq!(day.payments, money(0));
    assert_eq!(day.internal_interest_paid, money(100));
    assert_eq!(
        result.alternative.totals[0].scheduled_payments.amount,
        result.alternative.totals[0].original_draws.amount
            + result.alternative.totals[0].scheduled_interest.amount
    );
    let mut bad = step;
    bad.targets[0].amount = money(100);
    bad.successor.terms.principal = money(100);
    assert!(calculate_refinance_chain(&input, &[bad]).is_err());
}
