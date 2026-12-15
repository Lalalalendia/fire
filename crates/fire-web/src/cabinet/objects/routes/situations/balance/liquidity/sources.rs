use chrono::NaiveDate;
use sqlx::{Postgres, Transaction};

use super::scenario::{distribution, existing};
use super::{ApiError, Scope};

#[derive(Default)]
pub(super) struct Sources {
    pub(super) existing: Vec<existing::Source>,
    pub(super) distributions: Vec<distribution::Source>,
}

pub(super) async fn load(
    tx: &mut Transaction<'_, Postgres>,
    scope: Scope,
    through: NaiveDate,
) -> Result<Sources, ApiError> {
    Ok(Sources {
        existing: existing::load(tx, scope, through).await?,
        distributions: distribution::load(tx, scope, through).await?,
    })
}
