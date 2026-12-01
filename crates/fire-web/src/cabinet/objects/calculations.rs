use chrono::{Days, NaiveDate, Utc};
use fire_core::{
    Currency, DatedLoanSchedule, DatedLoanTerms, DepositTerms, LoanTerms, MarginInput, Money,
    calculate_margin, dated_loan_schedule, loan_schedule, value_deposit,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{Value, json};

use super::super::ApiError;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum LoanOrigin {
    Original,
    Statement,
    Unspecified,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum ExtraStatus {
    Recorded,
    #[default]
    Planned,
}

#[derive(Deserialize)]
struct ExtraMetadata {
    status: Option<ExtraStatus>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Settings {
    Loan {
        balance_on: NaiveDate,
        terms: LoanTerms,
        #[serde(default, rename = "loan_origin")]
        _loan_origin: Option<LoanOrigin>,
    },
    DatedLoan {
        balance_on: NaiveDate,
        terms: DatedLoanTerms,
        loan_origin: Option<LoanOrigin>,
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

pub(super) fn calculate(kind: &str, input: &Value) -> Result<Value, ApiError> {
    let settings = serde_json::from_value::<Settings>(input.clone())
        .map_err(|_| ApiError::Bad("Проверьте параметры финансового объекта.".into()))?;
    match (kind, settings) {
        (
            "loan" | "mortgage",
            Settings::Loan {
                balance_on, terms, ..
            },
        ) => {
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
        (
            "loan" | "mortgage",
            Settings::DatedLoan {
                balance_on,
                terms,
                loan_origin,
            },
        ) => dated_result(balance_on, terms, loan_origin.is_some(), input),
        ("deposit" | "savings", Settings::Deposit { terms }) => deposit_result(terms),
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

fn deposit_result(terms: DepositTerms) -> Result<Value, ApiError> {
    let result =
        value_deposit(terms, terms.maturity).map_err(|error| ApiError::Bad(error.to_string()))?;
    let today = Utc::now().date_naive();
    let current = if today >= terms.start {
        let value =
            value_deposit(terms, today).map_err(|error| ApiError::Bad(error.to_string()))?;
        Some(json!({
            "locked_value":value.locked_value,
            "interest_earned":value.interest_earned
        }))
    } else {
        None
    };
    let next = result
        .payouts
        .iter()
        .find(|(date, amount)| *date >= today && !amount.amount.is_zero())
        .map(|(date, _)| {
            let amount: Decimal = result
                .payouts
                .iter()
                .filter(|(on, _)| on == date)
                .map(|(_, money)| money.amount)
                .sum();
            (*date, Money::new(amount, terms.principal.currency))
        });
    Ok(json!({
        "type":"deposit","value":result,"as_of":today,
        "current":current,"next_payout":next
    }))
}

fn schedule(terms: DatedLoanTerms) -> Result<DatedLoanSchedule, ApiError> {
    dated_loan_schedule(terms).map_err(|error| ApiError::Bad(error.to_string()))
}

fn extra_metadata(input: &Value) -> Result<Vec<ExtraMetadata>, ApiError> {
    serde_json::from_value(
        input["terms"]
            .get("prepayments")
            .cloned()
            .unwrap_or(json!([])),
    )
    .map_err(|_| ApiError::Bad("Проверьте статус досрочного взноса.".into()))
}

fn recorded_terms(terms: &DatedLoanTerms, statuses: &[ExtraStatus]) -> DatedLoanTerms {
    let mut recorded = terms.clone();
    recorded.prepayments = terms
        .prepayments
        .iter()
        .zip(statuses)
        .filter_map(|(event, status)| (*status == ExtraStatus::Recorded).then_some(*event))
        .collect();
    recorded
}

pub(in crate::cabinet) fn scenario_loan(
    input: &Value,
    as_of: NaiveDate,
) -> Result<DatedLoanTerms, ApiError> {
    let settings = serde_json::from_value::<Settings>(input.clone())
        .map_err(|_| ApiError::Bad("Проверьте условия сохранённого кредита.".into()))?;
    let Settings::DatedLoan {
        mut terms,
        loan_origin,
        ..
    } = settings
    else {
        return Err(ApiError::Bad(
            "Для сценария нужен кредит с графиком по датам.".into(),
        ));
    };
    let metadata = extra_metadata(input)?;
    if loan_origin.is_some() || metadata.iter().any(|event| event.status.is_some()) {
        terms.prepayments = terms
            .prepayments
            .into_iter()
            .zip(metadata)
            .filter_map(|(event, metadata)| {
                (event.date > as_of || metadata.status == Some(ExtraStatus::Recorded))
                    .then_some(event)
            })
            .collect();
    }
    Ok(terms)
}

fn dated_result(
    balance_on: NaiveDate,
    mut terms: DatedLoanTerms,
    explicit_origin: bool,
    input: &Value,
) -> Result<Value, ApiError> {
    if balance_on != terms.issued_on {
        return Err(ApiError::Bad(
            "Дата исходного остатка должна совпадать с началом начисления.".into(),
        ));
    }
    let metadata = extra_metadata(input)?;
    let history_enabled = explicit_origin || metadata.iter().any(|entry| entry.status.is_some());
    let today = Utc::now().date_naive();
    let statuses: Vec<_> = metadata
        .iter()
        .map(|entry| entry.status.unwrap_or_default())
        .collect();
    if terms
        .prepayments
        .iter()
        .zip(&statuses)
        .any(|(event, status)| *status == ExtraStatus::Recorded && event.date > today)
    {
        return Err(ApiError::Bad(
            "Внесённый платёж не может быть в будущем.".into(),
        ));
    }
    if history_enabled && terms.as_of.is_none() {
        // Use the current date without rewriting the saved contract or exceeding the core horizon.
        let limit = balance_on
            .checked_add_days(Days::new(18_300))
            .unwrap_or(NaiveDate::MAX);
        terms.as_of = Some(today.max(balance_on).min(limit));
    }
    let currency = terms.principal.currency;
    let result = schedule(terms.clone())?;
    let regular: Decimal = result
        .payments
        .iter()
        .map(|row| row.payment.payment.amount)
        .sum();
    let extra: Decimal = result
        .prepayments
        .iter()
        .map(|row| row.allocation.amount.amount - row.allocation.excess.amount)
        .sum();
    let history = if history_enabled {
        Some(loan_history(terms, &statuses, &result, today)?)
    } else {
        None
    };
    let mut output = json!({
        "type":"loan",
        "calculation_model":result.calculation_version,
        "payments":result.payments,
        "prepayments":result.prepayments,
        "interest":result.total_interest,
        "total":Money::new(regular+extra,currency),
        "as_of":result.as_of,
        "outstanding_principal":result.outstanding_principal,
        "accrued_interest":result.accrued_interest
    });
    if let Some(history) = history {
        output["history"] = history;
    }
    Ok(output)
}

fn loan_history(
    terms: DatedLoanTerms,
    statuses: &[ExtraStatus],
    forecast: &DatedLoanSchedule,
    today: NaiveDate,
) -> Result<Value, ApiError> {
    let currency = terms.principal.currency;
    let money = |amount| Money::new(amount, currency);
    let mut ordered: Vec<_> = terms
        .prepayments
        .iter()
        .zip(statuses)
        .map(|(event, status)| (event.date, *status))
        .collect();
    ordered.sort_by_key(|(date, _)| *date);
    let recorded_count = statuses
        .iter()
        .filter(|&&s| s == ExtraStatus::Recorded)
        .count();
    let overdue_count = ordered
        .iter()
        .filter(|(date, status)| *status == ExtraStatus::Planned && *date < today)
        .count();
    let recorded = schedule(recorded_terms(&terms, statuses))?;
    let initial = (terms.issued_on, terms.principal);
    let mut baseline_terms = terms;
    baseline_terms.prepayments.clear();
    let baseline = schedule(baseline_terms)?;
    let future_interest: Decimal = forecast
        .payments
        .iter()
        .filter(|row| row.payment.date > forecast.as_of)
        .map(|row| row.payment.interest.amount)
        .chain(
            forecast
                .prepayments
                .iter()
                .filter(|row| row.allocation.date > forecast.as_of)
                .map(|row| row.allocation.paid_interest.amount),
        )
        .sum();
    let payoff_on = forecast
        .payments
        .iter()
        .map(|row| row.payment.date)
        .chain(
            forecast
                .prepayments
                .iter()
                .filter(|row| row.allocation.amount.amount > row.allocation.excess.amount)
                .map(|row| row.allocation.date),
        )
        .max();
    Ok(json!({
        "as_of":recorded.as_of,
        "estimated_principal":recorded.outstanding_principal,
        "estimated_interest":recorded.accrued_interest,
        "recorded_count":recorded_count,
        "planned_count":statuses.len()-recorded_count,
        "overdue_count":overdue_count,
        "event_statuses":ordered.iter().map(|(_,status)| status).collect::<Vec<_>>(),
        "baseline_interest":baseline.total_interest,
        "recorded_interest_savings":money(baseline.total_interest.amount-recorded.total_interest.amount),
        "forecast_interest_savings":money(baseline.total_interest.amount-forecast.total_interest.amount),
        "forecast_future_interest":money(future_interest),
        "forecast_payoff_on":payoff_on,
        "baseline_balances":balance_curve(initial, &baseline),
        "forecast_balances":balance_curve(initial, forecast)
    }))
}

fn balance_curve(
    initial: (NaiveDate, Money),
    schedule: &DatedLoanSchedule,
) -> Vec<(NaiveDate, Money)> {
    let mut curve = vec![initial];
    curve.extend(
        schedule
            .payments
            .iter()
            .map(|row| (row.payment.date, row.payment.remaining)),
    );
    curve.extend(
        schedule
            .prepayments
            .iter()
            .map(|row| (row.allocation.date, row.allocation.remaining_principal)),
    );
    // Stable ordering retains regular settlement before extras on the same day.
    curve.sort_by_key(|(date, _)| *date);
    curve
}

pub(in crate::cabinet) fn reconcile_loan(
    kind: &str,
    input: &Value,
    date: NaiveDate,
    reported: Money,
) -> Result<Value, ApiError> {
    if !matches!(kind, "loan" | "mortgage") {
        return Err(ApiError::Bad(
            "Сверка доступна для кредитов и ипотеки.".into(),
        ));
    }
    let settings = serde_json::from_value::<Settings>(input.clone())
        .map_err(|_| ApiError::Bad("Сначала настройте договор.".into()))?;
    let (balance_on, principal) = match &settings {
        Settings::Loan {
            balance_on, terms, ..
        } => (*balance_on, terms.principal),
        Settings::DatedLoan {
            balance_on, terms, ..
        } => (*balance_on, terms.principal),
        _ => return Err(ApiError::Bad("Сначала настройте договор.".into())),
    };
    if date < balance_on || date > Utc::now().date_naive() {
        return Err(ApiError::Bad(
            "Дата выписки вне периода учёта договора.".into(),
        ));
    }
    if principal.currency != reported.currency {
        return Err(ApiError::Bad("Для сверки нужна валюта договора.".into()));
    }
    let (expected, unconfirmed, model) = match settings {
        Settings::Loan { terms, .. } => {
            let rows =
                loan_schedule(terms, None).map_err(|error| ApiError::Bad(error.to_string()))?;
            let balance = rows
                .iter()
                .rfind(|row| row.date <= date)
                .map_or(principal, |row| row.remaining);
            (balance, 0, "monthly_rate")
        }
        Settings::DatedLoan { terms, .. } => {
            let metadata = extra_metadata(input)?;
            let statuses: Vec<_> = metadata
                .iter()
                .map(|entry| entry.status.unwrap_or_default())
                .collect();
            let unconfirmed = terms
                .prepayments
                .iter()
                .zip(&statuses)
                .filter(|(event, status)| event.date <= date && **status != ExtraStatus::Recorded)
                .count();
            let mut recorded = recorded_terms(&terms, &statuses);
            recorded.prepayments.retain(|event| event.date <= date);
            recorded.as_of = Some(date);
            let result = schedule(recorded)?;
            (
                result.outstanding_principal,
                unconfirmed,
                result.calculation_version,
            )
        }
        _ => return Err(ApiError::Bad("Сначала настройте договор.".into())),
    };
    let difference = reported.amount - expected.amount;
    Ok(json!({
        "valued_on":date,
        "reported_principal":reported,
        "estimated_principal":expected,
        "difference":Money::new(difference,reported.currency),
        "matches":difference.is_zero(),
        "unconfirmed_count":unconfirmed,
        "calculation_model":model
    }))
}
