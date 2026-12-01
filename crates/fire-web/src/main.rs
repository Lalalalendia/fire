#![forbid(unsafe_code)]

use axum::Router;
use axum::extract::{DefaultBodyLimit, Json, rejection::JsonRejection};
use axum::http::{StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use fire_core::{ComparisonInput, compare};
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let listen = std::env::var("FIRE_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    eprintln!("FIRE listening on {}", listener.local_addr()?);
    axum::serve(listener, app()).await?;
    Ok(())
}

fn app() -> Router {
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../static/index.html")) }),
        )
        .route("/health", get(|| async { "ok" }))
        .route(
            "/styles.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../static/styles.css"),
                )
            }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../static/app.js"),
                )
            }),
        )
        .route("/api/v1/compare", post(comparison))
        .layer(DefaultBodyLimit::max(64 * 1024))
}

async fn comparison(input: Result<Json<ComparisonInput>, JsonRejection>) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(error) => {
            return (
                error.status(),
                Json(json!({"error": "Проверьте даты, суммы и валюту в форме."})),
            )
                .into_response();
        }
    };
    match compare(&input) {
        Ok(result) => Json(result).into_response(),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({"error": error.to_string()})),
        )
            .into_response(),
    }
}
