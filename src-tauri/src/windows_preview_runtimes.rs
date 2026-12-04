use tauri::{utils::config::Csp, AppHandle, Context, Wry};

const RUNNER_HASHES: [&str; 2] = [
    env!("QF_DIAGRAM_RUNNER_CSP"),
    env!("QF_STATIC_HTML_BRIDGE_CSP"),
];

fn add_runner_hashes(policy: Csp) -> Csp {
    let mut directives: std::collections::HashMap<_, _> = policy.into();
    let sources = directives
        .get_mut("script-src")
        .expect("QuickFile application script policy");
    for hash in RUNNER_HASHES {
        sources.push(hash);
    }
    directives.into()
}

pub fn with_csp_hashes(mut context: Context<Wry>) -> Context<Wry> {
    let policy = &mut context.config_mut().app.security.csp;
    // about:srcdoc inherits the main window's policy. Its own nonce remains required.
    *policy = policy.take().map(add_runner_hashes);
    context
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewRuntime {
    Diagram,
    StaticHtml,
}

#[tauri::command]
pub async fn read_preview_runtime(
    app: AppHandle,
    runtime: PreviewRuntime,
) -> Result<String, &'static str> {
    let path = match runtime {
        PreviewRuntime::Diagram => "runtime/diagram-runner.js",
        PreviewRuntime::StaticHtml => "runtime/html-product-bridge.js",
    };
    tauri::async_runtime::spawn_blocking(move || {
        let asset = app
            .asset_resolver()
            .get(path.into())
            .ok_or("PREVIEW_RUNTIME_MISSING")?;
        String::from_utf8(asset.bytes).map_err(|_| "PREVIEW_RUNTIME_INVALID")
    })
    .await
    .map_err(|_| "PREVIEW_RUNTIME_UNAVAILABLE")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_runtime_hashes_add_only_exact_scripts_to_the_main_policy() {
        let original = "script-src 'self' 'wasm-unsafe-eval'; connect-src 'none'; frame-src 'self'";
        let directives: std::collections::HashMap<_, _> =
            add_runner_hashes(Csp::Policy(original.into())).into();
        let scripts: Vec<String> = directives["script-src"].clone().into();
        assert_eq!(
            scripts,
            [
                "'self'",
                "'wasm-unsafe-eval'",
                RUNNER_HASHES[0],
                RUNNER_HASHES[1],
            ]
        );
        assert_ne!(RUNNER_HASHES[0], RUNNER_HASHES[1]);
        for hash in RUNNER_HASHES {
            assert!(hash.starts_with("'sha256-") && hash.ends_with("='"));
        }
        assert!(directives["connect-src"].contains("'none'"));
        assert!(directives["frame-src"].contains("'self'"));
    }
}
