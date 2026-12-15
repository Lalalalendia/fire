use chrono::NaiveDate;
use fire_core::{
    Currency, DatedLoanTerms, FundingBasis, FundingContract, FundingEventKind, FundingInput,
    FundingRateShock, InterestDayCount, LoanKind, LoanPaymentCalendar, Money,
    calculate_combined_financing, calculate_funding_asset_stress, calculate_funding_rate_stress,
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

#[test]
fn two_rate_long_term_financing_stays_two_contracts() {
    // 1m * 21 + 7m * 8 = 77m, divided by 8m -> 9.625%.
    let input = FundingInput {
        as_of: d(1, 10),
        contracts: vec![
            loan("deposit", 1_000_000, 21, d(1, 1), d(2, 1), 360),
            loan("mortgage", 7_000_000, 8, d(1, 5), d(2, 17), 360),
        ],
    };
    let projection = calculate_combined_financing(&input).unwrap();
    let t = &projection.totals[0];
    assert_eq!(t.principal, money(8_000_000));
    assert_eq!(t.original_draws, money(8_000_000));
    assert_eq!(t.weighted_annual_percent, Some(Decimal::new(9625, 3)));
    for (id, date) in [("deposit", d(2, 1)), ("mortgage", d(2, 17))] {
        assert_eq!(
            projection
                .events
                .iter()
                .find(|row| row.contract_id == id && row.kind == FundingEventKind::RegularPayment)
                .unwrap()
                .date,
            date
        );
    }
    assert_eq!(projection.days.last().unwrap().closing_principal, money(0));
}

#[test]
fn interest_shock_on_exact_date_uses_only_selected_contract() {
    // 36500 * 10% / 365 = 10/day. 31 days -> 310.
    // Jan 2-10: 9 days at 10; Jan 11-Feb 1: 22 at 20 = 530.
    // The effective date itself is charged at the new rate.
    let input = FundingInput {
        as_of: d(1, 5),
        contracts: vec![
            loan("variable", 36500, 10, d(1, 1), d(2, 1), 1),
            loan("fixed", 1000, 0, d(1, 1), d(2, 2), 1),
        ],
    };
    let mut shock = FundingRateShock {
        contract_ids: vec!["variable".into()],
        effective_on: d(1, 11),
        increase_bps: 1000,
    };
    let result = calculate_funding_rate_stress(&input, &shock).unwrap();
    let row = &result[0];
    assert_eq!(row.baseline_remaining_interest, money(310));
    assert_eq!(row.stressed_remaining_interest, money(530));
    assert_eq!(row.payment_delta, money(220));
    assert_eq!(row.baseline_peak_monthly_payment, money(37810));
    assert_eq!(row.stressed_peak_monthly_payment, money(38030));
    shock.contract_ids.push("unknown".into());
    assert!(calculate_funding_rate_stress(&input, &shock).is_err());
    shock.contract_ids.pop();
    shock.effective_on = input.as_of;
    assert!(calculate_funding_rate_stress(&input, &shock).is_err());
}

#[test]
fn asset_decline_uses_exact_minor_units_and_does_not_change_debt() {
    let result = calculate_funding_asset_stress(&[money(4000)], money(3600), 2500).unwrap();
    assert_eq!(result.stressed_value, money(3000));
    assert_eq!(result.equity, money(400));
    assert_eq!(result.stressed_equity, money(-600));
    assert_eq!(result.bank_debt, money(3600));
    assert_eq!(
        result.stressed_debt_to_value_percent,
        Some(Decimal::from(120))
    );
    let zero = calculate_funding_asset_stress(&[money(4000)], money(3600), 10000).unwrap();
    assert_eq!(zero.stressed_value, money(0));
    assert_eq!(zero.stressed_debt_to_value_percent, None);
    let cent = Money::new(Decimal::new(1, 2), Currency::Rub);
    let rounding = calculate_funding_asset_stress(&[cent, cent], money(0), 5000).unwrap();
    assert_eq!(
        rounding.stressed_value,
        Money::new(Decimal::new(2, 2), Currency::Rub)
    );
    assert!(
        calculate_funding_asset_stress(
            &[money(4000)],
            Money::new(Decimal::ONE, Currency::Usd),
            2500
        )
        .is_err()
    );
}
