use axum::extract::{Json, RawQuery, rejection::JsonRejection};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Router};
use fire_core::{
    AllocationSearch, BondInput, CalculationError, CashLadder, CreditChainInput, DatedLoanTerms,
    LoanPayoffTerms, MarginInput, PortfolioInput, calculate_bond, calculate_credit_chain,
    calculate_loan_payoff, calculate_margin, calculate_portfolio_draft, cash_ladder,
    dated_loan_schedule, search_allocations,
};
use fire_core::{BondCoverageInput, solve_bond_coverage};
use fire_core::{BondIncomeInput, project_bond_income};
use fire_core::{BondMortgageInput, compare_bond_mortgage};
use fire_core::{BondOrderInput, calculate_bond_order};
use fire_core::{
    BondPurchaseInput, BondScheduleRequest, build_bond_schedule, preview_bond_purchase,
};
use fire_core::{BondTargetInput, solve_bond_target};
use fire_core::{MonthlyStrategyInput, compare_monthly_strategies};
use fire_core::{OfzStrategyInput, compare_ofz_strategies};
use serde::Serialize;
use serde_json::json;
use tokio::sync::Semaphore;

pub(crate) static BOND_SCENARIO_SLOTS: Semaphore = Semaphore::const_new(2);

pub(crate) fn routes() -> Router {
    Router::new()
        .route("/tools", get(tools_page))
        .route(
            "/tools.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/tools.js"),
                )
            }),
        )
        .route(
            "/portfolio-editor.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/portfolio-editor.js"),
                )
            }),
        )
        .route(
            "/bond-workspace.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/bond-workspace.js"),
                )
            }),
        )
        .route(
            "/bond-ui-common.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/bond-ui-common.js"),
                )
            }),
        )
        .route(
            "/bond-mortgage-ui.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/bond-mortgage-ui.js"),
                )
            }),
        )
        .route(
            "/calculator-ui.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/calculator-ui.js"),
                )
            }),
        )
        .route(
            "/ofz-tools.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/ofz-tools.js"),
                )
            }),
        )
        .route(
            "/loan-tools.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/loan-tools.js"),
                )
            }),
        )
        .route(
            "/api/v1/tools/credit-chain",
            post(
                |input: Result<Json<CreditChainInput>, JsonRejection>| async move {
                    calculation(input, |input| calculate_credit_chain(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/loan-schedule",
            post(
                |input: Result<Json<DatedLoanTerms>, JsonRejection>| async move {
                    calculation(input, dated_loan_schedule)
                },
            ),
        )
        .route(
            "/api/v1/tools/loan-payoff",
            post(
                |input: Result<Json<LoanPayoffTerms>, JsonRejection>| async move {
                    calculation(input, |input| calculate_loan_payoff(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/monthly-strategies",
            post(
                |input: Result<Json<MonthlyStrategyInput>, JsonRejection>| async move {
                    calculation(input, |input| compare_monthly_strategies(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/bond",
            post(|input: Result<Json<BondInput>, JsonRejection>| async move {
                calculation(input, |input| calculate_bond(&input))
            }),
        )
        .route(
            "/api/v1/tools/bond-schedule",
            post(
                |input: Result<Json<BondScheduleRequest>, JsonRejection>| async move {
                    calculation(input, |input| build_bond_schedule(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-purchase-preview",
            post(
                |input: Result<Json<BondPurchaseInput>, JsonRejection>| async move {
                    calculation(input, preview_bond_purchase)
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-target",
            post(
                |input: Result<Json<BondTargetInput>, JsonRejection>| async move {
                    bounded_bond_scenario(input, solve_bond_target).await
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-coverage",
            post(
                |input: Result<Json<BondCoverageInput>, JsonRejection>| async move {
                    bounded_bond_scenario(input, solve_bond_coverage).await
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-mortgage",
            post(
                |input: Result<Json<BondMortgageInput>, JsonRejection>| async move {
                    bounded_bond_scenario(input, compare_bond_mortgage).await
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-order",
            post(
                |input: Result<Json<BondOrderInput>, JsonRejection>| async move {
                    calculation(input, calculate_bond_order)
                },
            ),
        )
        .route(
            "/api/v1/tools/bond-income",
            post(
                |input: Result<Json<BondIncomeInput>, JsonRejection>| async move {
                    calculation(input, |input| project_bond_income(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/margin",
            post(
                |input: Result<Json<MarginInput>, JsonRejection>| async move {
                    calculation(input, |input| calculate_margin(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/allocations",
            post(
                |input: Result<Json<AllocationSearch>, JsonRejection>| async move {
                    calculation(input, |input| search_allocations(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/ladder",
            post(
                |input: Result<Json<CashLadder>, JsonRejection>| async move {
                    calculation(input, |input| cash_ladder(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/ofz-strategies",
            post(
                |input: Result<Json<OfzStrategyInput>, JsonRejection>| async move {
                    calculation(input, |input| compare_ofz_strategies(&input))
                },
            ),
        )
        .route(
            "/api/v1/tools/portfolio",
            post(
                |input: Result<Json<PortfolioInput>, JsonRejection>| async move {
                    calculation(input, |input| calculate_portfolio_draft(&input))
                },
            ),
        )
}

async fn bounded_bond_scenario<Input, Output>(
    input: Result<Json<Input>, JsonRejection>,
    calculate: impl FnOnce(Input) -> Result<Output, CalculationError> + Send + 'static,
) -> Response
where
    Input: Send + 'static,
    Output: Serialize,
{
    let Ok(slot) = BOND_SCENARIO_SLOTS.try_acquire() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"Расчёт занят. Повторите запрос позже."})),
        )
            .into_response();
    };
    match tokio::task::spawn_blocking(move || {
        let _slot = slot;
        calculation(input, calculate)
    })
    .await
    {
        Ok(response) => response,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn calculation<Input, Output: Serialize>(
    input: Result<Json<Input>, JsonRejection>,
    calculate: impl FnOnce(Input) -> Result<Output, CalculationError>,
) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(error) => {
            return (
                error.status(),
                Json(json!({"error":"Проверьте даты, числа и валюты."})),
            )
                .into_response();
        }
    };
    match calculate(input) {
        Ok(result) => Json(result).into_response(),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"error":error.to_string()})),
        )
            .into_response(),
    }
}

async fn tools_page(
    Extension(available): Extension<crate::navigation::CabinetAvailable>,
    RawQuery(query): RawQuery,
) -> Response {
    let mut response = crate::navigation::page(
        include_str!("../static/tools.html"),
        crate::navigation::Section::Tools,
        available.0,
    )
    .into_response();
    if query.is_some_and(|query| {
        url::form_urlencoded::parse(query.as_bytes()).any(|(key, _)| key == "portfolio")
    }) {
        response.headers_mut().insert(
            "x-robots-tag",
            HeaderValue::from_static("noindex, nofollow"),
        );
    }
    response
}
