use axum::Router;

use super::super::{Cabinet, distributed_bank, distributed_loans};

pub(super) fn routes() -> Router<Cabinet> {
    Router::new()
        .merge(distributed_loans::routes())
        .merge(distributed_bank::routes())
}
