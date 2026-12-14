use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedCashKind, DistributedCashMovement, DistributedCashTerms,
    DistributedForecastPlan, DistributedForecastRequest, DistributedForecastStep,
    DistributedLoanShare, DistributedLoanTerms, DistributedOwnerTerms,
    DistributedParticipantFunding, DistributedPaymentRequest, InterestDayCount, Money,
    compare_distributed_forecasts,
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
                as_of: date(1),
                day_count: InterestDayCount::Actual365Fixed,
                refinancings: vec![],
                payments: vec![],
            },
            advances: vec![],
            reimbursements: vec![],
        },
        movements: vec![],
        private_terms: None,
    }
}

fn step(day: u32, owner_amount: Money) -> DistributedForecastStep {
    DistributedForecastStep {
        payment: DistributedPaymentRequest {
            date: date(day),
            participant_funding: ["A", "B"]
                .into_iter()
                .map(|id| DistributedParticipantFunding {
                    participant_id: id.into(),
                    amount: rub(30_000),
                })
                .collect(),
            owner_funding: owner_amount,
            owner_principal_target: None,
        },
        receipts: ["A", "B"]
            .into_iter()
            .map(|id| DistributedCashMovement {
                id: format!("forecast-{day}-{id}"),
                participant_id: id.into(),
                date: date(day),
                amount: rub(30_000),
                kind: DistributedCashKind::Receipt,
            })
            .collect(),
    }
}

fn request() -> DistributedForecastRequest {
    DistributedForecastRequest {
        horizon: date(21),
        baseline: DistributedForecastPlan {
            steps: vec![step(11, rub(0))],
        },
        alternative: DistributedForecastPlan {
            steps: vec![step(11, rub(300_000))],
        },
    }
}

#[test]
fn same_participant_payments_with_owner_prepayment_reduce_bank_cost_not_claims() {
    let source = base();
    let result = compare_distributed_forecasts(&source, &request()).unwrap();
    // Independent ACT/365 calculations: first ten days 11,506.85.
    // Remaining bank principal is 1,951,506.85 versus 1,651,506.85.
    // Next ten days 11,227.85 versus 9,501.82.
    let a = &result.baseline.closing;
    let b = &result.alternative.closing;
    assert_eq!(a.bank_principal, cents(195_150_685));
    assert_eq!(b.bank_principal, cents(165_150_685));
    assert_eq!(a.bank_interest_in_period, cents(2_273_470));
    assert_eq!(b.bank_interest_in_period, cents(2_100_867));
    assert_eq!(result.bank_interest_saved, cents(172_603));
    assert_eq!(result.bank_principal_reduced, rub(300_000));
    assert_eq!(result.additional_owner_outflow, rub(300_000));
    assert_eq!(result.additional_personal_claims, rub(300_000));
    assert_eq!(a.personal_claims, rub(0));
    assert_eq!(b.personal_claims, rub(300_000));
    assert_eq!(result.baseline.points.len(), 3);
    assert_eq!(result.alternative.points[1].owner_funding, rub(300_000));
    for participant in &b.participants {
        assert_eq!(participant.participant_funded_bank_total, rub(30_000));
    }
    let principal_and_claims: Decimal = b
        .participants
        .iter()
        .map(|person| person.bank_principal.amount + person.personal_claim.amount)
        .sum();
    assert_eq!(principal_and_claims, a.bank_principal.amount);
    assert!(source.owner.loan.payments.is_empty());
    assert!(source.movements.is_empty());
}

#[test]
fn identical_and_reversed_scenarios_preserve_signed_differences() {
    let mut input = request();
    let original = compare_distributed_forecasts(&base(), &input).unwrap();
    std::mem::swap(&mut input.baseline, &mut input.alternative);
    let reversed = compare_distributed_forecasts(&base(), &input).unwrap();
    assert_eq!(
        reversed.bank_interest_saved.amount,
        -original.bank_interest_saved.amount
    );
    assert_eq!(reversed.additional_owner_outflow, rub(-300_000));
    input.alternative = input.baseline.clone();
    let identical = compare_distributed_forecasts(&base(), &input).unwrap();
    assert_eq!(identical.bank_interest_saved, rub(0));
    assert_eq!(identical.additional_personal_claims, rub(0));
}

#[test]
fn empty_plan_accrues_to_horizon_without_inventing_payments() {
    let mut input = request();
    input.baseline.steps.clear();
    input.alternative.steps.clear();
    let result = compare_distributed_forecasts(&base(), &input).unwrap();
    assert_eq!(result.baseline.closing.bank_principal, rub(2_000_000));
    assert_eq!(
        result.baseline.closing.bank_interest_unpaid,
        cents(2_301_370)
    );
    assert_eq!(result.baseline.points.len(), 2);
    assert_eq!(result.bank_interest_saved, rub(0));
}

#[test]
fn multiple_dates_keep_funding_separate_and_return_a_personal_schedule() {
    let mut input = request();
    input.baseline.steps.push(step(21, rub(0)));
    input.alternative.steps.push(step(21, rub(0)));
    let result = compare_distributed_forecasts(&base(), &input).unwrap();
    assert_eq!(result.baseline.points.len(), 3);
    assert_eq!(result.alternative.points.len(), 3);
    assert_eq!(result.alternative.closing.date, date(21));
    assert_eq!(result.alternative.closing.bank_payment, rub(60_000));
    for participant in &result.alternative.closing.participants {
        assert_eq!(participant.participant_funded_bank_total, rub(60_000));
    }
    assert_eq!(result.alternative.closing.bank_interest_unpaid, rub(0));
    assert_eq!(result.bank_interest_saved, cents(172_603));
}

#[test]
fn refuses_nonfuture_duplicate_and_out_of_horizon_dates() {
    let mut input = request();
    input.baseline.steps[0] = step(1, rub(0));
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
    input.baseline.steps = vec![step(11, rub(0)), step(11, rub(0))];
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
    input.baseline.steps = vec![step(22, rub(0))];
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
}

#[test]
fn refuses_unavailable_money_and_nonreceipt_events() {
    let mut input = request();
    input.baseline.steps[0].receipts.clear();
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
    input.baseline.steps[0] = step(11, rub(0));
    input.baseline.steps[0].receipts[0].kind = DistributedCashKind::Refund;
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
    input.baseline.steps[0] = step(11, rub(0));
    input.baseline.steps[0].receipts[0].date = date(10);
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
}

#[test]
fn forecast_step_limit_is_enforced() {
    let mut input = request();
    input.baseline.steps = vec![step(11, rub(0)); 61];
    assert!(compare_distributed_forecasts(&base(), &input).is_err());
}
