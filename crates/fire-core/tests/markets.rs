use chrono::NaiveDate;
use fire_core::{
    BondFlow, BondInput, CardMinimum, Charge, Collateral, CreditChainInput, Currency, DebtAt,
    Installment, MarginInput, MarginTariff, Mark, Money, PortfolioInput, Tier, Trade, TradeKind,
    calculate_bond, calculate_credit_chain, calculate_margin, calculate_portfolio,
};

fn date(value: &str) -> NaiveDate {
    value.parse().unwrap()
}
fn rub(value: &str) -> Money {
    Money::new(value.parse().unwrap(), Currency::Rub)
}

fn chain() -> CreditChainInput {
    let installments = [
        ("2024-06-30", "2024-09-30"),
        ("2024-07-14", "2024-10-31"),
        ("2024-07-28", "2024-10-31"),
        ("2024-08-11", "2024-11-30"),
    ]
    .into_iter()
    .map(|(charge, due)| Installment {
        date: date(charge),
        amount: rub("25000"),
        card_due: Some(date(due)),
    })
    .collect();
    CreditChainInput {
        purchase_on: date("2024-06-30"),
        principal: rub("100000"),
        opening: rub("65000"),
        reserve: rub("0"),
        limit: Some(rub("95000")),
        card_grace_confirmed: false,
        financing_fee_percent: "0".parse().unwrap(),
        installments,
        minimums: vec![],
        cash_events: vec![],
    }
}

#[test]
fn refinancing_installments_preserves_principal_and_groups_statements() {
    let result = calculate_credit_chain(&chain()).unwrap();
    let amounts = result
        .bills
        .iter()
        .map(|bill| bill.final_payment)
        .collect::<Vec<_>>();
    assert_eq!(amounts, vec![rub("25000"), rub("50000"), rub("25000")]);
    assert!(
        result
            .debt
            .iter()
            .take(4)
            .all(|row| row.combined_debt == rub("100000"))
    );
    assert_eq!(result.first_limit_breach, Some(date("2024-08-11")));
    assert_eq!(
        result.forecast.first_shortfall[&Currency::Rub],
        date("2024-10-31")
    );
    assert_eq!(
        result
            .forecast
            .days
            .iter()
            .find(|row| row.date == date("2024-10-31"))
            .unwrap()
            .lowest,
        rub("-10000")
    );
    assert_eq!(result.debt.last().unwrap().combined_debt, rub("0"));
    assert!(!result.card_terms_confirmed);
}

#[test]
fn earlier_card_minimum_is_deducted_from_the_final_bill() {
    let mut input = chain();
    input.minimums.push(CardMinimum {
        statement_due: date("2024-10-31"),
        date: date("2024-10-01"),
        amount: rub("3000"),
    });
    let result = calculate_credit_chain(&input).unwrap();
    assert_eq!(result.bills[1].final_payment, rub("47000"));
    assert_eq!(
        result
            .debt
            .iter()
            .find(|row| row.date == date("2024-10-01"))
            .unwrap()
            .card_debt,
        rub("72000")
    );
}

#[test]
fn fixed_bond_reconciles_nkd_and_fees_with_dated_payments() {
    let result = calculate_bond(&BondInput {
        settlement: date("2026-01-01"),
        nominal: rub("1000"),
        quantity: 2,
        clean_price_percent: "98".parse().unwrap(),
        commission: rub("10"),
        accrued_coupon_per_unit: rub("15"),
        flows: vec![BondFlow {
            date: date("2027-01-01"),
            coupon_per_unit: rub("75"),
            redemption_per_unit: rub("1000"),
        }],
        projected_coupon: false,
    })
    .unwrap();
    assert_eq!(result.purchase_cost, rub("2000"));
    assert_eq!(result.gross_profit, rub("150"));
    assert_eq!(result.annual_yield_percent, Some("7.5".parse().unwrap()));
}

#[test]
fn amortizing_bond_sums_principal_and_checks_for_overpayment() {
    let mut bond = BondInput {
        settlement: date("2026-01-01"),
        nominal: rub("1000"),
        quantity: 1,
        clean_price_percent: "100".parse().unwrap(),
        commission: rub("0"),
        accrued_coupon_per_unit: rub("0"),
        flows: vec![
            BondFlow {
                date: date("2027-01-01"),
                coupon_per_unit: rub("100"),
                redemption_per_unit: rub("400"),
            },
            BondFlow {
                date: date("2028-01-01"),
                coupon_per_unit: rub("60"),
                redemption_per_unit: rub("600"),
            },
        ],
        projected_coupon: true,
    };
    let result = calculate_bond(&bond).unwrap();
    assert_eq!(result.redemption_total, rub("1000"));
    assert_eq!(result.annual_yield_percent, Some("10".parse().unwrap()));
    assert!(result.projected_coupon);
    bond.flows[1].redemption_per_unit = rub("601");
    assert!(calculate_bond(&bond).is_err());
}

#[test]
fn daily_margin_tracks_tariff_and_balance_versions_and_stressed_coverage() {
    let tariff = MarginTariff {
        effective_from: date("2026-12-01"),
        free_limit: rub("5000"),
        charge_on_excess: true,
        day_basis: 365,
        charge_weekends: true,
        tiers: vec![
            Tier {
                from_debt: rub("0"),
                charge: Charge::AnnualPercent("36.5".parse().unwrap()),
            },
            Tier {
                from_debt: rub("10000"),
                charge: Charge::FixedPerDay(rub("22")),
            },
        ],
    };
    let result = calculate_margin(&MarginInput {
        start: date("2026-12-01"),
        end: date("2026-12-04"),
        currency: Currency::Rub,
        balances: vec![
            DebtAt {
                date: date("2026-12-01"),
                debt: rub("4000"),
            },
            DebtAt {
                date: date("2026-12-02"),
                debt: rub("9000"),
            },
            DebtAt {
                date: date("2026-12-03"),
                debt: rub("11000"),
            },
        ],
        tariffs: vec![
            tariff.clone(),
            MarginTariff {
                effective_from: date("2026-12-04"),
                tiers: vec![Tier {
                    from_debt: rub("0"),
                    charge: Charge::FixedPerDay(rub("15")),
                }],
                ..tariff
            },
        ],
        collateral: vec![Collateral {
            mark: rub("20000"),
            haircut_percent: "20".parse().unwrap(),
            stress_drop_percent: "40".parse().unwrap(),
        }],
    })
    .unwrap();
    assert_eq!(
        result
            .daily
            .iter()
            .map(|row| row.charged)
            .collect::<Vec<_>>(),
        vec![rub("0"), rub("4"), rub("22"), rub("15")]
    );
    assert_eq!(result.total, rub("41"));
    assert_eq!(result.coverage, Some(rub("5000")));
    assert_eq!(result.stressed_coverage, Some(rub("-1400")));
}

#[test]
fn portfolio_realizes_cost_with_commission_and_separate_accounts() {
    let trade = |account: &str, kind, amount: &str, volume: &str, fee: &str| Trade {
        date: date("2026-12-01"),
        account: account.into(),
        instrument: "BOND".into(),
        kind,
        quantity: volume.parse().unwrap(),
        price: rub(amount),
        fee: rub(fee),
    };
    let value = calculate_portfolio(&PortfolioInput {
        as_of: date("2026-12-02"),
        trades: vec![
            trade("Основной", TradeKind::Buy, "100", "2", "2"),
            trade("Основной", TradeKind::Sell, "140", "1", "1"),
            trade("Основной", TradeKind::Income, "8", "0", "0"),
            trade("Второй", TradeKind::Buy, "50", "1", "0"),
        ],
        marks: vec![Mark {
            instrument: "BOND".into(),
            date: date("2026-12-02"),
            price: rub("120"),
        }],
    })
    .unwrap();
    assert_eq!(value.realized_by_currency[&Currency::Rub], rub("46"));
    assert_eq!(value.valued_market_by_currency[&Currency::Rub], rub("240"));
    assert_eq!(
        value
            .positions
            .iter()
            .find(|row| row.account == "Основной")
            .unwrap()
            .unrealized,
        Some(rub("19"))
    );
    assert_eq!(value.missing_marks, 0);
}

#[test]
fn cash_ladder_keeps_later_maturities_out_of_the_current_balance() {
    use fire_core::{CashLadder, DepositTerms, InterestPayment, cash_ladder};
    let open = date("2026-12-01");
    let terms = |maturity| DepositTerms {
        principal: rub("1000"),
        annual_percent: "0".parse().unwrap(),
        start: open,
        maturity: date(maturity),
        payment: InterestPayment::AtMaturity,
        day_count: Default::default(),
    };
    let result = cash_ladder(&CashLadder {
        start: open,
        horizon: date("2027-01-02"),
        opening: vec![rub("3000")],
        reserves: vec![rub("1000")],
        cash_events: vec![],
        deposits: vec![terms("2027-01-01"), terms("2027-02-01")],
        bonds: vec![],
    })
    .unwrap();
    assert_eq!(result.calendar.minimum[&Currency::Rub], rub("1000"));
    assert_eq!(result.calendar.closing[&Currency::Rub], rub("2000"));
    assert_eq!(result.locked_deposits[&Currency::Rub], rub("1000"));
}

#[test]
fn allocation_search_prioritizes_liquidity_and_keeps_one_baseline() {
    use fire_core::{
        AllocationSearch, CashEvent, ComparisonInput, Flow, InterestPayment, LoanKind, LoanTerms,
        Strategy, search_allocations,
    };
    let input = ComparisonInput {
        start: date("2026-12-01"),
        horizon: date("2027-01-01"),
        opening: rub("90000"),
        reserve: rub("10000"),
        allocation: rub("0"),
        bond: None,
        deposit_annual_percent: "10".parse().unwrap(),
        deposit_maturity: date("2027-05-01"),
        deposit_payment: InterestPayment::AtMaturity,
        deposit_day_count: Default::default(),
        loan: LoanTerms {
            principal: rub("100000"),
            annual_percent: "12".parse().unwrap(),
            first_payment: date("2026-12-31"),
            months: 12,
            kind: LoanKind::Annuity,
        },
        cash_events: vec![CashEvent {
            date: date("2026-12-10"),
            amount: rub("60000"),
            direction: Flow::Out,
            label: "Платёж".into(),
        }],
    };
    let rows = search_allocations(&AllocationSearch {
        comparison: input,
        allocations: vec![rub("1000"), rub("50000")],
    })
    .unwrap();
    assert_eq!(
        rows.iter()
            .filter(|row| row.strategy == Strategy::Baseline)
            .count(),
        1
    );
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[0].first_shortfall, None);
    assert_eq!(rows[0].first_below_reserve, None);
    assert!(rows.last().unwrap().first_shortfall.is_some());
}
