use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashTerms,
    DistributedLoanAllocation, DistributedLoanPayment, DistributedLoanShare, DistributedLoanTerms,
    DistributedOwnerAdvance, DistributedOwnerReimbursement, DistributedOwnerTerms,
    DistributedPrivateAgreement, DistributedPrivateInterestPayment, DistributedPrivateTerms,
    DistributedRatePreviewRequest, DistributedRefinanceRequest, InterestDayCount, LoanRateChange,
    Money, apply_distributed_refinance, calculate_distributed_cash, preview_distributed_rate,
    preview_distributed_refinance,
};
use rust_decimal::Decimal;

fn rub(value: i64) -> Money {
    Money::new(Decimal::from(value), Currency::Rub)
}

fn cents(value: i64) -> Money {
    Money::new(Decimal::new(value, 2), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn base() -> DistributedCashTerms {
    DistributedCashTerms {
        owner: DistributedOwnerTerms {
            owner_id: "owner".into(),
            loan: DistributedLoanTerms {
                principal: rub(2_000_000),
                shares: ["A", "B"]
                    .into_iter()
                    .map(|id| DistributedLoanShare {
                        participant_id: id.into(),
                        principal: rub(1_000_000),
                    })
                    .collect(),
                annual_percent: Decimal::from(21),
                rate_changes: vec![],
                balance_on: date(1),
                as_of: date(11),
                day_count: InterestDayCount::Actual365Fixed,
                refinancings: vec![],
                payments: vec![DistributedLoanPayment {
                    date: date(1),
                    bank_principal: rub(300_000),
                    bank_interest: rub(0),
                    allocations: ["A", "B"]
                        .into_iter()
                        .map(|id| DistributedLoanAllocation {
                            participant_id: id.into(),
                            principal: rub(150_000),
                            interest: rub(0),
                        })
                        .collect(),
                }],
            },
            advances: ["A", "B"]
                .into_iter()
                .map(|id| DistributedOwnerAdvance {
                    bank_payment_index: 0,
                    participant_id: id.into(),
                    principal: rub(150_000),
                    interest: rub(0),
                })
                .collect(),
            reimbursements: vec![],
        },
        movements: vec![],
        private_terms: Some(DistributedPrivateTerms {
            agreements: vec![DistributedPrivateAgreement {
                bank_payment_index: 0,
                participant_id: "A".into(),
                due_on: Some(date(8)),
                annual_percent: Decimal::from(21),
            }],
            interest_payments: vec![],
        }),
    }
}

fn receipt(id: &str, day: u32, amount: Money) -> DistributedCashMovement {
    DistributedCashMovement {
        id: id.into(),
        participant_id: "A".into(),
        date: date(day),
        amount,
        kind: DistributedCashKind::Receipt,
    }
}

fn interest_payment(amount: Money) -> DistributedPrivateInterestPayment {
    DistributedPrivateInterestPayment {
        id: "interest-1".into(),
        bank_payment_index: 0,
        participant_id: "A".into(),
        date: date(11),
        amount,
    }
}

fn with_reimbursement() -> DistributedCashTerms {
    let mut terms = base();
    terms.movements = vec![
        receipt("principal", 6, rub(50_000)),
        receipt("interest", 11, rub(300)),
        receipt("held", 11, rub(12_345)),
    ];

    terms
        .owner
        .reimbursements
        .push(DistributedOwnerReimbursement {
            date: date(6),
            participant_id: "A".into(),
            principal: rub(50_000),
            interest: rub(0),
        });
    terms
        .private_terms
        .as_mut()
        .unwrap()
        .interest_payments
        .push(interest_payment(rub(300)));
    terms
}

fn rate_request() -> DistributedRatePreviewRequest {
    DistributedRatePreviewRequest {
        change: LoanRateChange {
            effective_on: date(12),
            annual_percent: Decimal::from(12),
        },
        horizon: date(21),
    }
}

fn refinance_request() -> DistributedRefinanceRequest {
    DistributedRefinanceRequest {
        refinance_on: date(11),
        horizon: date(21),
        quoted_payoff: cents(170_978_082),
        new_annual_percent: Decimal::from(12),
        new_day_count: InterestDayCount::Actual365Fixed,
        owner_cash_fee: rub(1_000),
    }
}

#[test]
fn same_contract_rate_change_preserves_snapshot_and_private_terms() {
    let source = with_reimbursement();
    let before = calculate_distributed_cash(&source).unwrap();
    let preview = preview_distributed_rate(&source, &rate_request()).unwrap();
    assert_eq!(preview.old_future_interest, cents(978_082));
    assert_eq!(preview.new_future_interest, cents(558_904));
    assert_eq!(preview.bank_interest_saved, cents(419_178));
    assert_eq!(calculate_distributed_cash(&preview.terms).unwrap(), before);
    assert_eq!(source.owner.loan.rate_changes.len(), 0);
    assert_eq!(preview.terms.owner.loan.rate_changes.len(), 1);
    assert_eq!(preview.terms.owner.loan.annual_percent, Decimal::from(21));
    let mut extended = preview.terms.clone();
    extended.owner.loan.as_of = date(21);
    let after = calculate_distributed_cash(&extended).unwrap();
    assert_eq!(after.owner.loan.bank_principal, rub(1_700_000));
    assert_eq!(after.owner.loan.bank_interest, cents(1_536_986));
    assert_eq!(after.owner.owner_claims_total, rub(250_000));
}

#[test]
fn rate_effective_day_and_preexisting_future_change_are_respected() {
    let source = with_reimbursement();
    let mut request = rate_request();
    request.change.effective_on = date(16);
    let preview = preview_distributed_rate(&source, &request).unwrap();
    assert_eq!(preview.new_future_interest, cents(726_576));
    assert_eq!(preview.bank_interest_saved, cents(251_506));
    request.change.effective_on = date(11);
    assert!(preview_distributed_rate(&source, &request).is_err());
    request.change.effective_on = date(22);
    assert!(preview_distributed_rate(&source, &request).is_err());
    let mut source = source;
    source.owner.loan.rate_changes.push(LoanRateChange {
        effective_on: date(20),
        annual_percent: Decimal::from(18),
    });
    assert!(preview_distributed_rate(&source, &rate_request()).is_err());
    request.change.effective_on = date(21);
    request.change.annual_percent = Decimal::from(-1);
    assert!(preview_distributed_rate(&source, &request).is_err());
}

#[test]
fn refinancing_moves_only_exact_bank_payoff_and_does_not_create_advances() {
    let source = with_reimbursement();
    let before = calculate_distributed_cash(&source).unwrap();
    let result = preview_distributed_refinance(&source, &refinance_request()).unwrap();
    assert_eq!(result.old_principal, rub(1_700_000));
    assert_eq!(result.old_unpaid_interest, cents(978_082));
    assert_eq!(result.new_principal, cents(170_978_082));
    assert_eq!(result.old_future_interest, cents(978_082));
    assert_eq!(result.new_future_interest, cents(562_120));
    assert_eq!(result.net_savings, cents(315_962));
    assert_eq!(result.personal_claims_at_transition, cents(25_041_918));
    assert_eq!(result.held_participant_cash_at_transition, rub(12_345));
    assert_eq!(result.participants[0].new_principal, cents(85_489_041));
    assert_eq!(
        result.participants[0].personal_claim_at_transition,
        cents(10_041_918)
    );
    assert_eq!(
        result.participants[0].total_obligation_at_transition,
        cents(95_530_959)
    );
    assert_eq!(
        result.participants[1].personal_claim_at_transition,
        rub(150_000)
    );
    assert_eq!(calculate_distributed_cash(&source).unwrap(), before);
}

#[test]
fn future_refinancing_includes_pretransition_accrual_only_once() {
    let source = with_reimbursement();
    let mut request = refinance_request();
    request.refinance_on = date(21);
    request.horizon = date(31);
    request.quoted_payoff = cents(171_956_164);
    let result = preview_distributed_refinance(&source, &request).unwrap();
    assert_eq!(result.new_principal, cents(171_956_164));
    // Rounded cumulative accrual: 29,342.47 - 19,561.64.
    assert_eq!(result.old_future_interest, cents(978_083));
    assert_eq!(result.personal_claims_at_transition, cents(25_099_452));
}

#[test]
fn refinancing_can_increase_cost_even_at_a_lower_rate() {
    let mut request = refinance_request();
    request.owner_cash_fee = rub(10_000);
    let result = preview_distributed_refinance(&base(), &request).unwrap();
    assert_eq!(result.net_savings, cents(-584_038));
}

#[test]
fn refinancing_rejects_mismatched_bank_quote_currency_dates_and_rate() {
    let source = base();
    let mut request = refinance_request();
    request.quoted_payoff = cents(170_978_083);
    assert!(preview_distributed_refinance(&source, &request).is_err());
    request = refinance_request();
    request.owner_cash_fee.currency = Currency::Usd;
    assert!(preview_distributed_refinance(&source, &request).is_err());
    request = refinance_request();
    request.refinance_on = date(10);
    assert!(preview_distributed_refinance(&source, &request).is_err());
    request = refinance_request();
    request.horizon = request.refinance_on;
    assert!(preview_distributed_refinance(&source, &request).is_err());
    request = refinance_request();
    request.new_annual_percent = Decimal::from(201);
    assert!(preview_distributed_refinance(&source, &request).is_err());
}

#[test]
fn confirmed_refinance_preserves_cash_and_private_claims() {
    let source = with_reimbursement();
    let before = calculate_distributed_cash(&source).unwrap();
    let transition = apply_distributed_refinance(&source, &refinance_request()).unwrap();
    let result = &transition.result;
    assert_eq!(result.owner.loan.bank_principal, cents(170_978_082));
    assert_eq!(result.owner.loan.bank_interest, rub(0));
    assert_eq!(result.owner.claims, before.owner.claims);
    assert_eq!(result.owner.owner_paid_bank, before.owner.owner_paid_bank);
    assert_eq!(result.owner.owner_advanced, before.owner.owner_advanced);
    assert_eq!(result.owner.owner_refinance_fees, Some(rub(1_000)));
    assert_eq!(result.participants, before.participants);
    assert_eq!(result.cash_held, before.cash_held);
    assert_eq!(
        result.net_account_outflow.amount - before.net_account_outflow.amount,
        Decimal::from(1_000)
    );
    assert_eq!(
        result.private.as_ref().unwrap().lots,
        before.private.as_ref().unwrap().lots
    );
    assert_eq!(transition.terms.owner.loan.payments.len(), 1);
    assert_eq!(transition.terms.owner.loan.refinancings.len(), 1);
    assert_eq!(
        result.owner.loan.participants[0].refinanced_interest,
        Some(cents(489_041))
    );
    assert_eq!(
        result.owner.loan.participants[0].paid_principal,
        rub(150_000)
    );
}

#[test]
fn successor_accrual_and_second_refinance_preserve_original_payment_indices() {
    let first = apply_distributed_refinance(&with_reimbursement(), &refinance_request()).unwrap();
    let mut extended = first.terms.clone();
    extended.owner.loan.as_of = date(21);
    let accrued = calculate_distributed_cash(&extended).unwrap();
    assert_eq!(accrued.owner.loan.bank_interest, cents(562_120));
    assert_eq!(accrued.owner.loan.bank_principal, cents(170_978_082));
    let second = apply_distributed_refinance(
        &extended,
        &DistributedRefinanceRequest {
            refinance_on: date(21),
            horizon: date(31),
            quoted_payoff: cents(171_540_202),
            new_annual_percent: Decimal::from(8),
            new_day_count: InterestDayCount::ActualByCalendarYear,
            owner_cash_fee: rub(500),
        },
    )
    .unwrap();
    assert_eq!(second.result.owner.loan.bank_principal, cents(171_540_202));
    assert_eq!(second.result.owner.loan.bank_interest, rub(0));
    assert_eq!(second.result.owner.owner_refinance_fees, Some(rub(1_500)));
    assert_eq!(second.result.owner.claims, accrued.owner.claims);
    assert_eq!(
        second.result.owner.owner_paid_bank,
        accrued.owner.owner_paid_bank
    );
    assert_eq!(second.terms.owner.loan.payments.len(), 1);
    assert_eq!(second.terms.owner.loan.refinancings.len(), 2);
    assert_eq!(second.terms.owner.advances[0].bank_payment_index, 0);
    assert_eq!(
        second.result.owner.loan.participants[0].refinanced_interest,
        Some(cents(770_101))
    );
}

#[test]
fn closed_contract_future_rates_are_not_inherited_and_tampered_quotes_fail() {
    let mut source = with_reimbursement();
    source.owner.loan.rate_changes.push(LoanRateChange {
        effective_on: date(12),
        annual_percent: Decimal::from(18),
    });
    let transition = apply_distributed_refinance(&source, &refinance_request()).unwrap();
    assert!(transition.terms.owner.loan.rate_changes.is_empty());
    assert_eq!(source.owner.loan.rate_changes.len(), 1);
    let mut tampered = transition.terms.clone();
    tampered.owner.loan.refinancings[0].quoted_payoff.amount += Decimal::new(1, 2);
    assert!(calculate_distributed_cash(&tampered).is_err());
    let mut tampered = transition.terms.clone();
    tampered.owner.loan.refinancings[0].after_payment_count = 2;
    assert!(calculate_distributed_cash(&tampered).is_err());
    assert!(apply_distributed_refinance(&transition.terms, &refinance_request()).is_err());
}
