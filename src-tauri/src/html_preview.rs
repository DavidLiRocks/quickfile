//! Revocable, directory-scoped local web pages. The frame receives no IPC or read token.
use crate::broker::Broker;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{
    http::{Request, Response},
    Manager,
};

// Generated anchors, script references and the bridge can push an exact-limit
// source over its disk size. Keep the combined serialized page and scripts bounded.
const MAX_PREVIEW_BYTES: usize = crate::contracts03::MAX_HTML as usize + 1024 * 1024;
// Each extracted script corresponds to a node in the bounded HTML parser.
const MAX_INLINE_SCRIPTS: usize = 50_000;

struct Page {
    resource_scope_token: String,
    html: String,
    inline_scripts: Vec<String>,
    interactive: bool,
}
#[derive(Default)]
pub struct HtmlPreviews {
    pages: Mutex<HashMap<String, Arc<Page>>>,
}
impl HtmlPreviews {
    fn create(
        &self,
        broker: &Broker,
        token: String,
        html: String,
        inline_scripts: Vec<String>,
        interactive: bool,
    ) -> Result<String, String> {
        if inline_scripts.len() > MAX_INLINE_SCRIPTS {
            return Err("RESOURCE_BUDGET".into());
        }
        let bytes = inline_scripts
            .iter()
            .try_fold(html.len(), |total, source| total.checked_add(source.len()));
        if !bytes.is_some_and(|bytes| bytes <= MAX_PREVIEW_BYTES) {
            return Err("FILE_TOO_LARGE".into());
        }
        broker.validate_html_scope(&token)?;
        let mut pages = self.pages.lock().map_err(|_| "INTERNAL")?;
        if pages.len() >= 8 {
            return Err("RESOURCE_BUDGET".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        pages.insert(
            id.clone(),
            Arc::new(Page {
                resource_scope_token: token,
                html,
                inline_scripts,
                interactive,
            }),
        );
        Ok(id)
    }
    fn close(&self, id: &str) {
        if let Ok(mut pages) = self.pages.lock() {
            pages.remove(id);
        }
    }
    fn active_page(&self, broker: &Broker, id: &str) -> Result<Arc<Page>, String> {
        let page = self
            .pages
            .lock()
            .map_err(|_| "INTERNAL")?
            .get(id)
            .cloned()
            .ok_or("TOKEN_EXPIRED")?;
        broker.validate_html_scope(&page.resource_scope_token)?;
        Ok(page)
    }
    #[cfg(target_os = "macos")]
    pub fn validate_print(&self, broker: &Broker, id: &str) -> Result<(), String> {
        if !self.active_page(broker, id)?.interactive {
            return Err("RESOURCE_FORBIDDEN".into());
        }
        Ok(())
    }
    fn read(&self, broker: &Broker, path: &str) -> Result<(&'static str, Vec<u8>, bool), String> {
        let (id, reference) = path
            .strip_prefix('/')
            .and_then(|p| p.split_once('/'))
            .ok_or("RESOURCE_FORBIDDEN")?;
        let page = self.active_page(broker, id)?;
        match reference {
            "__document__.html" => Ok((
                "text/html; charset=utf-8",
                page.html.as_bytes().to_vec(),
                page.interactive,
            )),
            "__qf_bridge.js" => Ok((
                "text/javascript; charset=utf-8",
                include_bytes!("../../public/runtime/html-product-bridge.js").to_vec(),
                false,
            )),
            _ => {
                // Keep the virtual script next to the document so module imports
                // use the existing document-relative resource paths.
                let inline_script = reference
                    .strip_prefix("__qf_inline_")
                    .and_then(|name| name.strip_suffix(".js"))
                    .and_then(|name| {
                        let index = name.parse::<usize>().ok()?;
                        (name == index.to_string()).then_some(index)
                    })
                    .and_then(|index| page.inline_scripts.get(index));
                if let Some(source) = inline_script {
                    return Ok((
                        "text/javascript; charset=utf-8",
                        source.as_bytes().to_vec(),
                        false,
                    ));
                }
                let resource =
                    broker.resolve_resource(&page.resource_scope_token, None, reference)?;
                let mut bytes = Vec::with_capacity(resource.size_bytes as usize);
                for offset in (0..resource.size_bytes).step_by(crate::broker::MAX_RANGE as usize) {
                    bytes.extend(broker.read_resource(
                        &resource.resource_token,
                        offset,
                        (resource.size_bytes - offset).min(crate::broker::MAX_RANGE),
                    )?);
                }
                let mime = match resource.mime.as_str() {
                    "text/javascript" => "text/javascript",
                    "text/css" => "text/css",
                    "image/png" => "image/png",
                    "image/jpeg" => "image/jpeg",
                    "image/gif" => "image/gif",
                    "image/webp" => "image/webp",
                    "image/svg+xml" => "image/svg+xml",
                    "font/woff" => "font/woff",
                    "font/woff2" => "font/woff2",
                    "font/ttf" => "font/ttf",
                    "font/otf" => "font/otf",
                    _ => return Err("RESOURCE_TYPE".into()),
                };
                Ok((mime, bytes, false))
            }
        }
    }
    pub fn respond(&self, broker: &Broker, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let result = if request.method() == "GET" || request.method() == "HEAD" {
            self.read(broker, request.uri().path())
        } else {
            Err("RESOURCE_FORBIDDEN".into())
        };
        let (status, mime, bytes, interactive) = match result {
            Ok((mime, bytes, interactive)) => (200, mime, bytes, interactive),
            Err(_) => (
                404,
                "text/plain",
                b"Local preview resource unavailable".to_vec(),
                false,
            ),
        };
        // Only the interactive document may load HTTPS assets. Keep the app,
        // legacy local shells and individual resource responses offline.
        let remote = if interactive { " https:" } else { "" };
        let mut policy = format!("sandbox allow-scripts; default-src 'none'; script-src qf-html: http://qf-html.localhost{remote}; style-src qf-html: http://qf-html.localhost{remote} 'unsafe-inline'; img-src qf-html: http://qf-html.localhost{remote} data:; font-src qf-html: http://qf-html.localhost{remote} data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
        if interactive {
            policy.push_str("; script-src-attr 'unsafe-inline'");
        }
        Response::builder()
            .status(status)
            .header("Content-Type", mime)
            .header("Content-Security-Policy", policy)
            .header("X-Content-Type-Options", "nosniff")
            .header("Cache-Control", "no-store")
            .header("Access-Control-Allow-Origin", "*")
            .header("Referrer-Policy", "no-referrer")
            .body(if request.method() == "HEAD" {
                vec![]
            } else {
                bytes
            })
            .unwrap()
    }
}
#[tauri::command]
pub async fn create_html_preview(
    app: tauri::AppHandle,
    resource_scope_token: String,
    html: String,
    inline_scripts: Option<Vec<String>>,
    interactive: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<HtmlPreviews>().create(
            &app.state::<Broker>(),
            resource_scope_token,
            html,
            inline_scripts.unwrap_or_default(),
            interactive.unwrap_or(false),
        )
    })
    .await
    .map_err(|_| "INTERNAL".to_string())?
}
#[tauri::command]
pub fn close_html_preview(pages: tauri::State<HtmlPreviews>, preview_id: String) {
    pages.close(&preview_id);
}

/// Only the initial application navigation is privileged. Subsequent document
/// navigation stays inside a known preview or an opaque app-owned srcdoc frame.
pub fn allow_navigation(url: &url::Url, booted: &std::sync::atomic::AtomicBool) -> bool {
    use std::sync::atomic::Ordering;
    if url.scheme() == "about" && matches!(url.path(), "blank" | "srcdoc") {
        return true;
    }
    if (url.scheme() == "qf-html" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http"
            && url.host_str() == Some("qf-html.localhost")
            && url.port().is_none())
    {
        return true;
    }
    let app = url.scheme() == "tauri" && url.host_str() == Some("localhost")
        || url.scheme() == "http"
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none()
        || cfg!(debug_assertions)
            && url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.port() == Some(1420);
    app && !booted.swap(true, Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn respond(
        pages: &HtmlPreviews,
        broker: &Broker,
        id: &str,
        reference: &str,
    ) -> Response<Vec<u8>> {
        pages.respond(
            broker,
            Request::builder()
                .uri(format!("qf-html://localhost/{id}/{reference}"))
                .body(vec![])
                .unwrap(),
        )
    }

    fn resource_scope(broker: &Broker, path: &Path) -> String {
        let document = broker.register_document(path).unwrap();
        broker
            .open_document_resources(&document.id, &document.registration_id, 1)
            .unwrap()
            .resource_scope_token
    }

    #[test]
    fn preview_authority_types_root_and_revocation() {
        let dir = std::env::temp_dir().join(format!("qf-html-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        let html = concat!(
            "<link rel='stylesheet' href='assets/app.css'><div id='root'></div>",
            "<script src='assets/app.js'></script><script src='__qf_bridge.js'></script>"
        );
        let script = "document.body.textContent='page'";
        let css = "body { color: black }";
        std::fs::write(dir.join("index.html"), "<div id='root'></div>").unwrap();
        std::fs::write(dir.join("assets/app.js"), script).unwrap();
        std::fs::write(dir.join("assets/app.css"), css).unwrap();
        std::fs::write(dir.join("assets/bad.js"), b"\xff").unwrap();
        std::fs::write(dir.join("private.txt"), "not a web resource").unwrap();
        let broker = Broker::default();
        let pages = HtmlPreviews::default();
        let doc = broker.register(&dir.join("index.html")).unwrap();
        let lease = broker.begin(&doc, 1).unwrap();
        assert!(pages
            .create(&broker, "forged".into(), "html".into(), vec![], false)
            .is_err());
        let id = pages
            .create(
                &broker,
                lease.read_token.clone(),
                html.into(),
                vec![],
                false,
            )
            .unwrap();
        for (reference, mime, bytes) in [
            (
                "__document__.html",
                "text/html; charset=utf-8",
                html.as_bytes(),
            ),
            ("assets/app.js", "text/javascript", script.as_bytes()),
            ("assets/app.css", "text/css", css.as_bytes()),
            (
                "__qf_bridge.js",
                "text/javascript; charset=utf-8",
                include_bytes!("../../public/runtime/html-product-bridge.js").as_slice(),
            ),
        ] {
            let response = respond(&pages, &broker, &id, reference);
            assert_eq!(response.status(), 200, "{reference}");
            assert_eq!(response.headers()["Content-Type"], mime);
            assert_eq!(response.body().as_slice(), bytes);
        }
        for path in [
            "../index.html",
            "%2e%2e/private.txt",
            "private.txt",
            "assets/bad.js",
            "/etc/passwd",
        ] {
            assert!(
                pages.read(&broker, &format!("/{id}/{path}")).is_err(),
                "{path}"
            );
        }
        pages.close(&id);
        assert!(pages
            .read(&broker, &format!("/{id}/assets/app.js"))
            .is_err());
        let id = pages
            .create(
                &broker,
                lease.read_token.clone(),
                "html".into(),
                vec![],
                false,
            )
            .unwrap();
        broker.end(&lease.read_token);
        assert!(pages
            .read(&broker, &format!("/{id}/__document__.html"))
            .is_err());
        pages.close(&id);
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn printing_requires_an_active_interactive_html_scope() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.html");
        std::fs::write(&path, "Report").unwrap();
        let broker = Broker::default();
        let pages = HtmlPreviews::default();
        let token = resource_scope(&broker, &path);
        let create = |live| {
            pages
                .create(&broker, token.clone(), "Report".into(), vec![], live)
                .unwrap()
        };
        let live = create(true);
        let passive = create(false);
        assert!(pages.validate_print(&broker, &live).is_ok());
        assert!(pages.validate_print(&broker, &passive).is_err());
        pages.close(&live);
        assert!(pages.validate_print(&broker, &live).is_err());
        let revoked = create(true);
        broker.close_document_resources(&token);
        assert!(pages.validate_print(&broker, &revoked).is_err());
    }

    #[test]
    fn inline_scripts_are_bound_to_their_preview_and_resource_scope() {
        let dir = std::env::temp_dir().join(format!("qf-html-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("index.html");
        let html = "<script src='__qf_inline_0.js'></script>";
        std::fs::write(&path, html).unwrap();
        let broker = Broker::default();
        let token = resource_scope(&broker, &path);
        let pages = HtmlPreviews::default();
        let first_source = "document.title = '预览'";
        let second_source = "document.title = 'Other preview'";
        let first = pages
            .create(
                &broker,
                token.clone(),
                html.into(),
                vec![first_source.into(), "console.log('first preview')".into()],
                true,
            )
            .unwrap();
        let second = pages
            .create(
                &broker,
                token.clone(),
                html.into(),
                vec![second_source.into()],
                false,
            )
            .unwrap();
        let reference = "__qf_inline_0.js";
        let read = |id: &str, reference| respond(&pages, &broker, id, reference);
        let document = read(&first, "__document__.html");
        let policy = document.headers()["Content-Security-Policy"]
            .to_str()
            .unwrap();
        for directive in ["script-src", "style-src", "img-src", "font-src"] {
            assert!(policy.contains(&format!(
                "{directive} qf-html: http://qf-html.localhost https:"
            )));
        }
        for restriction in [
            "sandbox allow-scripts",
            "connect-src 'none'",
            "frame-src 'none'",
            "form-action 'none'",
        ] {
            assert!(policy.contains(restriction));
        }
        assert_eq!(document.headers()["Referrer-Policy"], "no-referrer");
        for response in [read(&second, "__document__.html"), read(&first, reference)] {
            assert!(!response.headers()["Content-Security-Policy"]
                .to_str()
                .unwrap()
                .contains("https:"));
        }
        assert!(
            read(&first, "__document__.html").headers()["Content-Security-Policy"]
                .to_str()
                .unwrap()
                .contains("script-src-attr 'unsafe-inline'")
        );
        assert!(
            !read(&second, "__document__.html").headers()["Content-Security-Policy"]
                .to_str()
                .unwrap()
                .contains("script-src-attr")
        );
        for (id, source) in [(&first, first_source), (&second, second_source)] {
            let response = read(id, reference);
            assert_eq!(response.status(), 200);
            assert_eq!(
                response.headers()["Content-Type"],
                "text/javascript; charset=utf-8"
            );
            assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
            assert_eq!(response.headers()["Cache-Control"], "no-store");
            assert!(!response.headers()["Content-Security-Policy"]
                .to_str()
                .unwrap()
                .contains("script-src-attr"));
            assert_eq!(response.body().as_slice(), source.as_bytes());
        }
        assert_eq!(read(&first, "__qf_inline_1.js").status(), 200);
        assert_eq!(read(&second, "__qf_inline_1.js").status(), 404);
        assert_eq!(read(&second, "__qf_inline_00.js").status(), 404);
        pages.close(&first);
        assert_eq!(read(&first, reference).status(), 404);
        assert_eq!(read(&second, reference).status(), 200);
        broker.close_document_resources(&token);
        assert_eq!(read(&second, reference).status(), 404);
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn inline_scripts_require_html_authority_and_fit_the_shared_byte_budget() {
        let dir = std::env::temp_dir().join(format!("qf-html-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let html_path = dir.join("index.html");
        let markdown_path = dir.join("index.md");
        std::fs::write(&html_path, "<div id='root'></div>").unwrap();
        std::fs::write(&markdown_path, "# Document").unwrap();
        let broker = Broker::default();
        let token = resource_scope(&broker, &html_path);
        let markdown_token = resource_scope(&broker, &markdown_path);
        let pages = HtmlPreviews::default();
        let script = "/* 脚本 */";
        for (token, code) in [
            ("forged", "TOKEN_EXPIRED"),
            (&markdown_token, "RESOURCE_TYPE"),
        ] {
            assert_eq!(
                pages
                    .create(&broker, token.into(), "".into(), vec![script.into()], true)
                    .unwrap_err(),
                code
            );
        }
        let html = " ".repeat(MAX_PREVIEW_BYTES - script.len() - 1);
        assert_eq!(
            pages
                .create(
                    &broker,
                    token.clone(),
                    html.clone(),
                    vec![script.into(), ";;".into()],
                    true,
                )
                .unwrap_err(),
            "FILE_TOO_LARGE"
        );
        let id = pages
            .create(
                &broker,
                token.clone(),
                html,
                vec![script.into(), ";".into()],
                true,
            )
            .unwrap();
        assert_eq!(
            respond(&pages, &broker, &id, "__qf_inline_0.js").status(),
            200
        );
        assert_eq!(
            pages
                .create(
                    &broker,
                    token,
                    "".into(),
                    vec![String::new(); MAX_INLINE_SCRIPTS + 1],
                    true,
                )
                .unwrap_err(),
            "RESOURCE_BUDGET"
        );
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn navigation_blocks_frame_exfiltration_and_privileged_app_reentry() {
        let booted = std::sync::atomic::AtomicBool::new(false);
        let allowed = |s| allow_navigation(&url::Url::parse(s).unwrap(), &booted);
        assert!(allowed("tauri://localhost/index.html"));
        assert!(allowed("about:srcdoc"));
        assert!(allowed("qf-html://localhost/id/__document__.html"));
        for url in [
            "ff-html://localhost/id/__document__.html",
            "http://ff-html.localhost/id/__document__.html",
            "https://evil.test/?data=secret",
            "file:///etc/passwd",
            "tauri://localhost/index.html",
            "http://qf-html.localhost.evil.test/",
            "data:text/html,hello",
            "blob:tauri://localhost/id",
        ] {
            assert!(!allowed(url), "{url}");
        }
    }
}
