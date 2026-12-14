use chrono::NaiveDate;
use fire_core::{DistributedCashKind, DistributedCashTerms, Money};
use serde::Serialize;

#[derive(Clone, Serialize)]
pub(in crate::cabinet) struct Event {
    pub key: String,
    pub kind: &'static str,
    pub date: NaiveDate,
    pub amount: Money,
    pub participant_id: Option<String>,
}

/// The owner's external cash boundary. Reimbursements and private interest
/// consume already received money; the closing payoff of a refinance is
/// financed by the successor contract. None is a second cash movement.
pub(in crate::cabinet) fn events(terms: &DistributedCashTerms) -> Vec<Event> {
    let mut rows = Vec::new();
    for movement in &terms.movements {
        let receipt = matches!(movement.kind, DistributedCashKind::Receipt);
        rows.push(Event {
            key: format!("cash:{}", movement.id),
            kind: if receipt { "receipt" } else { "refund" },
            date: movement.date,
            amount: Money::new(
                if receipt {
                    movement.amount.amount
                } else {
                    -movement.amount.amount
                },
                movement.amount.currency,
            ),
            participant_id: Some(movement.participant_id.clone()),
        });
    }
    for (index, payment) in terms.owner.loan.payments.iter().enumerate() {
        let amount = payment.bank_principal.amount + payment.bank_interest.amount;
        if !amount.is_zero() {
            rows.push(Event {
                key: format!("bank:{index}"),
                kind: "bank_payment",
                date: payment.date,
                amount: Money::new(-amount, payment.bank_principal.currency),
                participant_id: None,
            });
        }
    }
    for (index, refinance) in terms.owner.loan.refinancings.iter().enumerate() {
        let fee = refinance.owner_cash_fee;
        if !fee.amount.is_zero() {
            rows.push(Event {
                key: format!("fee:{index}"),
                kind: "refinance_fee",
                date: refinance.date,
                amount: Money::new(-fee.amount, fee.currency),
                participant_id: None,
            });
        }
    }
    rows.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.key.cmp(&b.key)));
    rows
}
