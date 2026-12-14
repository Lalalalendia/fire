use chrono::NaiveDate;
use fire_core::{
    Currency, DistributedLoanAllocation, DistributedLoanPayment, DistributedLoanShare,
    DistributedLoanTerms, DistributedOwnerAdvance, DistributedOwnerReimbursement,
    DistributedOwnerTerms, InterestDayCount, Money, calculate_distributed_owner,
};
use rust_decimal::Decimal;

fn rub(value: i64) -> Money {
    Money::new(Decimal::from(value), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn terms() -> DistributedOwnerTerms {
    let ids = ["A", "B"];
    DistributedOwnerTerms {
        owner_id: "owner".into(),
        loan: DistributedLoanTerms {
            principal: rub(2_000_000),
            shares: ids
                .iter()
                .map(|id| DistributedLoanShare {
                    participant_id: (*id).into(),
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
                allocations: ids
                    .iter()
                    .map(|id| DistributedLoanAllocation {
                        participant_id: (*id).into(),
                        principal: rub(150_000),
                        interest: rub(0),
                    })
                    .collect(),
            }],
        },
        advances: ids
            .iter()
            .map(|id| DistributedOwnerAdvance {
                bank_payment_index: 0,
                participant_id: (*id).into(),
                principal: rub(150_000),
                interest: rub(0),
            })
            .collect(),
        reimbursements: vec![],
    }
}

#[test]
fn owner_replaces_bank_funding_without_forgiving_debt() {
    let result = calculate_distributed_owner(&terms()).unwrap();
    assert_eq!(result.loan.bank_principal, rub(1_700_000));
    assert_eq!(result.loan.bank_interest.amount, Decimal::new(978_082, 2));
    assert_eq!(result.owner_paid_bank, rub(300_000));
    assert_eq!(result.owner_claims_total, rub(300_000));
    assert_eq!(result.owner_net_cash_outflow, rub(300_000));
    for (balance, claim) in result.loan.participants.iter().zip(&result.claims) {
        assert_eq!(balance.principal, rub(850_000));
        assert_eq!(claim.principal, rub(150_000));
        assert_eq!(
            balance.principal.amount + claim.principal.amount,
            rub(1_000_000).amount
        );
    }
}

#[test]
fn direct_reimbursement_does_not_reduce_bank_principal_twice() {
    let mut input = terms();
    input.reimbursements.push(DistributedOwnerReimbursement {
        date: date(2),
        participant_id: "A".into(),
        principal: rub(50_000),
        interest: rub(0),
    });
    let result = calculate_distributed_owner(&input).unwrap();
    assert_eq!(result.loan.bank_principal, rub(1_700_000));
    assert_eq!(result.owner_claims_total, rub(250_000));
    assert_eq!(result.owner_reimbursed, rub(50_000));
    assert_eq!(result.owner_net_cash_outflow, rub(250_000));
    assert_eq!(result.claims[0].principal, rub(100_000));
    assert_eq!(result.claims[1].principal, rub(150_000));
}

#[test]
fn participant_can_partially_fund_own_bank_payment() {
    let mut input = terms();
    input.advances[0].principal = rub(100_000);
    let result = calculate_distributed_owner(&input).unwrap();
    assert_eq!(result.loan.bank_principal, rub(1_700_000));
    assert_eq!(result.owner_claims_total, rub(250_000));
    assert_eq!(result.claims[0].principal, rub(100_000));
}

#[test]
fn owners_own_share_does_not_create_claim_against_self() {
    let mut input = terms();
    input.loan.shares[0].participant_id = "owner".into();
    input.loan.payments[0].allocations[0].participant_id = "owner".into();
    input.advances.remove(0);
    let result = calculate_distributed_owner(&input).unwrap();
    assert_eq!(result.owner_paid_bank, rub(300_000));
    assert_eq!(result.owner_advanced, rub(150_000));
    assert_eq!(result.claims.len(), 1);
    assert_eq!(result.claims[0].participant_id, "B");
}

#[test]
fn rejects_duplicate_or_excess_advance() {
    let mut input = terms();
    input.advances.push(input.advances[0].clone());
    assert!(calculate_distributed_owner(&input).is_err());
    let mut input = terms();
    input.advances[0].principal = rub(150_001);
    assert!(calculate_distributed_owner(&input).is_err());
}

#[test]
fn rejects_reimbursement_before_advance_or_above_claim() {
    let mut input = terms();
    input.loan.annual_percent = Decimal::ZERO;
    input.loan.payments[0].date = date(3);
    input.reimbursements.push(DistributedOwnerReimbursement {
        date: date(2),
        participant_id: "A".into(),
        principal: rub(50_000),
        interest: rub(0),
    });
    assert!(calculate_distributed_owner(&input).is_err());
    input.reimbursements[0].date = date(4);
    input.reimbursements[0].principal = rub(150_001);
    assert!(calculate_distributed_owner(&input).is_err());
}

#[test]
fn owner_can_cover_bank_interest_and_recover_it_separately() {
    let mut input = terms();
    input.loan.payments[0].date = date(11);
    input.loan.payments[0].bank_interest = Money::new(Decimal::new(1_150_685, 2), Currency::Rub);
    input.loan.payments[0].allocations[0].interest =
        Money::new(Decimal::new(575_343, 2), Currency::Rub);
    input.loan.payments[0].allocations[1].interest =
        Money::new(Decimal::new(575_342, 2), Currency::Rub);
    input.advances[0].interest = rub(1_000);
    input.reimbursements.push(DistributedOwnerReimbursement {
        date: date(11),
        participant_id: "A".into(),
        principal: rub(0),
        interest: rub(500),
    });
    let result = calculate_distributed_owner(&input).unwrap();
    assert_eq!(result.loan.bank_interest, rub(0));
    assert_eq!(result.claims[0].interest, rub(500));
    assert_eq!(result.owner_claims_total, rub(300_500));
}
