fn main() {
    // Tauri embeds the dev ICNS and About panel image via generated cache files.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=icons/icon.icns");
        println!("cargo:rerun-if-changed=../src/assets/brand/mark-192.png");
    }
    println!("cargo:rerun-if-env-changed=QUICKFILE_UPDATE_PUBLIC_KEY");
    if std::env::var_os("CARGO_FEATURE_UPDATER_FIXTURE").is_some() {
        for name in ["QUICKFILE_FIXTURE_ROOT", "QUICKFILE_FIXTURE_ORIGIN", "QUICKFILE_FIXTURE_PUBLIC_KEY"] {
            println!("cargo:rerun-if-env-changed={name}");
        }
    }
    let mut commands = vec![
        "sync_editor_menu",
        "sync_file_menu",
        "sync_search_menu",
        "sync_view_menu",
        "pick_editor_image",
        "next_preview_history",
        "claim_preview_history",
        "ack_preview_history",
        "discover_share_targets",
        "share_target_icon",
        "prepare_share",
        "submit_share",
        "get_share_status",
        "share_open_wechat_settings",
        "share_wechat_service_available",
        "start_list_search",
        "append_list_search_targets",
        "cancel_list_search",
        "read_list_search_pdf",
        "push_list_search_pdf_text",
        "finish_list_search_pdf",
        "begin_document_read",
        "read_document_bytes",
        "end_document_read",
        "pick_documents",
        "open_document_path",
        "list_recent_generated",
        "list_recent_generated_directories",
        "add_recent_generated_directory",
        "delete_recent_generated_directory",
        "open_recent_generated",
        "claim_drop_batch",
        "get_open_batch_segment",
        "ack_open_batch_segment",
        "cancel_open_batch",
        "get_open_batch_state",
        "retire_open_batch",
        "performance_observer_state",
        "record_performance_observation",
        "reselect_document",
        "release_document",
        "reveal_document",
        "copy_document_file",
        "resolve_resource",
        "read_resource_bytes",
        "create_html_preview",
        "close_html_preview",
        "print_html_preview",
        "restore_session",
        "save_session",
        "finish_close",
        "publish_update_window",
        "read_update_window",
        "layout_update_window",
        "update_window_action",
        "dismiss_app_update",
        "start_app_updater",
        "read_update_state",
        "check_app_update",
        "download_app_update",
        "open_update_release",
        "request_update_restart",
        "restore_window_size",
        "register_link",
        "issue_link_gesture",
        "resolve_document_link",
        "open_external_link",
        "read_preview_runtime",
    ];
    const PRODUCT_TEXT: &[&str] = &[
        "begin_text_read",
        "read_html_page",
        "retain_text_baseline",
        "release_text_baseline",
        "transfer_text_baseline",
        "open_document_resources",
        "close_document_resources",
        "begin_document_save",
        "write_document_save_chunk",
        "commit_document_save",
        "abort_document_save",
        "get_document_save_result",
        "list_document_history",
        "read_document_history",
        "list_pending_open_events",
        "ack_open_event",
        "set_reader_fullscreen",
        "get_reader_fullscreen_state",
        "set_active_watch",
        "get_active_watch_state",
        "probe_active_document",
        "adopt_document_probe",
        "release_document_probe",
        "get_document_probe_result",
        "get_text_baseline_transfer_result",
        "get_text_baseline_owner",
        "list_file_associations",
        "list_association_handlers",
        "set_file_association",
        "read_html_folder_rules",
        "retry_html_folder_agent",
        "set_html_folder_mode",
        "add_html_folder",
        "remove_html_folder",
        "open_html_background_settings",
        "read_app_settings",
        "write_app_settings",
        "read_share_preferences",
        "write_share_preferences",
        "read_update_preferences",
        "write_update_preferences",
        "get_system_languages",
        "show_main_window",
        "publish_settings_window",
        "read_settings_window",
        "show_settings_window",
        "settings_window_action",
    ];
    const NATIVE_TEST: &[&str] = &[
        "native_test_register",
        "native_test_request_close",
        "native_test_focus",
        "preflight_samples",
    ];
    let native_test = std::env::var_os("CARGO_FEATURE_NATIVE_TEST").is_some();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        windows_preview_hashes();
    }
    commands.extend_from_slice(PRODUCT_TEXT);
    if native_test {
        commands.extend_from_slice(NATIVE_TEST);
    }
    if native_test && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        commands.push("native_test_html_escape");
    }
    // Incremental builds retain Tauri command descriptors. Prune retired and
    // disabled commands before Tauri collects permissions from previous builds.
    let generated = std::path::PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"),
    )
    .join("permissions/autogenerated");
    for command in NATIVE_TEST
        .iter()
        .copied()
        .chain([
            "native_test_html_escape",
            "share_agent_read_result",
            "share_agent_release_result",
            "share_open_codex_chat",
        ])
    {
        if !commands.contains(&command) {
            match std::fs::remove_file(generated.join(format!("{command}.toml"))) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => panic!("remove disabled generated command {command}: {error}"),
            }
        }
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(Box::leak(commands.into_boxed_slice())),
    ))
    .expect("Tauri build metadata");
}

fn windows_preview_hashes() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};

    for (file, variable) in [
        ("diagram-runner.js", "QF_DIAGRAM_RUNNER_CSP"),
        ("html-product-bridge.js", "QF_STATIC_HTML_BRIDGE_CSP"),
    ] {
        let path = format!("../public/runtime/{file}");
        println!("cargo:rerun-if-changed={path}");
        let script = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
        // The HTML parser must present the exact same script text to CSP.
        let ascii = script.to_ascii_lowercase();
        assert!(
            !script.is_empty()
                && !script.starts_with('\u{feff}')
                && !script.contains(['\r', '\0'])
                && !ascii.contains("<script")
                && !ascii.contains("</script"),
            "{path} cannot be embedded as an HTML script without changing its bytes"
        );
        let digest = STANDARD.encode(Sha256::digest(script.as_bytes()));
        println!("cargo:rustc-env={variable}='sha256-{digest}'");
    }
}
