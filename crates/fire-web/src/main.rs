#![forbid(unsafe_code)]

mod cabinet;
mod navigation;
mod static_assets;
mod tools;

use axum::extract::{DefaultBodyLimit, Json, RawQuery, rejection::JsonRejection};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Router};
use fire_core::{ComparisonInput, compare};
use serde_json::json;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let listen = std::env::var("FIRE_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    eprintln!("FIRE listening on {}", listener.local_addr()?);
    let app = match std::env::var("FIRE_DATABASE_URL") {
        Ok(database_url) => {
            let origin = std::env::var("FIRE_PUBLIC_ORIGIN")?;
            app(true)
                .merge(navigation::cabinet_pages())
                .merge(cabinet::routes(
                    cabinet::Cabinet::connect(&database_url, &origin).await?,
                ))
        }
        Err(std::env::VarError::NotPresent) => app(false).route("/ready", get(|| async { "ok" })),
        Err(error) => return Err(error.into()),
    };
    axum::serve(
        listener,
        app.layer(axum::middleware::map_response(safety_headers))
            .layer(DefaultBodyLimit::max(64 * 1024)),
    )
    .await?;
    Ok(())
}

fn app(cabinet_available: bool) -> Router {
    Router::new()
        .route("/", get(guest_page))
        .route("/health", get(|| async { "ok" }))
        .route("/assets/{revision}/{name}", get(static_assets::serve))
        .route("/api/v1/version", get(navigation::version))
        .route(
            "/robots.txt",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
                    "User-agent: *\nDisallow: /cabinet\nDisallow: /api/\nDisallow: /*?saved=\n",
                )
            }),
        )
        .route(
            "/favicon.svg",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../static/favicon.svg"),
                )
            }),
        )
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
        .merge(tools::routes())
        .layer(Extension(navigation::CabinetAvailable(cabinet_available)))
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

async fn safety_headers(mut response: Response) -> Response {
    // Only the content-addressed asset handler can opt out of no-store.
    let cache = if response
        .extensions()
        .get::<static_assets::ImmutableAsset>()
        .is_some()
    {
        "private, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
        ),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    response
}

async fn guest_page(
    Extension(available): Extension<navigation::CabinetAvailable>,
    RawQuery(query): RawQuery,
) -> Response {
    let mut response = navigation::page(
        include_str!("../static/index.html"),
        navigation::Section::Strategies,
        available.0,
    )
    .into_response();
    if query.is_some_and(|query| {
        url::form_urlencoded::parse(query.as_bytes()).any(|(key, _)| key == "saved")
    }) {
        response.headers_mut().insert(
            "x-robots-tag",
            HeaderValue::from_static("noindex, nofollow"),
        );
    }
    response
}
