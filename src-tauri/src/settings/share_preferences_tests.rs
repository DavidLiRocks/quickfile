use super::*;
use std::{fs, path::PathBuf, sync::Barrier};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("qf-share-prefs-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn store(&self) -> SettingsStore {
        SettingsStore::open_after_migration(self.0.clone()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn request(expected_revision: u64, enabled: bool) -> WriteSharePreferencesRequest {
    WriteSharePreferencesRequest {
        operation_id: Id(uuid::Uuid::new_v4().to_string()),
        expected_revision,
        enabled,
    }
}

#[test]
fn shared_contract_fixtures() {
    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/v05/share-preferences.json"
    ))
    .unwrap();
    for case in cases["snapshots"].as_array().unwrap() {
        assert_eq!(
            serde_json::from_value::<SharePreferencesV1>(case["value"].clone()).is_ok(),
            case["valid"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in cases["writes"].as_array().unwrap() {
        assert_eq!(
            serde_json::from_value::<WriteSharePreferencesRequest>(case["value"].clone()).is_ok(),
            case["valid"].as_bool().unwrap(),
            "{case}"
        );
    }
}

#[test]
fn defaults_on_upgrade_and_persists_across_store_restart_without_changing_legacy_settings() {
    let fixture = Fixture::new();
    let legacy: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/v04/settings.json")).unwrap();
    let settings = serde_json::to_vec(&legacy["appSettings"]).unwrap();
    let settings_path = fixture.0.join("settings-v1.json");
    let updates = br#"{"schemaVersion":1,"revision":3,"autoUpdate":false}"#;
    let updates_path = fixture.0.join("update-preferences-v1.json");
    let store = fixture.store();
    assert_eq!(
        store.read_share_preferences().unwrap(),
        SharePreferencesV1::default()
    );
    fs::write(&settings_path, &settings).unwrap();
    fs::write(&updates_path, updates).unwrap();

    let defaults = store.read_share_preferences().unwrap();
    assert_eq!((defaults.revision, defaults.enabled), (0, false));
    assert_eq!(
        store.write_share_preferences(request(0, false)).unwrap(),
        defaults
    );
    assert!(!fixture.0.join(NAME).exists());
    let enabled = store.write_share_preferences(request(0, true)).unwrap();
    assert_eq!((enabled.revision, enabled.enabled), (1, true));
    drop(store);

    let reopened = fixture.store();
    assert_eq!(reopened.read_share_preferences().unwrap(), enabled);
    assert_eq!(json(&reopened.read().value), legacy["appSettings"]);
    assert_eq!(fs::read(settings_path).unwrap(), settings);
    assert_eq!(fs::read(updates_path).unwrap(), updates);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(fixture.0.join(NAME))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
}

#[test]
fn legacy_files_preserve_opt_in_and_discard_the_retired_switch() {
    for (enabled, field) in [
        (false, ""),
        (true, r#","enabled":true"#),
        (false, r#","enabled":false"#),
    ] {
        let fixture = Fixture::new();
        let store = fixture.store();
        let old = format!(r#"{{"schemaVersion":1,"revision":3,"executeImmediately":true{field}}}"#);
        fs::write(fixture.0.join(NAME), &old).unwrap();
        let loaded = store.read_share_preferences().unwrap();
        assert_eq!((loaded.enabled, loaded.revision), (enabled, 3));
        assert!(json(&loaded).get("executeImmediately").is_none());
        assert_eq!(fs::read_to_string(fixture.0.join(NAME)).unwrap(), old);
        let changed = store.write_share_preferences(request(3, !enabled)).unwrap();
        assert_eq!((changed.revision, changed.enabled), (4, !enabled));
        assert_eq!(fixture.store().read_share_preferences().unwrap(), changed);
        assert!(!fs::read_to_string(fixture.0.join(NAME))
            .unwrap()
            .contains("executeImmediately"));
    }
}

#[test]
fn conflicting_writes_and_replayed_ids_keep_the_original_result() {
    let fixture = Fixture::new();
    let first = fixture.store();
    let second = fixture.store();
    let a = request(0, true);
    let b = request(0, true);
    let start = Barrier::new(2);
    let (one, two) = std::thread::scope(|scope| {
        let writer = scope.spawn(|| {
            start.wait();
            first.write_share_preferences(a.clone())
        });
        start.wait();
        let two = second.write_share_preferences(b);
        (writer.join().unwrap(), two)
    });
    assert_ne!(one.is_ok(), two.is_ok());
    for result in [&one, &two] {
        match result {
            Ok(value) => assert_eq!((value.revision, value.enabled), (1, true)),
            Err(cause) => assert_eq!(cause.code, "SETTINGS_REVISION", "{cause:?}"),
        }
    }
    let committed = one.as_ref().or(two.as_ref()).unwrap();
    assert_eq!(
        &fixture.store().read_share_preferences().unwrap(),
        committed
    );
    let enabled = second.write_share_preferences(request(1, false)).unwrap();
    assert_eq!((enabled.revision, enabled.enabled), (2, false));
    let replay = first.write_share_preferences(a.clone());
    assert_eq!(replay.as_ref().ok(), one.as_ref().ok());
    assert_eq!(replay.err().map(|e| e.code), one.err().map(|e| e.code));
    assert_eq!(
        first
            .write_share_preferences(WriteSharePreferencesRequest {
                enabled: false,
                ..a
            })
            .unwrap_err()
            .code,
        "OPERATION_REUSED"
    );
}

#[test]
fn dispatch_reservation_and_preference_write_share_the_serialization_boundary() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let other = fixture.store();
    let (start_write, writing) = std::sync::mpsc::channel();
    let (checked_lock, lock_checked) = std::sync::mpsc::channel();
    let lock_path = fixture.0.join(".settings-v1.lock");
    std::thread::scope(|scope| {
        let worker = scope.spawn(move || {
            writing.recv().unwrap();
            let lock = crate::native_fs::private_lock_options()
                .open(lock_path)
                .unwrap();
            let blocked = matches!(lock.try_lock(), Err(std::fs::TryLockError::WouldBlock));
            drop(lock);
            checked_lock.send(blocked).unwrap();
            other.write_share_preferences(request(0, true)).unwrap()
        });
        store
            .with_share_preferences(|current| {
                assert_eq!((current.revision, current.enabled), (0, false));
                start_write.send(()).unwrap();
                assert!(lock_checked.recv().unwrap());
                assert!(!fixture.0.join(NAME).exists());
                Ok(())
            })
            .unwrap();
        assert_eq!(worker.join().unwrap().revision, 1);
    });
    store
        .with_share_preferences(|current| {
            assert_eq!((current.revision, current.enabled), (1, true));
            Ok(())
        })
        .unwrap();
}

#[test]
fn write_failure_and_uncertain_commit_reconcile_before_authorizing_a_handoff() {
    let fixture = Fixture::new();
    let store = fixture.store();
    *store.fault.lock().unwrap() = Some("rename");
    assert_eq!(
        store
            .write_share_preferences(request(0, true))
            .unwrap_err()
            .code,
        "SETTINGS_WRITE_FAILED"
    );
    assert!(!fixture.0.join(NAME).exists());
    assert!(!fs::read_dir(&fixture.0)
        .unwrap()
        .flatten()
        .any(|entry| entry.path().extension().is_some_and(|ext| ext == "tmp")));

    let operation = request(0, true);
    *store.fault.lock().unwrap() = Some("directory-sync");
    assert_eq!(
        store
            .write_share_preferences(operation.clone())
            .unwrap_err()
            .code,
        "SETTINGS_UNCERTAIN"
    );
    assert_eq!(
        store
            .write_share_preferences(request(1, false))
            .unwrap_err()
            .code,
        "SETTINGS_UNCERTAIN"
    );
    let read = store
        .with_share_preferences(|current| {
            assert_eq!((current.revision, current.enabled), (1, true));
            Ok(current)
        })
        .unwrap();
    assert_eq!(store.write_share_preferences(operation).unwrap(), read);
}

#[test]
fn unreadable_corrupt_and_future_files_never_reach_the_dispatch_callback() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let path = fixture.0.join(NAME);
    fs::create_dir(&path).unwrap();
    assert_eq!(
        store.read_share_preferences().unwrap_err().code,
        "SETTINGS_READ_FAILED"
    );
    fs::remove_dir(&path).unwrap();

    for (bytes, code) in [
        (b"{".as_slice(), "SHARE_PREFERENCES_CORRUPT"),
        (
            br#"{"schemaVersion":2,"schemaVersion":1,"revision":0,"executeImmediately":true}"#
                .as_slice(),
            "SETTINGS_VERSION",
        ),
    ] {
        fs::write(&path, bytes).unwrap();
        let result = store.with_share_preferences::<()>(|_| panic!("unverified preference"));
        assert_eq!(result.unwrap_err().code, code);
        assert_eq!(
            store
                .write_share_preferences(request(0, true))
                .unwrap_err()
                .code,
            code
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}
