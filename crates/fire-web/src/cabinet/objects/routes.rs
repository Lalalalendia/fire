mod credit_routes;
mod situations;

use axum::Router;
use axum::http::header;
use axum::routing::get;

use super::{
    Cabinet, bills, create, list, load, margins, movements, ownership, remove, schedules, update,
};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/objects.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/objects.js"),
                )
            }),
        )
        .route(
            "/object-workspace.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-workspace.js"),
                )
            }),
        )
        .route(
            "/object-property.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-property.js"),
                )
            }),
        )
        .route(
            "/object-cards.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-cards.js"),
                )
            }),
        )
        .route(
            "/object-settings.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-settings.js"),
                )
            }),
        )
        .route(
            "/object-loan-chart.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-loan-chart.js"),
                )
            }),
        )
        .merge(ownership::routes())
        .route(
            "/distributed-loan-controls.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-controls.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-payment.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-payment.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-review.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-review.js"),
                )
            }),
        )
        .route(
            "/distributed-loans.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loans.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-statement.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-statement.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-sharing.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-sharing.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-calendar.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-calendar.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-contributions.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-contributions.js"),
                )
            }),
        )
        .route(
            "/distributed-loan-contract.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/distributed-loan-contract.js"),
                )
            }),
        )
        .merge(credit_routes::routes())
        .merge(situations::routes())
        .merge(movements::routes())
        .route(
            "/movement-correction.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/movement-correction.js"),
                )
            }),
        )
        .route(
            "/object-movements.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-movements.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/movements",
            get(movements::list).post(movements::create),
        )
        .route(
            "/api/v1/cabinet/objects/{object_id}/movements/{kind}/{id}/remove",
            axum::routing::post(movements::remove),
        )
        .route(
            "/object-calendar.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-calendar.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/schedule",
            axum::routing::post(schedules::bind_schedule),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/schedule/disable",
            axum::routing::post(schedules::unbind_schedule),
        )
        .route(
            "/object-bills.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../static/object-bills.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/bills",
            get(bills::list).post(bills::save),
        )
        .route(
            "/api/v1/cabinet/objects/{object}/bills/{id}/remove",
            axum::routing::post(bills::remove),
        )
        .route(
            "/api/v1/cabinet/objects/{id}/margins",
            get(margins::list).post(margins::create),
        )
        .route("/api/v1/cabinet/objects", get(list).post(create))
        .route("/api/v1/cabinet/objects/{id}", get(load).post(update))
        .route(
            "/api/v1/cabinet/objects/{id}/remove",
            axum::routing::post(remove),
        )
}
