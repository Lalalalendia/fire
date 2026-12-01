use axum::Router;
use axum::response::Html;
use axum::routing::get;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Section {
    Objects,
    Ledger,
    Strategies,
    Tools,
}

#[derive(Clone, Copy)]
pub(crate) struct CabinetAvailable(pub(crate) bool);

pub(crate) fn page(template: &str, active: Section, cabinet: bool) -> Html<String> {
    let home = if cabinet { "/cabinet" } else { "/" };
    let mut header = format!(
        r#"<header class="topbar"><div class="topbar-inner">
<a class="brand" href="{home}">FIRE<span aria-hidden="true">.</span></a>
<nav aria-label="Разделы">"#
    );
    for (section, href, label) in [
        (Section::Objects, "/cabinet", "Мои объекты"),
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
    Html(template.replace("<!-- fire-navigation -->", &header))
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
    use super::{Section, page};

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
    fn guest_header_has_no_unavailable_routes() {
        let html = page("<!-- fire-navigation -->", Section::Tools, false).0;
        assert!(!html.contains("/cabinet"));
        assert!(html.contains(r#"href="/tools" aria-current="page""#));
    }
}
