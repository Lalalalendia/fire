use chrono::NaiveDate;
use fire_core::{
    Currency, DepositTerms, LoanTerms, MarginInput, Money, calculate_margin, loan_schedule,
    value_deposit,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};

use super::super::ApiError;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Settings {
    Loan {
        balance_on: NaiveDate,
        terms: LoanTerms,
    },
    Deposit {
        terms: DepositTerms,
    },
    ManualDebt {
        currency: Currency,
        limit: Option<Decimal>,
        annual_percent: Option<Decimal>,
        minimum_payment: Option<Decimal>,
        due_on: Option<NaiveDate>,
        grace_until: Option<NaiveDate>,
    },
    Margin {
        terms: MarginInput,
    },
}

pub(super) fn calculate(kind: &str, settings: &Value) -> Result<Value, ApiError> {
    let settings = serde_json::from_value::<Settings>(settings.clone())
        .map_err(|_| ApiError::Bad("Проверьте параметры финансового объекта.".into()))?;
    match (kind, settings) {
        ("loan" | "mortgage", Settings::Loan { balance_on, terms }) => {
            if !(1..=31).contains(&(terms.first_payment - balance_on).num_days()) {
                return Err(ApiError::Bad(
                    "Для месячной модели первый платёж должен быть через 1–31 день после даты остатка."
                        .into(),
                ));
            }
            let payments =
                loan_schedule(terms, None).map_err(|error| ApiError::Bad(error.to_string()))?;
            let interest: Decimal = payments.iter().map(|row| row.interest.amount).sum();
            let total: Decimal = payments.iter().map(|row| row.payment.amount).sum();
            Ok(json!({
                "type":"loan",
                "calculation_model":"monthly_rate",
                "payments":payments,
                "interest":Money::new(interest,terms.principal.currency),
                "total":Money::new(total,terms.principal.currency)
            }))
        }
        ("deposit" | "savings", Settings::Deposit { terms }) => {
            let result = value_deposit(terms, terms.maturity)
                .map_err(|error| ApiError::Bad(error.to_string()))?;
            Ok(json!({"type":"deposit","value":result}))
        }
        (
            "credit_card" | "installment",
            Settings::ManualDebt {
                currency,
                limit,
                annual_percent,
                minimum_payment,
                due_on,
                grace_until,
            },
        ) => {
            if [limit, minimum_payment]
                .into_iter()
                .flatten()
                .any(|amount| {
                    amount.is_sign_negative()
                        || amount > Decimal::from(1_000_000_000_000_u64)
                        || amount.normalize().scale() > 2
                })
                || annual_percent.is_some_and(|rate| {
                    rate.is_sign_negative()
                        || rate > Decimal::from(200)
                        || rate.normalize().scale() > 8
                })
            {
                return Err(ApiError::Bad("Проверьте суммы и процентную ставку.".into()));
            }
            Ok(
                json!({"type":"manual_debt","currency":currency,"limit":limit,
                "annual_percent":annual_percent,"minimum_payment":minimum_payment,
                "due_on":due_on,"grace_until":grace_until}),
            )
        }
        ("margin", Settings::Margin { terms }) => {
            let result =
                calculate_margin(&terms).map_err(|error| ApiError::Bad(error.to_string()))?;
            Ok(json!({"type":"margin","value":result}))
        }
        _ => Err(ApiError::Bad(
            "Этот набор параметров не поддерживается для выбранного объекта.".into(),
        )),
    }
}
