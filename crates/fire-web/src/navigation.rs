use axum::response::Html;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Section {
    Objects,
    Ledger,
    Strategies,
    Tools,
}

#[derive(Clone, Copy)]
pub(crate) struct CabinetAvailable(pub(crate) bool);

fn validated_commit(value: Option<&str>) -> Option<&str> {
    value.filter(|sha| sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn build_commit() -> Option<&'static str> {
    validated_commit(option_env!("FIRE_BUILD_COMMIT"))
}

fn build_label() -> String {
    let version = env!("CARGO_PKG_VERSION");
    match build_commit() {
        Some(sha) => format!("FIRE v{version} · {}", &sha[..8]),
        None => format!("FIRE v{version} · без SHA"),
    }
}

pub(crate) async fn version() -> Json<Value> {
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "commit": build_commit(),
        "label": build_label()
    }))
}

pub(crate) fn page(template: &str, active: Section, cabinet: bool) -> Html<String> {
    let home = if cabinet { "/cabinet#map" } else { "/" };
    let mut header = format!(
        r#"<header class="topbar"><div class="topbar-inner">
<a class="brand" href="{home}">FIRE<span aria-hidden="true">.</span></a>
<nav aria-label="Разделы">"#
    );
    for (section, href, label) in [
        (Section::Objects, "/cabinet#map", "Мои финансы"),
        (Section::Ledger, "/cabinet/ledger", "Операции и календарь"),
        (Section::Strategies, "/", "Стратегии"),
        (Section::Tools, "/tools", "Расчёты"),
    ] {
        if !cabinet && matches!(section, Section::Objects | Section::Ledger) {
            continue;
        }
        let current = if active == section {
            r#" aria-current="page""#
        } else {
            ""
        };
        header.push_str(&format!(r#"<a href="{href}"{current}>{label}</a>"#));
    }
    header.push_str("</nav></div></header>");
    let footer = format!(
        r#"<footer class="build-info" title="{}">{}</footer>"#,
        build_commit().unwrap_or("SHA сборки неизвестен"),
        build_label()
    );
    Html(
        crate::static_assets::version_page_assets(template)
            .replace("<!-- fire-navigation -->", &header)
            .replace("</body>", &format!("{footer}</body>")),
    )
}

pub(crate) fn cabinet_pages() -> Router {
    Router::new()
        .route("/cabinet", get(objects_page))
        .route("/cabinet/objects/{id}", get(objects_page))
        .route(
            "/cabinet/ledger",
            get(|| async {
                page(
                    include_str!("../static/cabinet.html"),
                    Section::Ledger,
                    true,
                )
            }),
        )
}

async fn objects_page() -> Html<String> {
    page(
        include_str!("../static/objects.html"),
        Section::Objects,
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::{Section, build_commit, build_label, page, validated_commit};

    #[test]
    fn stable_header_for_every_section() {
        let sections = [
            Section::Objects,
            Section::Ledger,
            Section::Strategies,
            Section::Tools,
        ];
        let expected = page("<!-- fire-navigation -->", Section::Objects, true)
            .0
            .replace(r#" aria-current="page""#, "");
        for section in sections {
            let html = page("<!-- fire-navigation -->", section, true).0;
            assert_eq!(html.matches(r#"aria-current="page""#).count(), 1);
            assert_eq!(html.replace(r#" aria-current="page""#, ""), expected);
        }
    }

    #[test]
    fn build_identity_is_shared_and_safe() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        assert_eq!(validated_commit(Some(sha)), Some(sha));
        assert_eq!(validated_commit(None), None);
        assert_eq!(validated_commit(Some("")), None);
        assert_eq!(validated_commit(Some("<script>")), None);
        for cabinet in [false, true] {
            for section in [
                Section::Objects,
                Section::Ledger,
                Section::Strategies,
                Section::Tools,
            ] {
                let html = page("<body><!-- fire-navigation --></body>", section, cabinet).0;
                assert_eq!(html.matches("class=\"build-info\"").count(), 1);
                assert!(html.contains(&build_label()));
                if let Some(sha) = build_commit() {
                    assert!(html.contains(sha));
                }
            }
        }
    }

    #[test]
    fn guest_header_has_no_unavailable_routes() {
        let html = page("<!-- fire-navigation -->", Section::Tools, false).0;
        assert!(!html.contains("/cabinet"));
        assert!(html.contains(r#"href="/tools" aria-current="page""#));
    }
}
