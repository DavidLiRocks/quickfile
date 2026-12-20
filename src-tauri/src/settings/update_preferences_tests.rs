use super::*;
use crate::{broker::Broker, session::SessionStore};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("qf-update-prefs-{}", uuid::Uuid::new_v4()));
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
fn request_with_mode(
    expected_revision: u64,
    auto_update: bool,
    connection_mode: UpdateConnectionMode,
) -> WriteUpdatePreferencesRequest {
    WriteUpdatePreferencesRequest {
        operation_id: Id(uuid::Uuid::new_v4().to_string()),
        expected_revision,
        auto_update,
        connection_mode,
    }
}

fn request(expected_revision: u64, auto_update: bool) -> WriteUpdatePreferencesRequest {
    request_with_mode(expected_revision, auto_update, UpdateConnectionMode::System)
}

#[test]
fn shared_contract_fixtures() {
    let cases: serde_json::Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/v04/update-preferences.json"
    ))
    .unwrap();
    for case in cases["snapshots"].as_array().unwrap() {
        assert_eq!(
            serde_json::from_value::<UpdatePreferencesV1>(case["value"].clone()).is_ok(),
            case["valid"].as_bool().unwrap(),
            "{case}"
        );
    }
    for case in cases["writes"].as_array().unwrap() {
        assert_eq!(
            serde_json::from_value::<WriteUpdatePreferencesRequest>(case["value"].clone()).is_ok(),
            case["valid"].as_bool().unwrap(),
            "{case}"
        );
    }
}

#[test]
fn preferences_are_independent_of_031_settings_and_session() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let legacy: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/v04/settings.json")).unwrap();
    let settings_path = fixture.0.join("settings-v1.json");
    let settings = serde_json::to_vec(&legacy["appSettings"]).unwrap();
    fs::write(&settings_path, &settings).unwrap();
    let path = fixture.0.join("Pinned.pdf");
    let broker = Broker::with_salt(vec![1; 32]);
    let id = broker.identity(&path);
    let mut disk = legacy["session"].clone();
    disk["activeDocumentId"] = json(&id);
    disk["order"]["pinnedIds"][0] = json(&id);
    let doc = disk["documents"][0].as_object_mut().unwrap();
    doc.remove("fileRef");
    doc.insert("id".into(), json(&id));
    doc.insert("path".into(), json(&path));
    let session_path = fixture.0.join("session-v2.json");
    let session = serde_json::to_vec(&disk).unwrap();
    fs::write(&session_path, &session).unwrap();

    let initial = store.read_update_preferences().unwrap();
    assert!(initial.auto_update);
    assert_eq!(
        store.write_update_preferences(request(0, true)).unwrap(),
        initial
    );
    assert!(!fixture.0.join(NAME).exists());
    assert_eq!(
        store
            .write_update_preferences(request(0, false))
            .unwrap()
            .revision,
        1
    );
    assert!(
        !fixture
            .store()
            .read_update_preferences()
            .unwrap()
            .auto_update
    );
    assert_eq!(
        fs::metadata(fixture.0.join(NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(json(&store.read().value), legacy["appSettings"]);

    let restored = SessionStore::new(fixture.0.clone())
        .restore(&broker)
        .unwrap();
    assert_eq!(restored.snapshot.revision, 11);
    let snapshot = json(&restored.snapshot);
    assert_eq!(snapshot["activeDocumentId"], json(&id));
    assert_eq!(
        snapshot["documents"][0]["viewState"],
        disk["documents"][0]["viewState"]
    );
    assert_eq!(snapshot["order"], disk["order"]);
    assert_eq!(snapshot["layout"], disk["layout"]);
    assert_eq!(fs::read(settings_path).unwrap(), settings);
    assert_eq!(fs::read(session_path).unwrap(), session);
}

#[test]
fn store_rejects_corrupt_future_oversize_and_symlink_sources() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let path = fixture.0.join(NAME);
    let fixtures = [
        (b"{".to_vec(), "UPDATE_PREFERENCES_CORRUPT"),
        (
            br#"{"schemaVersion":2,"schemaVersion":1,"revision":0,"autoUpdate":true}"#.to_vec(),
            "SETTINGS_VERSION",
        ),
        (
            br#"{"schemaVersion":1e400,"revision":0,"autoUpdate":true}"#.to_vec(),
            "SETTINGS_VERSION",
        ),
        (vec![b'x'; (LIMIT + 1) as usize], "SETTINGS_TOO_LARGE"),
    ];
    for (bytes, code) in fixtures {
        fs::write(&path, &bytes).unwrap();
        assert_eq!(store.read_update_preferences().unwrap_err().code, code);
        assert_eq!(
            store
                .write_update_preferences(request(0, true))
                .unwrap_err()
                .code,
            code
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    fs::remove_file(&path).unwrap();
    let target = fixture.0.join("copy.json");
    let bytes = br#"{"schemaVersion":1,"revision":0,"autoUpdate":true}"#;
    fs::write(&target, bytes).unwrap();
    std::os::unix::fs::symlink(&target, &path).unwrap();
    assert_eq!(
        store.read_update_preferences().unwrap_err().code,
        "SETTINGS_READ_FAILED"
    );
    assert!(store.write_update_preferences(request(0, true)).is_err());
    assert_eq!(fs::read(target).unwrap(), bytes);
}

#[test]
fn concurrent_writers_and_operation_replay() {
    let fixture = Fixture::new();
    let first = fixture.store();
    let second = fixture.store();
    let a = request(0, false);
    let replay: WriteUpdatePreferencesRequest = serde_json::from_value(json(&a)).unwrap();
    let b = request(0, false);
    let (a, b) = std::thread::scope(|scope| {
        let writer1 = scope.spawn(|| first.write_update_preferences(a));
        let writer2 = scope.spawn(|| second.write_update_preferences(b));
        (writer1.join().unwrap(), writer2.join().unwrap())
    });
    for result in [&a, &b] {
        match result {
            Ok(value) => assert_eq!(value.revision, 1),
            Err(cause) => assert_eq!(cause.code, "SETTINGS_REVISION"),
        }
    }
    assert_ne!(a.is_ok(), b.is_ok());
    second.write_update_preferences(request(1, true)).unwrap();
    let replacement = WriteUpdatePreferencesRequest {
        auto_update: true,
        ..serde_json::from_value(json(&replay)).unwrap()
    };
    let raced = first.write_update_preferences(replay);
    assert_eq!(raced.as_ref().ok(), a.as_ref().ok());
    assert_eq!(raced.err().map(|e| e.code), a.err().map(|e| e.code));
    assert_eq!(
        first
            .write_update_preferences(replacement)
            .unwrap_err()
            .code,
        "OPERATION_REUSED"
    );
    assert_eq!(first.read_update_preferences().unwrap().revision, 2);
}

#[test]
fn precommit_failure_and_postrename_uncertainty_can_recover() {
    let fixture = Fixture::new();
    let store = fixture.store();
    *store.fault.lock().unwrap() = Some("rename");
    assert_eq!(
        store
            .write_update_preferences(request(0, false))
            .unwrap_err()
            .code,
        "SETTINGS_WRITE_FAILED"
    );
    assert!(!fixture.0.join(NAME).exists());
    assert!(!fs::read_dir(&fixture.0)
        .unwrap()
        .flatten()
        .any(|entry| entry.path().extension().is_some_and(|ext| ext == "tmp")));

    let operation = request(0, false);
    let replay = serde_json::from_value(json(&operation)).unwrap();
    *store.fault.lock().unwrap() = Some("directory-sync");
    assert_eq!(
        store.write_update_preferences(operation).unwrap_err().code,
        "SETTINGS_UNCERTAIN"
    );
    assert_eq!(
        store
            .write_update_preferences(request(1, true))
            .unwrap_err()
            .code,
        "SETTINGS_UNCERTAIN"
    );
    let read = store.read_update_preferences().unwrap();
    assert!(!read.auto_update);
    assert_eq!(store.write_update_preferences(replay).unwrap(), read);
    assert_eq!(
        store
            .write_update_preferences(request(1, true))
            .unwrap()
            .revision,
        2
    );
}

#[test]
fn reminders_survive_relaunch_without_changing_update_preferences() {
    let fixture = Fixture::new();
    let store = fixture.store();
    assert!(store.update_reminder().is_none());
    store
        .save_update_reminder(&UpdateReminder::Later {
            version: "0.4.2".into(),
            until: 86_500,
        })
        .unwrap();
    let reminder = fixture.store().update_reminder().unwrap();
    assert!(reminder.suppresses("0.4.2", 86_499));
    assert!(!reminder.suppresses("0.4.2", 86_500));
    assert!(!reminder.suppresses("0.4.3", 101));
    store
        .save_update_reminder(&UpdateReminder::Skip {
            version: "0.4.2".into(),
        })
        .unwrap();
    let reminder = fixture.store().update_reminder().unwrap();
    assert!(reminder.suppresses("0.4.2", u64::MAX));
    assert!(!reminder.suppresses("0.4.3", 0));
    assert_eq!(
        store.read_update_preferences().unwrap(),
        UpdatePreferencesV1::default()
    );
}

#[test]
fn legacy_preferences_default_to_system_connection_and_persist_direct() {
    let fixture = Fixture::new();
    let store = fixture.store();
    let legacy = br#"{"schemaVersion":1,"revision":3,"autoUpdate":false}"#;
    fs::write(fixture.0.join(NAME), legacy).unwrap();
    let loaded = store.read_update_preferences().unwrap();
    assert!(!loaded.auto_update);
    assert_eq!(loaded.connection_mode, UpdateConnectionMode::System);
    assert_eq!(loaded.revision, 3);
    assert_eq!(
        store
            .write_update_preferences(request_with_mode(3, false, UpdateConnectionMode::System))
            .unwrap(),
        loaded
    );
    assert_eq!(fs::read(fixture.0.join(NAME)).unwrap(), legacy);

    let direct = store
        .write_update_preferences(request_with_mode(3, false, UpdateConnectionMode::Direct))
        .unwrap();
    assert_eq!(
        (direct.revision, direct.auto_update, direct.connection_mode),
        (4, false, UpdateConnectionMode::Direct)
    );
    assert_eq!(
        fixture.store().read_update_preferences().unwrap(),
        direct
    );
}
