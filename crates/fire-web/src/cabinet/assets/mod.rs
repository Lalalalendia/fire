mod cash;
mod daily_savings;
mod links;
mod report_currency;
mod saved_strategy;
mod summary;
mod valuations;

pub(super) use daily_savings::{
    calendar_interest, historical_interest_notes, validate_interest_plan,
};

use axum::Router;
use axum::http::header;
use axum::routing::get;

use super::Cabinet;

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(saved_strategy::routes())
        .merge(cash::routes())
        .merge(daily_savings::routes())
        .route("/api/v1/cabinet/summary", get(summary::report))
        .route(
            "/api/v1/cabinet/objects/{id}/portfolio",
            get(links::portfolio).post(links::connect_portfolio),
        )
        .route(
            "/object-portfolio.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-portfolio.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/valuations",
            get(valuations::list).post(valuations::save),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/valuations/{date}/reconciliation",
            get(valuations::reconcile),
        )
        .route(
            "/object-assets.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-assets.js"),
                )
            }),
        )
}

fn asset_kind(kind: &str) -> Option<bool> {
    match kind {
        "property" | "deposit" | "savings" | "portfolio" => Some(false),
        "loan" | "mortgage" | "credit_card" | "installment" | "margin" => Some(true),
        _ => None,
    }
}
