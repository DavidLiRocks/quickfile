use super::{bundle, install, release};
use crate::settings::update_preferences::UpdateConnectionMode;
use serde_json::json;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Output},
};
use tauri_plugin_updater::UpdaterExt;
use tokio_util::sync::CancellationToken;

pub(super) fn run(command: &mut Command) -> Output {
    let output = command.output().expect("fixture tool");
    assert!(
        output.status.success(),
        "fixture tool exited {}",
        output.status
    );
    output
}

fn temporary() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    (dir, root)
}

pub(super) fn app(root: &Path, version: &str) -> PathBuf {
    let app = root.join(bundle::APP);
    let extension = app.join(bundle::EXTENSION);
    fs::create_dir_all(root).unwrap();
    let source = root.join("fixture.c");
    fs::write(
        &source,
        format!("#include <stdio.h>\nint main(void) {{ puts(\"{version}\"); return 0; }}\n"),
    )
    .unwrap();
    for (root, id, name, package) in [
        (&app, bundle::APP_ID, "quickfile", "APPL"),
        (
            &extension,
            bundle::EXTENSION_ID,
            "QuickFileQuickLook",
            "XPC!",
        ),
    ] {
        let mut values = json!({
            "CFBundleIdentifier": id, "CFBundleExecutable": name, "LSMinimumSystemVersion": "13.0",
            "CFBundlePackageType": package, "CFBundleShortVersionString": version, "CFBundleVersion": version,
        });
        if package == "XPC!" {
            values["NSExtension"] =
                json!({ "NSExtensionPointIdentifier": "com.apple.quicklook.preview" });
        }
        fs::create_dir_all(root.join("Contents/MacOS")).unwrap();
        plist::to_file_xml(root.join("Contents/Info.plist"), &values).unwrap();
        run(Command::new("/usr/bin/clang")
            .arg("-target")
            .arg("arm64-apple-macosx13.0")
            .arg(&source)
            .arg("-o")
            .arg(root.join("Contents/MacOS").join(name)));
    }
    run(Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-"])
        .arg(&extension));
    run(Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-"])
        .arg(&app));
    fs::remove_file(source).unwrap();
    app
}

#[test]
fn signed_loopback_release_rejects_tampering_wrong_key_and_bundle_version() {
    let (_dir, root) = temporary();
    let candidate = app(&root, "0.4.10");
    let archive = root.join(release::ARCHIVE);
    run(Command::new("/usr/bin/tar")
        .args(["--format", "ustar", "--disable-copyfile", "-czf"])
        .arg(&archive)
        .arg("-C")
        .arg(&root)
        .arg(candidate.file_name().unwrap()));
    let signer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/.bin/tauri");
    let key = root.join("fixture.key");
    run(Command::new(&signer)
        .args(["signer", "generate", "--ci", "-p", "", "-w"])
        .arg(&key));
    let wrong_key = root.join("wrong.key");
    run(Command::new(&signer)
        .args(["signer", "generate", "--ci", "-p", "", "-w"])
        .arg(&wrong_key));
    run(Command::new(&signer)
        .args(["signer", "sign", "--app-version", "0.4.10"])
        .env_remove("TAURI_SIGNING_PRIVATE_KEY")
        .env("TAURI_SIGNING_PRIVATE_KEY_PATH", &key)
        .env("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "")
        .arg(&archive));
    let public_key = fs::read_to_string(key.with_extension("key.pub")).unwrap();
    let wrong_public_key = fs::read_to_string(wrong_key.with_extension("key.pub")).unwrap();
    let signature = fs::read_to_string(root.join(format!("{}.sig", release::ARCHIVE))).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin: url::Url = format!("http://{}/", listener.local_addr().unwrap())
        .parse()
        .unwrap();
    let url = format!(
        "{}DavidLiRocks/quickfile/releases/download/v0.4.10/{}",
        origin,
        release::ARCHIVE
    );
    let raw = json!({
        "version": "0.4.10", "notes": "Synthetic isolated candidate", "minimum_system_version": "13.0",
        "platforms": { "darwin-aarch64": { "url": url, "signature": signature.trim() } },
    });
    let server_manifest = serde_json::to_vec(&raw).unwrap();
    let server_archive = fs::read(&archive).unwrap();
    let server = std::thread::spawn(move || {
        for reply in [&server_manifest, &server_archive] {
            let (mut stream, _) = listener.accept().unwrap();
            let request = BufReader::new(stream.try_clone().unwrap());
            for line in request.lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.len()
            )
            .unwrap();
            stream.write_all(reply).unwrap();
        }
    });
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert(
        "updater".into(),
        json!({ "pubkey": "", "requireSignedVersion": true }),
    );
    let application = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater_for = |key: &str| {
        application
            .updater_builder()
            .pubkey(key.trim())
            .target(release::TARGET)
            .endpoints(vec!["https://github.com/".parse().unwrap()])
            .unwrap()
            .build()
            .unwrap()
    };
    let updater = updater_for(&public_key);
    let source = release::Source::loopback(origin).unwrap();
    let cancel = CancellationToken::new();
    let file = root.join("download.tar.gz");
    let update = tauri::async_runtime::block_on(async {
        let (update, minimum) = source
            .check(
                &updater,
                &semver::Version::new(0, 4, 9),
                &semver::Version::new(13, 0, 0),
                UpdateConnectionMode::System,
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(minimum, "13.0");
        source
            .download(&update, &file, UpdateConnectionMode::System, &cancel, |_, _| {})
            .await
            .unwrap();
        cancel.cancel();
        assert_eq!(
            source
                .download(
                    &update,
                    &root.join("cancelled"),
                    UpdateConnectionMode::System,
                    &cancel,
                    |_, _| {},
                )
                .await,
            Err("UPDATE_CANCELLED")
        );
        update
    });
    server.join().unwrap();
    let mut state = fixture_state();
    state.started = false;
    state.mark_manual_check();
    assert!(state.manual_pending);
    state.started = true;
    assert!(std::mem::take(&mut state.manual_pending));
    assert_eq!(state.manual_check_generation, 1);
    let (_prepared_dir, prepared_path) = temporary();
    let artifact = std::sync::Arc::new(super::Artifact {
        _directory: _prepared_dir,
        bundle: prepared_path,
        cdhash: String::new(),
    });
    state.phase = super::Phase::Ready;
    state.candidate = Some(super::Candidate {
        id: "candidate".into(),
        update: update.clone(),
        minimum: "13.0".into(),
    });
    state.download = Some(super::Download {
        id: "first".into(),
        candidate_id: "candidate".into(),
        automatic: true,
        cancel: CancellationToken::new(),
        staging_path: None,
        artifact: Some(artifact),
    });
    let original_intent = state.ready_install().unwrap();
    assert!(state.matches_install(&original_intent, 0));
    state.automatic_generation += 1; // Same durable revision, new runtime epoch.
    assert!(!state.matches_install(&original_intent, 0));
    let current_intent = state.ready_install().unwrap();
    state.download.as_mut().unwrap().id = "second".into();
    assert!(!state.matches_install(&current_intent, 0));
    state.download.as_mut().unwrap().candidate_id = "older candidate".into();
    assert!(state.ready_install().is_none());

    state.download.as_mut().unwrap().candidate_id = "candidate".into();
    assert!(state.should_download());
    assert_eq!(
        state
            .dismiss("candidate", Some("first"), super::Dismiss::Skip)
            .unwrap_err(),
        "UPDATE_CANDIDATE_EXPIRED"
    );
    assert!(state.ready_install().is_some());
    let cancelled = state.download.as_ref().unwrap().cancel.clone();
    state
        .dismiss("candidate", Some("second"), super::Dismiss::Skip)
        .unwrap();
    assert!(cancelled.is_cancelled());
    assert!(state.ready_install().is_none());
    assert!(state.download.is_none());
    assert!(!state.should_download());
    state.reminder = None;
    state.manual_candidate = Some("candidate".into());
    assert!(
        !state.should_download(),
        "future preference does not take over the visible offer"
    );
    state.manual_candidate = None;
    state
        .dismiss("candidate", None, super::Dismiss::Later)
        .unwrap();
    assert!(state.suppressed());
    state.reminder = None;
    state.phase = super::Phase::Verifying;
    let token = CancellationToken::new();
    state.download = Some(super::Download {
        id: "third".into(),
        candidate_id: "candidate".into(),
        automatic: false,
        cancel: token.clone(),
        staging_path: None,
        artifact: None,
    });
    state
        .dismiss("candidate", Some("third"), super::Dismiss::Cancel)
        .unwrap();
    assert!(token.is_cancelled());
    assert!(
        !state.should_download(),
        "cancel cannot restart an automatic task"
    );
    assert!(
        state.automatic,
        "cancel does not change the user's preference"
    );

    let mut bytes = fs::read(file).unwrap();
    update.verify(&bytes).unwrap();
    let signed_for_other_version = json!({
        "version": "0.4.11", "platforms": raw["platforms"]
    });
    assert!(updater
        .restore_update(signed_for_other_version)
        .unwrap()
        .unwrap()
        .verify(&bytes)
        .is_err());
    assert!(updater_for(&wrong_public_key)
        .restore_update(raw)
        .unwrap()
        .unwrap()
        .verify(&bytes)
        .is_err());
    let unpacked = tempfile::tempdir_in(&root).unwrap();
    let app = bundle::unpack(&bytes, unpacked.path(), &CancellationToken::new()).unwrap();
    bundle::validate(&app, "0.4.10", Some("13.0")).unwrap();
    assert_eq!(
        bundle::validate(&app, "0.4.11", Some("13.0")),
        Err("UPDATE_BUNDLE_INVALID")
    );
    bytes[50] ^= 1;
    assert!(update.verify(&bytes).is_err());
}

#[test]
fn swap_recovery_restores_signed_old_binary_or_confirms_new_launch() {
    for action in ["prepared", "swapped", "rollback", "external"] {
        let (_dir, root) = temporary();
        let installed = root.join("Applications");
        let old = app(&installed, "0.4.9");
        let new = app(&root.join("candidate"), "0.4.10");
        let candidate = install::Location::fixture(old.clone(), "0.4.9");
        let old_inode = fs::metadata(&old).unwrap();
        let new_cdhash = bundle::validate(&new, "0.4.10", Some("13.0")).unwrap();
        if matches!(action, "prepared" | "swapped") {
            // Kill the isolated child at the native transaction checkpoint.
            let output = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "updater::tests::transaction_child"])
                .env("QF_UPDATE_TEST_ROOT", &root)
                .env("QF_UPDATE_TEST_ACTION", action)
                .output()
                .unwrap();
            assert_eq!(
                output.status.code(),
                Some(42),
                "transaction checkpoint {action}"
            );
            let current = if action == "prepared" {
                "0.4.9"
            } else {
                "0.4.10"
            };
            assert_eq!(
                install::Location::fixture(old.clone(), current).acknowledge_startup(),
                Ok(action == "swapped")
            );
            assert_eq!(
                run(&mut Command::new(old.join(bundle::EXECUTABLE))).stdout,
                format!("{current}\n").as_bytes()
            );
        } else if action == "rollback" {
            let result = candidate.install(
                &new,
                &new_cdhash,
                "0.4.10",
                "13.0",
                |swap| swap(),
                |_| Err("UPDATE_TEST"),
            );
            assert_eq!(result, Err("UPDATE_TEST"));
            use std::os::unix::fs::MetadataExt;
            assert_eq!(fs::metadata(&old).unwrap().ino(), old_inode.ino());
            assert_eq!(
                run(&mut Command::new(old.join(bundle::EXECUTABLE))).stdout,
                b"0.4.9\n"
            );
            bundle::validate(&old, "0.4.9", Some("13.0")).unwrap();
        } else {
            let result = candidate.install(
                &new,
                &new_cdhash,
                "0.4.10",
                "13.0",
                |swap| swap(),
                |_| {
                    fs::rename(&old, installed.join("moved.app")).unwrap();
                    fs::create_dir(&old).unwrap();
                    Err("UPDATE_TEST")
                },
            );
            assert_eq!(result, Err("UPDATE_RECOVERY_REQUIRED"));
            assert!(installed.join(".QuickFile.update-transaction").is_dir());
            assert!(old.is_dir());
        }
    }
}

#[test]
fn external_install_during_permit_keeps_the_third_party_target() {
    use std::os::unix::fs::MetadataExt;
    let (_dir, root) = temporary();
    let installed = root.join("Applications");
    let old = app(&installed, "0.4.9");
    let new = app(&root.join("candidate"), "0.4.10");
    let other = app(&root.join("external"), "0.9.0");
    let other_inode = fs::metadata(&other).unwrap().ino();
    let hash = bundle::validate(&new, "0.4.10", Some("13.0")).unwrap();
    let preserved = installed.join("previous.app");
    let result = install::Location::fixture(old.clone(), "0.4.9").install(
        &new,
        &hash,
        "0.4.10",
        "13.0",
        |swap| {
            fs::rename(&old, &preserved).unwrap();
            fs::rename(&other, &old).unwrap();
            swap()
        },
        |_| unreachable!("permit must not exchange an unrelated app"),
    );
    assert_eq!(result, Err("UPDATE_DESTINATION_CHANGED"));
    assert_eq!(fs::metadata(&old).unwrap().ino(), other_inode);
    bundle::validate(&old, "0.9.0", Some("13.0")).unwrap();
    bundle::validate(&preserved, "0.4.9", Some("13.0")).unwrap();
    assert!(!installed.join(".QuickFile.update-transaction").exists());
}

#[test]
fn startup_cleans_an_interrupted_rollback_with_a_damaged_candidate() {
    let (_dir, root) = temporary();
    let installed = root.join("Applications");
    let old = app(&installed, "0.4.9");
    let candidate = app(&root.join("candidate"), "0.4.10");
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "updater::tests::transaction_child"])
        .env("QF_UPDATE_TEST_ROOT", &root)
        .env("QF_UPDATE_TEST_ACTION", "rollback-interrupted")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(42));
    let restored = install::Location::fixture(old.clone(), "0.4.9");
    assert_eq!(restored.acknowledge_startup(), Ok(false));
    assert_eq!(
        run(&mut Command::new(old.join(bundle::EXECUTABLE))).stdout,
        b"0.4.9\n"
    );
    assert!(!installed.join(".QuickFile.update-transaction").exists());
    let hash = bundle::validate(&candidate, "0.4.10", Some("13.0")).unwrap();
    assert_eq!(
        restored.install(
            &candidate,
            &hash,
            "0.4.10",
            "13.0",
            |swap| swap(),
            |_| Ok(())
        ),
        Ok(old)
    );
}

#[test]
fn transaction_child() {
    let Some(root) = std::env::var_os("QF_UPDATE_TEST_ROOT").map(PathBuf::from) else {
        return;
    };
    let action = std::env::var("QF_UPDATE_TEST_ACTION").unwrap();
    let target = root.join("Applications").join(bundle::APP);
    let candidate = root.join("candidate").join(bundle::APP);
    let location = install::Location::fixture(target.clone(), "0.4.9");
    let hash = bundle::validate(&candidate, "0.4.10", Some("13.0")).unwrap();
    let result = location.install(
        &candidate,
        &hash,
        "0.4.10",
        "13.0",
        |swap| {
            if action == "prepared" {
                std::process::exit(42);
            }
            swap()?;
            if action == "swapped" {
                std::process::exit(42);
            }
            Ok(())
        },
        |_| {
            if action == "rollback-interrupted" {
                fs::write(target.join(bundle::EXECUTABLE), b"damaged signed candidate").unwrap();
                let staged = root
                    .join("Applications/.QuickFile.update-transaction")
                    .join(bundle::APP);
                install::rename(&target, &staged, libc::RENAME_SWAP).unwrap();
            }
            std::process::exit(42);
        },
    );
    panic!("checkpoint not reached: {result:?}");
}

fn fixture_state() -> super::State {
    super::State {
        revision: 0,
        phase: super::Phase::Downloading,
        preferences: Ok(serde_json::from_value(
            json!({"schemaVersion":1,"revision":0,"autoUpdate":true,"connectionMode":"system"}),
        )
        .unwrap()),
        reminder: None,
        cancelled_version: None,
        manual_candidate: None,
        automatic: true,
        automatic_generation: 0,
        manual_check_generation: 0,
        manual_pending: false,
        checked: None,
        last_check_failed: None,
        starting: false,
        started: true,
        candidate: None,
        download: None,
        received: 0,
        total: None,
        error: None,
        startup_notice: None,
        extension_retrying: false,
    }
}

#[test]
fn opt_out_revokes_automatic_work_and_preserves_manual_ownership() {
    use super::{Download, Phase};
    let mut state = fixture_state();
    let cancel = CancellationToken::new();
    state.download = Some(Download {
        id: "automatic".into(),
        candidate_id: "candidate".into(),
        automatic: true,
        cancel: cancel.clone(),
        staging_path: None,
        artifact: None,
    });
    state.stop_automatic();
    assert!(!state.automatic);
    assert!(cancel.is_cancelled());
    assert!(
        state.download.is_some(),
        "keep the job until its worker has finished"
    );
    state.phase = Phase::Ready;
    state.stop_automatic();
    assert!(state.download.is_none());
    assert_eq!(state.phase, Phase::Available);

    let cancel = CancellationToken::new();
    state.download = Some(Download {
        id: "manual".into(),
        candidate_id: "candidate".into(),
        automatic: false,
        cancel: cancel.clone(),
        staging_path: None,
        artifact: None,
    });
    state.phase = Phase::Ready;
    state.stop_automatic();
    assert!(!cancel.is_cancelled());
    assert_eq!(state.phase, Phase::Ready);
}

#[test]
fn connection_mode_change_clears_check_cooldown_without_touching_automatic() {
    let mut state = fixture_state();
    let now = std::time::Instant::now();
    state.checked = Some(now);
    state.last_check_failed = Some(now);
    let direct: crate::settings::update_preferences::UpdatePreferencesV1 = serde_json::from_value(
        json!({"schemaVersion":1,"revision":1,"autoUpdate":true,"connectionMode":"direct"}),
    )
    .unwrap();
    state.apply_preferences(Ok(direct.clone()), &Ok(direct), true, true, None);
    assert_eq!(state.connection_mode(), UpdateConnectionMode::Direct);
    assert!(state.checked.is_none());
    assert!(state.last_check_failed.is_none());
    assert!(state.automatic);
}
