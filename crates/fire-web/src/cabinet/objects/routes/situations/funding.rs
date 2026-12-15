mod exposures;
mod groups;
pub(super) mod preview;
mod saved;
mod stress;

use axum::Router;
use axum::http::header;
use axum::routing::{get, post};
use fire_core::FundingFee;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{ApiError, Cabinet};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Role {
    Contract,
    Asset,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Member {
    object_id: Uuid,
    role: Role,
    #[serde(default)]
    fees: Vec<FundingFee>,
    #[serde(default)]
    fees_complete: bool,
}

#[derive(Deserialize, Serialize)]
struct Group {
    id: Uuid,
    revision: i64,
    situation_revision: i64,
    label: String,
    description: String,
    archived: bool,
    members: Vec<Member>,
    #[serde(default)]
    exposures: Vec<exposures::Exposure>,
}

fn invalid(message: &str) -> ApiError {
    ApiError::Bad(message.into())
}

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/situation-funding.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../../../../static/situation-funding.js"),
                )
            }),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups",
            get(groups::list).post(groups::save),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}",
            get(groups::get),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}/revisions",
            get(groups::history),
        )
        .route(
            "/api/v1/cabinet/situations/{id}/funding-groups/{group_id}/preview",
            post(preview::preview),
        )
        .merge(saved::routes())
}
