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

#[derive(Clone)]
struct Page {
    resource_scope_token: String,
    html: Arc<Vec<u8>>,
}
#[derive(Default)]
pub struct HtmlPreviews {
    pages: Mutex<HashMap<String, Page>>,
}
impl HtmlPreviews {
    fn create(&self, broker: &Broker, token: String, html: String) -> Result<String, String> {
        if html.len() > 5 * 1024 * 1024 {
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
            Page {
                resource_scope_token: token,
                html: Arc::new(html.into_bytes()),
            },
        );
        Ok(id)
    }
    fn close(&self, id: &str) {
        if let Ok(mut pages) = self.pages.lock() {
            pages.remove(id);
        }
    }
    fn read(&self, broker: &Broker, path: &str) -> Result<(&'static str, Vec<u8>), String> {
        let (id, reference) = path
            .strip_prefix('/')
            .and_then(|p| p.split_once('/'))
            .ok_or("RESOURCE_FORBIDDEN")?;
        let page = self
            .pages
            .lock()
            .map_err(|_| "INTERNAL")?
            .get(id)
            .cloned()
            .ok_or("TOKEN_EXPIRED")?;
        broker.validate_html_scope(&page.resource_scope_token)?;
        match reference {
            "__document__.html" => Ok(("text/html; charset=utf-8", (*page.html).clone())),
            "__qf_bridge.js" => Ok((
                "text/javascript; charset=utf-8",
                include_bytes!("../../public/runtime/html-product-bridge.js").to_vec(),
            )),
            _ => {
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
                Ok((mime, bytes))
            }
        }
    }
    pub fn respond(&self, broker: &Broker, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let result = if request.method() == "GET" || request.method() == "HEAD" {
            self.read(broker, request.uri().path())
        } else {
            Err("RESOURCE_FORBIDDEN".into())
        };
        let (status, mime, bytes) = match result {
            Ok((mime, bytes)) => (200, mime, bytes),
            Err(_) => (
                404,
                "text/plain",
                b"Local preview resource unavailable".to_vec(),
            ),
        };
        // Response policy is independent of the application's CSP. No network,
        // arbitrary file URLs, nested frames, forms, workers or eval are enabled.
        let policy = "sandbox allow-scripts; default-src 'none'; script-src qf-html: http://qf-html.localhost; style-src qf-html: http://qf-html.localhost 'unsafe-inline'; img-src qf-html: http://qf-html.localhost data:; font-src qf-html: http://qf-html.localhost data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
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
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<HtmlPreviews>()
            .create(&app.state::<Broker>(), resource_scope_token, html)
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
    #[test]
    fn preview_authority_types_root_and_revocation() {
        let dir = std::env::temp_dir().join(format!("qf-html-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<div id='root'></div>").unwrap();
        std::fs::write(
            dir.join("assets/app.js"),
            "document.body.textContent='page'",
        )
        .unwrap();
        std::fs::write(dir.join("assets/bad.js"), b"\xff").unwrap();
        std::fs::write(dir.join("private.txt"), "not a web resource").unwrap();
        let broker = Broker::default();
        let pages = HtmlPreviews::default();
        let doc = broker.register(&dir.join("index.html")).unwrap();
        let lease = broker.begin(&doc, 1).unwrap();
        assert!(pages
            .create(&broker, "forged".into(), "html".into())
            .is_err());
        let id = pages
            .create(&broker, lease.read_token.clone(), "<div>draft</div>".into())
            .unwrap();
        assert_eq!(
            pages
                .read(&broker, &format!("/{id}/__document__.html"))
                .unwrap()
                .1,
            b"<div>draft</div>"
        );
        assert_eq!(
            pages
                .read(&broker, &format!("/{id}/assets/app.js"))
                .unwrap()
                .0,
            "text/javascript"
        );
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
            .create(&broker, lease.read_token.clone(), "html".into())
            .unwrap();
        broker.end(&lease.read_token);
        assert!(pages
            .read(&broker, &format!("/{id}/__document__.html"))
            .is_err());
        pages.close(&id);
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
