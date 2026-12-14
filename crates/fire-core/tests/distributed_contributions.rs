use chrono::NaiveDate;
use fire_core::{
    ContributionStatus, Currency, DistributedCashKind, DistributedCashMovement,
    DistributedCashTerms, DistributedContribution, DistributedContributionPlan,
    DistributedLoanShare, DistributedLoanTerms, DistributedOwnerTerms, InterestDayCount, Money,
    calculate_contribution_plan,
};
use rust_decimal::Decimal;

fn rub(amount: i64) -> Money {
    Money::new(Decimal::from(amount), Currency::Rub)
}

fn date(day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 1, day).unwrap()
}

fn movement(
    id: &str,
    person: &str,
    day: u32,
    amount: i64,
    kind: DistributedCashKind,
) -> DistributedCashMovement {
    DistributedCashMovement {
        id: id.into(),
        participant_id: person.into(),
        date: date(day),
        amount: rub(amount),
        kind,
    }
}

fn terms() -> DistributedCashTerms {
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
                annual_percent: Decimal::ZERO,
                rate_changes: vec![],
                balance_on: date(1),
                as_of: date(11),
                day_count: InterestDayCount::Actual365Fixed,
                refinancings: vec![],
                payments: vec![],
            },
            advances: vec![],
            reimbursements: vec![],
        },
        movements: vec![
            movement("a-old", "A", 2, 20_000, DistributedCashKind::Receipt),
            movement("a-new", "A", 5, 50_000, DistributedCashKind::Receipt),
            movement("a-refund", "A", 8, 5_000, DistributedCashKind::Refund),
            movement("b-new", "B", 9, 80_000, DistributedCashKind::Receipt),
        ],
        private_terms: None,
    }
}

fn entry(person: &str, day: u32, amount: i64) -> DistributedContribution {
    DistributedContribution {
        participant_id: person.into(),
        due_on: date(day),
        amount: rub(amount),
    }
}

fn plan() -> DistributedContributionPlan {
    DistributedContributionPlan {
        starts_on: date(4),
        entries: vec![
            entry("A", 20, 30_000),
            entry("A", 10, 30_000),
            entry("A", 5, 30_000),
            entry("B", 20, 40_000),
            entry("B", 10, 40_000),
        ],
    }
}

#[test]
fn oldest_due_first_net_receipts_and_no_cross_participant_subsidy() {
    let report = calculate_contribution_plan(&terms(), &plan(), date(11)).unwrap();
    let a = &report.participants[0];
    let b = &report.participants[1];
    assert_eq!(a.net_received, rub(45_000));
    assert_eq!(a.due_through_snapshot, rub(60_000));
    assert_eq!(a.overdue_at_snapshot, rub(15_000));
    assert_eq!(a.rows[0].status, ContributionStatus::Covered);
    assert_eq!(a.rows[1].covered_at_snapshot, rub(15_000));
    assert_eq!(a.rows[1].remaining_at_snapshot, rub(15_000));
    assert_eq!(a.rows[1].status, ContributionStatus::OverdueAtSnapshot);
    assert_eq!(a.rows[2].covered_at_snapshot, rub(0));
    assert_eq!(b.net_received, rub(80_000));
    assert_eq!(b.rows[1].status, ContributionStatus::Covered);
    assert_eq!(b.overdue_at_snapshot, rub(0));
    assert_eq!(b.excess_after_plan, rub(0));
}

#[test]
fn reference_date_does_not_invent_new_receipts_or_confirm_arrears() {
    let source = terms();
    let p = plan();
    let soon = calculate_contribution_plan(&source, &p, date(13)).unwrap();
    assert!(soon.snapshot_stale);
    assert_eq!(
        soon.participants[0].rows[2].status,
        ContributionStatus::DueSoon
    );
    let today = calculate_contribution_plan(&source, &p, date(20)).unwrap();
    assert_eq!(
        today.participants[0].rows[2].status,
        ContributionStatus::DueToday
    );
    let passed = calculate_contribution_plan(&source, &p, date(21)).unwrap();
    assert_eq!(
        passed.participants[0].rows[2].status,
        ContributionStatus::DeadlinePassedUnverified
    );
    assert_eq!(passed.participants[0].overdue_at_snapshot, rub(15_000));
}

#[test]
fn refunds_of_preperiod_receipts_are_visible_without_negative_coverage() {
    let mut source = terms();
    source.movements = vec![
        movement("before", "A", 2, 20_000, DistributedCashKind::Receipt),
        movement("refund", "A", 5, 15_000, DistributedCashKind::Refund),
    ];
    let report = calculate_contribution_plan(&source, &plan(), date(11)).unwrap();
    let a = &report.participants[0];
    assert_eq!(a.net_received, rub(-15_000));
    assert_eq!(a.refund_deficit, rub(15_000));
    assert_eq!(a.remaining_due_at_snapshot, rub(60_000));
    assert_eq!(a.rows[0].covered_at_snapshot, rub(0));
}

#[test]
fn excess_and_future_start_are_distinct() {
    let mut p = plan();
    p.entries
        .retain(|entry| entry.participant_id == "B" && entry.due_on == date(20));
    let report = calculate_contribution_plan(&terms(), &p, date(11)).unwrap();
    assert_eq!(report.participants[0].excess_after_plan, rub(40_000));
    p.starts_on = date(12);
    let report = calculate_contribution_plan(&terms(), &p, date(11)).unwrap();
    assert_eq!(report.participants[0].net_received, rub(0));
    assert_eq!(
        report.participants[0].rows[0].status,
        ContributionStatus::Scheduled
    );
}

#[test]
fn rejects_duplicate_dates_owner_unknown_person_wrong_currency_and_invalid_dates() {
    let source = terms();
    let mut p = plan();
    p.entries.push(p.entries[0].clone());
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    let mut p = plan();
    p.entries.push(entry("owner", 20, 1));
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    let mut p = plan();
    p.entries.push(entry("unknown", 20, 1));
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    let mut p = plan();
    p.entries[0].amount.currency = Currency::Usd;
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    let mut p = plan();
    p.entries[0].due_on = date(3);
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    p = plan();
    p.entries[0].amount = rub(0);
    assert!(calculate_contribution_plan(&source, &p, date(11)).is_err());
    assert!(calculate_contribution_plan(&source, &plan(), date(10)).is_err());
}

#[test]
fn empty_and_oversized_plans() {
    let mut p = plan();
    p.entries.clear();
    assert!(
        calculate_contribution_plan(&terms(), &p, date(11))
            .unwrap()
            .participants
            .is_empty()
    );
    p.entries = vec![entry("A", 20, 1); 513];
    assert!(calculate_contribution_plan(&terms(), &p, date(11)).is_err());
}
