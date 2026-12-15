use chrono::NaiveDate;
use fire_core::{
    Currency, DatedLoanTerms, FundingAllocation, FundingAllocationStrategy, FundingBasis,
    FundingBudget, FundingContract, FundingInput, InterestDayCount, LoanKind, LoanPaymentCalendar,
    Money, PrepaymentMode, calculate_funding_allocation,
};
use rust_decimal::Decimal;

fn d(month: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, month, day).unwrap()
}

fn money(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn loan(id: &str, amount: i64, rate: u32, first: NaiveDate, months: u32) -> FundingContract {
    FundingContract {
        id: id.into(),
        label: id.into(),
        basis: FundingBasis::Origination,
        terms: DatedLoanTerms {
            principal: money(amount),
            annual_percent: Decimal::from(rate),
            rate_changes: vec![],
            prepayments: vec![],
            issued_on: d(1, 1),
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
fn explicit_budget_and_freed_payments_recycle_without_double_spending() {
    // At zero interest, 1200/2=600 and 2400/4=600. Pay the first
    // off on Jan 10, reuse its two freed payments on Feb 5 and Mar 5.
    let input = FundingInput {
        as_of: d(1, 2),
        contracts: vec![
            loan("small", 1200, 0, d(2, 5), 2),
            loan("large", 2400, 0, d(2, 20), 4),
        ],
    };
    let request = FundingAllocation {
        contract_ids: vec!["small".into(), "large".into()],
        strategy: FundingAllocationStrategy::SmallestPayoff,
        mode: PrepaymentMode::ReduceTerm,
        budgets: vec![FundingBudget {
            date: d(1, 10),
            amount: money(1200),
        }],
        recycle_through: Some(d(5, 31)),
    };
    let result = calculate_funding_allocation(&input, &request).unwrap();
    let a = &result.days;
    assert_eq!(a[0].payments[0].contract_id, "small");
    assert_eq!(a[0].used, money(1200));
    assert_eq!(a[0].recycled_budget, money(0));
    assert_eq!(a[1].date, d(2, 5));
    assert_eq!(a[1].used, money(600));
    assert_eq!(a[1].payments[0].contract_id, "large");
    assert_eq!(a[2].date, d(3, 5));
    assert_eq!(a[2].used, money(600));
    assert_eq!(result.alternative.totals[0].scheduled_payments, money(3600));
    assert_eq!(result.alternative.totals[0].last_payment, Some(d(3, 20)));
    assert_eq!(
        result.alternative.days.last().unwrap().closing_principal,
        money(0)
    );
    for day in a {
        assert_eq!(
            day.explicit_budget.amount + day.recycled_budget.amount,
            day.used.amount + day.unused.amount
        );
        assert_eq!(
            day.payments
                .iter()
                .map(|p| p.amount.amount)
                .sum::<Decimal>(),
            day.used.amount
        );
    }
    assert!(
        input
            .contracts
            .iter()
            .all(|c| c.terms.prepayments.is_empty())
    );
}

#[test]
fn rate_and_smallest_payoff_priorities_differ_and_amount_is_capped() {
    let input = FundingInput {
        as_of: d(1, 2),
        contracts: vec![
            loan("small", 1000, 0, d(2, 5), 4),
            loan("costly", 36500, 20, d(2, 20), 12),
        ],
    };
    let mut request = FundingAllocation {
        contract_ids: vec!["small".into(), "costly".into()],
        strategy: FundingAllocationStrategy::HighestRate,
        mode: PrepaymentMode::ReduceTerm,
        budgets: vec![FundingBudget {
            date: d(1, 11),
            amount: money(1500),
        }],
        recycle_through: None,
    };
    let result = calculate_funding_allocation(&input, &request).unwrap();
    // Exactly ten days at 20% on 36500 -> 200 accrued.
    assert_eq!(result.days[0].payments[0].payoff_before, money(36700));
    assert_eq!(result.days[0].payments[0].contract_id, "costly");
    request.strategy = FundingAllocationStrategy::SmallestPayoff;
    let result = calculate_funding_allocation(&input, &request).unwrap();
    assert_eq!(result.days[0].payments[0].contract_id, "small");
    assert_eq!(result.days[0].payments[0].amount, money(1000));
    assert_eq!(result.days[0].payments[1].contract_id, "costly");
    assert_eq!(result.days[0].payments[1].amount, money(500));
    request.budgets[0].amount = money(40000);
    let result = calculate_funding_allocation(&input, &request).unwrap();
    assert_eq!(result.days[0].used, money(37700));
    assert_eq!(result.days[0].unused, money(2300));
    request.budgets[0].amount.currency = Currency::Usd;
    assert!(calculate_funding_allocation(&input, &request).is_err());
    request.budgets[0].amount = money(100);
    request.contract_ids.push("small".into());
    assert!(calculate_funding_allocation(&input, &request).is_err());
}

#[test]
fn full_thirty_year_horizon_reuses_freed_payments_and_stops_after_payoff() {
    // At 0%, each contractual monthly principal payment is exactly 100.
    // 18k closes the 180-month loan before its first payment. Its 180
    // freed installments then double the 360-month loan's amortization.
    let input = FundingInput {
        as_of: d(1, 2),
        contracts: vec![
            loan("small", 18000, 0, d(2, 5), 180),
            loan("large", 36000, 0, d(2, 20), 360),
        ],
    };
    let request = FundingAllocation {
        contract_ids: vec!["small".into(), "large".into()],
        strategy: FundingAllocationStrategy::SmallestPayoff,
        mode: PrepaymentMode::ReduceTerm,
        budgets: vec![FundingBudget {
            date: d(1, 10),
            amount: money(18000),
        }],
        recycle_through: NaiveDate::from_ymd_opt(2057, 1, 20),
    };
    let result = calculate_funding_allocation(&input, &request).unwrap();
    let used: Decimal = result.days.iter().map(|day| day.used.amount).sum();
    let unused: Decimal = result.days.iter().map(|day| day.unused.amount).sum();
    assert_eq!(used, Decimal::from(36000));
    assert_eq!(unused, Decimal::from(18000));
    assert_eq!(
        result
            .days
            .iter()
            .filter(|day| !day.used.amount.is_zero())
            .count(),
        181
    );
    assert_eq!(
        result.alternative.totals[0].scheduled_payments,
        money(54000)
    );
    assert_eq!(
        result.alternative.totals[0].last_payment,
        NaiveDate::from_ymd_opt(2042, 1, 20)
    );
    assert_eq!(
        result.alternative.days.last().unwrap().closing_principal,
        money(0)
    );
    assert!(
        result
            .days
            .iter()
            .all(|day| day.used.amount + day.unused.amount
                == day.explicit_budget.amount + day.recycled_budget.amount)
    );
    assert!(
        input
            .contracts
            .iter()
            .all(|row| row.terms.prepayments.is_empty())
    );
}
