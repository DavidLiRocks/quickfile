fn main() {
    let mut commands = vec![
        "begin_document_read",
        "read_document_bytes",
        "end_document_read",
        "pick_documents",
        "claim_drop_batch",
        "reselect_document",
        "release_document",
        "resolve_resource",
        "read_resource_bytes",
        "restore_session",
        "save_session",
        "finish_close",
        "restore_window_size",
        "register_link",
        "issue_link_gesture",
        "resolve_document_link",
        "open_external_link",
    ];
    if std::env::var_os("CARGO_FEATURE_NATIVE_TEST").is_some() {
        commands.push("native_test_register");
        commands.push("native_test_request_close");
        commands.push("native_test_focus");
        commands.push("preflight_samples");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(Box::leak(commands.into_boxed_slice())),
    ))
    .expect("Tauri build metadata");
}
