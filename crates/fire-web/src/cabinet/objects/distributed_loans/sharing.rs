mod grants;
mod view;

use axum::Router;
use axum::routing::{get, post};

use super::super::super::{ApiError, Cabinet, auth, label};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/access",
            get(grants::list).post(grants::create),
        )
        .route(
            "/api/v1/cabinet/distributed-loans/{id}/access/{access_id}/revoke",
            post(grants::revoke),
        )
        .route(
            "/api/v1/cabinet/shared-distributed-loans",
            get(view::list),
        )
        .route(
            "/api/v1/cabinet/shared-distributed-loans/accept",
            post(grants::accept),
        )
        .route(
            "/api/v1/cabinet/shared-distributed-loans/{access_id}",
            get(view::load),
        )
}
