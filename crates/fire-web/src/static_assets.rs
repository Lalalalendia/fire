//! Cache only embedded public resources addressed by their actual contents.
//! Unversioned routes remain available for old links and always use no-store.

use std::sync::OnceLock;

use axum::Extension;
use axum::extract::Path;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use sha2::{Digest, Sha256};

use crate::navigation::CabinetAvailable;

#[derive(Clone, Copy)]
pub(crate) struct ImmutableAsset;

struct Asset {
    name: &'static str,
    mime: &'static str,
    body: &'static str,
    cabinet_only: bool,
}

macro_rules! asset {
    ($name:literal, $mime:expr, $cabinet_only:expr) => {
        Asset {
            name: $name,
            mime: $mime,
            body: include_str!(concat!("../static/", $name)),
            cabinet_only: $cabinet_only,
        }
    };
}

const JS: &str = "text/javascript; charset=utf-8";
const ASSETS: &[Asset] = &[
    asset!("favicon.svg", "image/svg+xml", false),
    asset!("styles.css", "text/css; charset=utf-8", false),
    asset!("app.js", JS, false),
    asset!("loan-tools.js", JS, false),
    asset!("portfolio-editor.js", JS, false),
    asset!("bond-workspace.js", JS, false),
    asset!("bond-ui-common.js", JS, false),
    asset!("bond-mortgage-ui.js", JS, false),
    asset!("ofz-tools.js", JS, false),
    asset!("calculator-ui.js", JS, false),
    asset!("tools.js", JS, false),
    asset!("cabinet.js", JS, true),
    asset!("cabinet-date.js", JS, true),
    asset!("ledger-plans.js", JS, true),
    asset!("journal-operations.js", JS, true),
    asset!("calendar-activity.js", JS, true),
    asset!("ledger-movement.js", JS, true),
    asset!("movement-correction.js", JS, true),
    asset!("distributed-loan-calendar.js", JS, true),
    asset!("distributed-loan-contributions.js", JS, true),
    asset!("distributed-loan-contract.js", JS, true),
    asset!("distributed-loan-controls.js", JS, true),
    asset!("distributed-loan-payment.js", JS, true),
    asset!("distributed-loan-review.js", JS, true),
    asset!("distributed-loan-statement.js", JS, true),
    asset!("distributed-loan-sharing.js", JS, true),
    asset!("distributed-loans.js", JS, true),
    asset!("object-assets.js", JS, true),
    asset!("object-bills.js", JS, true),
    asset!("object-calendar.js", JS, true),
    asset!("object-cards.js", JS, true),
    asset!("object-workspace.js", JS, true),
    asset!("object-property.js", JS, true),
    asset!("object-cash.js", JS, true),
    asset!("object-loan-chart.js", JS, true),
    asset!("object-movements.js", JS, true),
    asset!("object-portfolio.js", JS, true),
    asset!("object-savings-interest.js", JS, true),
    asset!("object-savings.js", JS, true),
    asset!("object-settings.js", JS, true),
    asset!("object-strategies.js", JS, true),
    asset!("object-strategy-summary.js", JS, true),
    asset!("objects.js", JS, true),
    asset!("situations.js", JS, true),
    asset!("situation-workspace.js", JS, true),
    asset!("situation-scenarios.js", JS, true),
    asset!("situation-graph.js", JS, true),
    asset!("situation-scenario-editors.js", JS, true),
    asset!("situation-funding.js", JS, true),
    asset!("session-controls.js", JS, true),
    asset!("object-daily.js", JS, true),
    asset!("statement-import.js", JS, true),
    asset!("statement-review.js", JS, true),
];

fn revision() -> &'static str {
    static REVISION: OnceLock<String> = OnceLock::new();
    REVISION.get_or_init(|| {
        let mut digest = Sha256::new();
        // Include names, MIME policy and bytes. Length framing avoids ambiguity.
        for asset in ASSETS {
            for part in [
                asset.name.as_bytes(),
                asset.mime.as_bytes(),
                asset.body.as_bytes(),
            ] {
                digest.update((part.len() as u64).to_be_bytes());
                digest.update(part);
            }
            digest.update([u8::from(asset.cabinet_only)]);
        }
        format!("{:x}", digest.finalize())
    })
}

pub(crate) fn version_page_assets(template: &str) -> String {
    let mut html = template.to_owned();
    for name in [
        "favicon.svg",
        "styles.css",
        "app.js",
        "tools.js",
        "cabinet.js",
        "objects.js",
    ] {
        html = html.replace(
            &format!("=\"/{name}\""),
            &format!("=\"/assets/{}/{name}\"", revision()),
        );
    }
    html
}

pub(crate) async fn serve(
    Extension(available): Extension<CabinetAvailable>,
    Path((requested_revision, name)): Path<(String, String)>,
) -> Response {
    if requested_revision != revision() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some(asset) = ASSETS
        .iter()
        .find(|asset| asset.name == name && (!asset.cabinet_only || available.0))
    else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = ([(header::CONTENT_TYPE, asset.mime)], asset.body).into_response();
    response.extensions_mut().insert(ImmutableAsset);
    response
}

#[cfg(test)]
mod tests {
    use super::{ASSETS, revision, version_page_assets};

    #[test]
    fn stable_content_revision_and_versioned_entries() {
        assert_eq!(revision().len(), 64);
        assert!(revision().bytes().all(|byte| byte.is_ascii_hexdigit()));
        let html = version_page_assets(
            r#"<link href="/styles.css"><script src="/objects.js"></script><a href="/cabinet">x</a>"#,
        );
        assert!(html.contains(&format!("/assets/{}/styles.css", revision())));
        assert!(html.contains(&format!("/assets/{}/objects.js", revision())));
        assert!(html.contains(r#"href="/cabinet""#));
        let mut names = std::collections::BTreeSet::new();
        for asset in ASSETS {
            assert!(names.insert(asset.name));
            assert!(!asset.body.is_empty());
        }
    }
}
