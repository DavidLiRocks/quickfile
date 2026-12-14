//! Application-owned settings only. Construct after migration Ready, never from an IPC path.
//! Calls are synchronous and serialized; invoke them on a blocking worker in the Tauri adapter.
#[path = "settings/messages.rs"]
pub mod messages;
#[path = "settings/preference_file.rs"]
mod preference_file;
#[path = "settings/share_preferences.rs"]
pub mod share_preferences;
#[cfg(target_os = "macos")]
#[path = "settings/update_preferences.rs"]
pub mod update_preferences;
use crate::contracts03::{AppSettingsV1, Contract, ContractError, Counter, SettingsReadResult,
    SettingsValue, WriteSettingsRequest};
use crate::native_fs;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs::{self, File}, io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex, time::{Duration, Instant}};

const NAME: &str = "settings-v1.json";
#[cfg(target_os = "macos")]
const WINDOW_FRAME: &str = "window-frame-v1.json";
const LIMIT: u64 = 64 * 1024;
const RECEIPT_TTL: Duration = Duration::from_secs(300);
const RECEIPT_CAPACITY: usize = 512;
type Result<T> = std::result::Result<T, ContractError>;

fn error(code: &str, operation: &str) -> ContractError {
    serde_json::from_value(serde_json::json!({"code":code,"scope":"session",
        "messageKey":format!("error.{}",code.to_ascii_lowercase()),
        "operationId":operation,"retryable":!matches!(code,"SETTINGS_VERSION"|"IPC_PAYLOAD_INVALID"|"OPERATION_REUSED")})).unwrap()
}
fn defaults() -> AppSettingsV1 {
    serde_json::from_value(serde_json::json!({"schemaVersion":1,"revision":0,"theme":"auto",
        "locale":"auto","split":{"mode":"minimum"}})).unwrap()
}
fn json<T: serde::Serialize>(value: &T) -> Value { serde_json::to_value(value).unwrap() }
fn value(settings: &AppSettingsV1) -> Value {
    let mut v = json(settings); v.as_object_mut().unwrap().remove("revision"); v
}

struct Receipt<T> { request: Value, at: Instant, outcome: Outcome<T> }
enum Outcome<T> { Complete(Result<T>), Uncertain(T) }
#[derive(Default)]
struct State { receipts: HashMap<String, Receipt<AppSettingsV1>> }
pub struct SettingsStore {
    root: PathBuf,
    state: Mutex<State>,
    #[cfg(target_os = "macos")]
    update_preferences: preference_file::PreferenceFile<update_preferences::UpdatePreferencesV1>,
    share_preferences: preference_file::PreferenceFile<share_preferences::SharePreferencesV1>,
    #[cfg(test)]
    fault: Mutex<Option<&'static str>>,
}

struct DiskLock(File);

impl Drop for DiskLock {
    fn drop(&mut self) {
        // Windows can defer releasing a byte-range lock after the handle closes.
        if let Err(cause) = self.0.unlock() {
            report_io_failure("lock-release", &cause);
        }
    }
}

fn report_io_failure(stage: &str, cause: &std::io::Error) {
    eprintln!(
        "QuickFile settings {stage} failed ({:?}, OS code {:?})",
        cause.kind(),
        cause.raw_os_error(),
    );
}

fn lock_settings(file: &File) -> std::io::Result<()> {
    #[cfg(unix)]
    return file.lock();
    #[cfg(windows)]
    {
        use std::fs::TryLockError;
        // An external handle must not stall the native startup thread.
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(()),
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(TryLockError::WouldBlock) => return Err(std::io::ErrorKind::WouldBlock.into()),
                Err(TryLockError::Error(error)) => return Err(error),
            }
        }
    }
}

impl SettingsStore {
    /// `root` is the private new-bundle app-data directory returned by the startup owner.
    /// The caller must hold migration Ready; this service never initializes migration/session data.
    pub fn open_after_migration(root: PathBuf) -> Result<Self> {
        let meta = fs::symlink_metadata(&root).map_err(|_| error("SETTINGS_READ_FAILED", "settings-open"))?;
        if !meta.is_dir() || native_fs::is_reparse_point(&meta) { return Err(error("SETTINGS_READ_FAILED", "settings-open")); }
        Ok(Self {
            root,
            state: Mutex::new(State::default()),
            #[cfg(target_os = "macos")]
            update_preferences: update_preferences::file(),
            share_preferences: share_preferences::file(),
            #[cfg(test)]
            fault: Mutex::new(None),
        })
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn read_window_frame(&self) -> Option<crate::window_placement::Frame> {
        let bytes = read_private(&self.root.join(WINDOW_FRAME)).ok()?;
        if bytes.len() as u64 > LIMIT { return None; }
        serde_json::from_slice::<crate::window_placement::Frame>(&bytes).ok().filter(|frame| frame.valid())
    }
    #[cfg(target_os = "macos")]
    pub(crate) fn save_window_frame(&self, frame: crate::window_placement::Frame) {
        if frame.valid() && self.read_window_frame() != Some(frame) && self.publish(WINDOW_FRAME, &frame).is_err() {
            eprintln!("QuickFile could not save the main window frame");
        }
    }
    fn lock_disk(&self) -> Result<DiskLock> {
        let lock_error = |stage, cause| {
            report_io_failure(stage, &cause);
            error("SETTINGS_WRITE_FAILED", "settings-lock")
        };
        let file = native_fs::private_lock_options()
            .open(self.root.join(".settings-v1.lock"))
            .map_err(|cause| lock_error("lock-open", cause))?;
        let metadata = file.metadata().map_err(|cause| lock_error("lock-metadata", cause))?;
        if !native_fs::regular_file(&metadata) {
            return Err(error("SETTINGS_WRITE_FAILED", "settings-lock"));
        }
        lock_settings(&file).map_err(|cause| lock_error("lock-acquire", cause))?;
        Ok(DiskLock(file))
    }
    pub fn read(&self) -> SettingsReadResult {
        let Ok(mut state) = self.state.lock() else { return unavailable("SETTINGS_READ_FAILED"); };
        let Ok(_disk) = self.lock_disk() else { return unavailable("SETTINGS_READ_FAILED"); };
        if state.receipts.values().any(|r| matches!(r.outcome, Outcome::Uncertain(_))) {
            // A reconstructed frontend has no old operationId. Reconcile the
            // committed rename before allowing read to become its saved baseline.
            if self.sync_dir().is_err() { return unavailable("SETTINGS_UNCERTAIN"); }
            for receipt in state.receipts.values_mut() {
                if let Outcome::Uncertain(committed) = &receipt.outcome { receipt.outcome = Outcome::Complete(Ok(committed.clone())); }
            }
        }
        self.load()
    }
    fn load(&self) -> SettingsReadResult {
        let path = self.root.join(NAME);
        let mut f = match native_fs::open_private_file(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return SettingsReadResult { value: defaults(), writable: true, diagnostics: vec![] },
            Err(_) => return unavailable("SETTINGS_READ_FAILED"),
        };
        let mut bytes = Vec::new();
        if (&mut f).take(LIMIT + 1).read_to_end(&mut bytes).is_err() { return unavailable("SETTINGS_READ_FAILED"); }
        if bytes.len() as u64 > LIMIT { return unavailable("SETTINGS_TOO_LARGE"); }
        // JSON numeric spelling is irrelevant (2, 2.0 and 2e0 are the same version).
        // Scan only top-level version values before serde's finite-number limit so
        // an overflowing future version cannot be mistaken for repairable damage.
        if future_version_header(&bytes) { return unavailable("SETTINGS_VERSION"); }
        if let Ok(v) = serde_json::from_slice::<AppSettingsV1>(&bytes) {
            if Contract::Settings(v.clone()).validate() { return SettingsReadResult { value: v, writable: true, diagnostics: vec![] }; }
        }
        let mut parsed = serde_json::from_slice::<Value>(&bytes).ok();
        #[derive(serde::Deserialize)]
        struct Header { #[serde(rename = "schemaVersion")] _schema_version: Option<Value> }
        // Ambiguous duplicate version headers must not hide a newer schema behind the last key.
        if parsed.is_some() && serde_json::from_slice::<Header>(&bytes).is_err() {
            return unavailable("SETTINGS_AMBIGUOUS_VERSION");
        }
        // Unknown versions are never repaired or normalized. Preserve bytes and refuse writes.
        if parsed.as_ref().and_then(|v| v.get("schemaVersion")).and_then(Value::as_f64).is_some_and(|v| v > 1.) {
            return unavailable("SETTINGS_VERSION");
        }
        if let Some(Value::Object(row)) = &mut parsed {
            for key in ["schemaVersion", "revision"] {
                if let Some(number) = row.get(key).and_then(Value::as_f64) {
                    if number.is_finite() && number >= 0. && number.fract() == 0. && number <= crate::contracts03::MAX_SAFE_INTEGER as f64 {
                        row.insert(key.into(), serde_json::json!(number as u64));
                    }
                }
            }
        }
        if let Some(v) = parsed.as_ref().and_then(|v| serde_json::from_value::<AppSettingsV1>(v.clone()).ok()) {
            if Contract::Settings(v.clone()).validate() { return SettingsReadResult { value: v, writable: true, diagnostics: vec![] }; }
        }
        let mut recovered = json(&defaults());
        if let Some(Value::Object(row)) = parsed {
            for key in ["revision", "theme", "locale", "split"] {
                if let Some(field) = row.get(key) {
                    let mut trial = recovered.clone(); trial[key] = field.clone();
                    if serde_json::from_value::<AppSettingsV1>(trial.clone()).ok().is_some_and(|v| Contract::Settings(v).validate()) {
                        recovered = trial;
                    }
                }
            }
        }
        // Backup is exact, content-addressed, private, exclusive and synced before any repair write.
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let backup = self.root.join(format!("settings-v1.corrupt-{digest}.json"));
        let preserved = match private_new(&backup) {
            Ok(mut copy) => match copy.write_all(&bytes).and_then(|_| copy.sync_all()) {
                Ok(()) => self.sync_dir().is_ok(),
                Err(_) => { let _ = fs::remove_file(&backup); false }
            },
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => read_private(&backup).is_ok_and(|b| b == bytes) && self.sync_dir().is_ok(),
            Err(_) => false,
        };
        SettingsReadResult { value: serde_json::from_value(recovered).unwrap(), writable: preserved,
            diagnostics: vec![error(if preserved { "SETTINGS_CORRUPT" } else { "SETTINGS_BACKUP_FAILED" }, "settings-read")] }
    }
    /// Exact retries return the original terminal result before checking current revision.
    /// Lost transport ACKs recover by retrying the same M0 request; no extra IPC is introduced.
    pub fn write(&self, request: WriteSettingsRequest) -> Result<AppSettingsV1> {
        // Re-decode even Rust callers so manually constructed Id/Counter cannot bypass the boundary.
        let request: WriteSettingsRequest = serde_json::from_value(json(&request)).map_err(|_| error("IPC_PAYLOAD_INVALID", "settings-write"))?;
        let operation = request.operation_id.0.clone();
        if !Contract::WriteSettings(request.clone()).validate() { return Err(error("IPC_PAYLOAD_INVALID", &operation)); }
        let mut state = self.state.lock().map_err(|_| error("SETTINGS_WRITE_FAILED", &operation))?;
        let _disk = self.lock_disk()?;
        let identity = json(&request);
        if let Some(receipt) = state.receipts.get_mut(&operation) {
            if receipt.request != identity { return Err(error("OPERATION_REUSED", &operation)); }
            match &receipt.outcome {
                Outcome::Complete(result) => return result.clone(),
                Outcome::Uncertain(committed) => {
                    // Rename already occurred. Syncing the directory confirms that publication;
                    // a later legitimate writer must not erase this operation's historical ACK.
                    if self.sync_dir().is_err() {
                        return Err(error("SETTINGS_UNCERTAIN", &operation));
                    }
                    let result = Ok(committed.clone()); receipt.outcome = Outcome::Complete(result.clone()); return result;
                }
            }
        }
        // Uncertain commits cannot be evicted or bypassed with a new operationId.
        if state.receipts.values().any(|r| matches!(r.outcome, Outcome::Uncertain(_))) { return Err(error("SETTINGS_UNCERTAIN", &operation)); }
        state.receipts.retain(|_, r| r.at.elapsed() < RECEIPT_TTL);
        if state.receipts.len() >= RECEIPT_CAPACITY { return Err(error("SETTINGS_BUSY", &operation)); }
        let current = self.load();
        let result = if !current.writable {
            Err(error(current.diagnostics.first().map(|e| e.code.as_str()).unwrap_or("SETTINGS_WRITE_FAILED"), &operation))
        } else if current.value.revision != request.expected_revision {
            Err(error("SETTINGS_REVISION", &operation))
        } else if value(&current.value) == json(&request.value) {
            Ok(current.value) // Same value: no disk write, no revision increment.
        } else if current.value.revision.0 == crate::contracts03::MAX_SAFE_INTEGER {
            Err(error("SETTINGS_REVISION_EXHAUSTED", &operation))
        } else {
            let SettingsValue { schema_version, theme, locale, split } = request.value;
            let next = AppSettingsV1 { schema_version, revision: Counter(current.value.revision.0 + 1), theme, locale, split };
            match self.publish(NAME, &next) {
                Ok(()) => Ok(next),
                Err(true) => {
                    state.receipts.insert(operation.clone(), Receipt { request: identity, at: Instant::now(), outcome: Outcome::Uncertain(next) });
                    return Err(error("SETTINGS_UNCERTAIN", &operation));
                }
                Err(false) => Err(error("SETTINGS_WRITE_FAILED", &operation)),
            }
        };
        state.receipts.insert(operation, Receipt { request: identity, at: Instant::now(), outcome: Outcome::Complete(result.clone()) });
        result
    }
    fn sync_dir(&self) -> std::io::Result<()> { native_fs::sync_directory(&self.root) }
    fn step(&self, _name: &'static str) -> std::io::Result<()> {
        #[cfg(test)] { let mut fault = self.fault.lock().unwrap(); if *fault == Some(_name) { *fault = None; return Err(std::io::Error::other("injected settings failure")); } }
        Ok(())
    }
    fn publish(&self, name: &str, next: &impl serde::Serialize) -> std::result::Result<(), bool> {
        let temp = self.root.join(format!(".settings-{}.tmp", uuid::Uuid::new_v4()));
        let mut renamed = false;
        let mut stage = "create";
        let result = (|| -> std::io::Result<()> {
            self.step(stage)?;
            let mut f = private_new(&temp)?;
            stage = "write";
            self.step(stage)?;
            f.write_all(&serde_json::to_vec(next)?)?;
            stage = "flush";
            self.step(stage)?;
            f.sync_all()?;
            drop(f);
            stage = "rename";
            self.step(stage)?;
            native_fs::replace_private_file(&temp, &self.root.join(name))?;
            renamed = true;
            stage = "directory-sync";
            self.step(stage)?;
            self.sync_dir()
        })();
        result.map_err(|cause| {
            report_io_failure(stage, &cause);
            if !renamed { let _ = fs::remove_file(&temp); }
            renamed
        })
    }
}
fn private_new(path: &Path) -> std::io::Result<File> {
    native_fs::private_options().write(true).create_new(true).open(path)
}
fn read_private(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut f = native_fs::open_private_file(path)?;
    let mut bytes = Vec::new(); (&mut f).take(LIMIT + 1).read_to_end(&mut bytes)?; Ok(bytes)
}
fn unavailable(code: &str) -> SettingsReadResult {
    SettingsReadResult { value: defaults(), writable: false, diagnostics: vec![error(code, "settings-read")] }
}

/// Recognize a top-level JSON object key, including escapes; never inspect quoted data.
/// This is a conservative version guard, not a replacement for the strict M0 decoder.
fn future_version_header(bytes: &[u8]) -> bool {
    let mut depth = 0_i32; let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'{' | b'[' => { depth += 1; i += 1; }
            b'}' | b']' => { depth -= 1; i += 1; }
            b'"' => {
                let start = i; i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' { i = (i + 2).min(bytes.len()); }
                    else if bytes[i] == b'"' { i += 1; break; } else { i += 1; }
                }
                if depth != 1 || serde_json::from_slice::<String>(&bytes[start..i]).ok().as_deref() != Some("schemaVersion") { continue; }
                let mut at = i; while bytes.get(at).is_some_and(u8::is_ascii_whitespace) { at += 1; }
                if bytes.get(at) != Some(&b':') { continue; } at += 1;
                while bytes.get(at).is_some_and(u8::is_ascii_whitespace) { at += 1; }
                let begin = at;
                while bytes.get(at).is_some_and(|c|c.is_ascii_digit() || b"-+.eE".contains(c)) { at += 1; }
                if begin < at {
                    if let Ok(raw) = std::str::from_utf8(&bytes[begin..at]) {
                        if raw.parse::<f64>().is_ok_and(|v| v > 1.) { return true; }
                    }
                }
            }
            _ => i += 1,
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self { let p = std::env::temp_dir().join(format!("qf-settings-test-{}", uuid::Uuid::new_v4())); fs::create_dir(&p).unwrap(); Self(p) }
        fn store(&self) -> SettingsStore { SettingsStore::open_after_migration(self.0.clone()).unwrap() }
        fn put(&self, bytes: &[u8]) { fs::write(self.0.join(NAME), bytes).unwrap(); }
        fn bytes(&self) -> Vec<u8> { fs::read(self.0.join(NAME)).unwrap() }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn request(revision: u64, theme: &str) -> WriteSettingsRequest {
        serde_json::from_value(serde_json::json!({"operationId": uuid::Uuid::new_v4().to_string(), "expectedRevision":revision,
            "value":{"schemaVersion":1,"theme":theme,"locale":"auto","split":{"mode":"minimum"}}})).unwrap()
    }
    #[test] fn default_noop_and_restart() {
        let f = Fixture::new(); let s = f.store(); assert!(s.read().writable);
        assert_eq!(s.write(request(0,"auto")).unwrap().revision.0,0); assert!(!f.0.join(NAME).exists());
        assert_eq!(s.write(request(0,"dark")).unwrap().revision.0,1);
        assert_eq!(json(&f.store().read().value)["theme"],"dark");
        let before = f.bytes(); assert_eq!(s.write(request(1,"dark")).unwrap().revision.0,1); assert_eq!(before,f.bytes());
    }
    #[test]
    #[cfg(windows)]
    fn sharing_conflict_preserves_committed_settings_and_allows_a_later_write() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

        let fixture = Fixture::new();
        let store = fixture.store();
        store.write(request(0, "dark")).unwrap();
        let original = fixture.bytes();
        let shared = File::options().read(true).share_mode(FILE_SHARE_READ)
            .open(fixture.0.join(NAME)).unwrap();
        let attempt = request(1, "light");
        let operation = attempt.operation_id.0.clone();
        let failure = store.write(attempt).unwrap_err();
        assert_eq!(failure.code, "SETTINGS_WRITE_FAILED");
        assert_eq!(failure.operation_id, operation);
        assert_eq!(fixture.bytes(), original);
        drop(shared);
        assert_eq!(store.write(request(1, "light")).unwrap().revision.0, 2);
        assert_eq!(json(&fixture.store().read().value)["theme"], "light");
    }
    #[test]
    #[cfg(windows)]
    fn external_byte_lock_reports_unavailable_then_allows_reading() {
        let fixture = Fixture::new();
        let store = fixture.store();
        store.write(request(0, "dark")).unwrap();
        let held = native_fs::private_lock_options().open(fixture.0.join(".settings-v1.lock")).unwrap();
        held.try_lock().unwrap();
        let reading = store.read();
        assert!(!reading.writable);
        assert_eq!(reading.diagnostics[0].code, "SETTINGS_READ_FAILED");
        let failure = store.write(request(1, "light")).unwrap_err();
        assert_eq!(failure.code, "SETTINGS_WRITE_FAILED");
        assert_eq!(failure.operation_id, "settings-lock");
        held.unlock().unwrap();
        drop(held);
        assert_eq!(json(&store.read().value)["theme"], "dark");
    }
    #[test] fn exact_ack_retry_and_reuse_after_later_write() {
        let f=Fixture::new(); let s=f.store(); let a=request(0,"dark"); let result=s.write(a.clone()).unwrap();
        s.write(request(1,"light")).unwrap(); assert_eq!(json(&s.write(a.clone()).unwrap()),json(&result));
        let mut changed=a; changed.expected_revision=Counter(2); assert_eq!(s.write(changed).unwrap_err().code,"OPERATION_REUSED");
        assert_eq!(s.read().value.revision.0,2);
    }
    #[test]
    fn disk_lock_releases_before_the_last_handle_closes() {
        let fixture = Fixture::new();
        let held = fixture.store().lock_disk().unwrap();
        let retained = held.0.try_clone().unwrap();
        let contender = native_fs::private_lock_options()
            .open(fixture.0.join(".settings-v1.lock"))
            .unwrap();
        assert!(matches!(contender.try_lock(), Err(std::fs::TryLockError::WouldBlock)));
        drop(held);
        contender.try_lock().expect("settings lock remains held after the guard is dropped");
        drop(retained);
        contender.unlock().unwrap();
    }
    #[test]
    fn cas_across_independent_store_instances() {
        for revision in [0, 1] {
            let fixture = Fixture::new();
            if revision != 0 {
                let mut persisted = defaults();
                persisted.revision = Counter(revision);
                fixture.put(&serde_json::to_vec(&persisted).unwrap());
            }
            let first = fixture.store();
            let second = fixture.store();
            let start = Barrier::new(2);
            let results = std::thread::scope(|scope| {
                let writer = scope.spawn(|| {
                    start.wait();
                    first.write(request(revision, "dark"))
                });
                start.wait();
                let second_result = second.write(request(revision, "light"));
                [writer.join().unwrap(), second_result]
            });
            assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1, "{results:?}");
            let conflict = results.iter().find_map(|result| result.as_ref().err()).unwrap();
            assert_eq!(conflict.code, "SETTINGS_REVISION", "{results:?}");
            let committed = results.iter().find_map(|result| result.as_ref().ok()).unwrap();
            assert_eq!(committed.revision.0, revision + 1);
            let reopened = fixture.store().read();
            assert!(reopened.writable, "{:?}", reopened.diagnostics);
            assert_eq!(json(&reopened.value), json(committed));
        }
    }
    #[test] fn corrupted_fields_are_salvaged_and_original_bytes_backed_up() {
        let f=Fixture::new(); let bytes=b"{\"schemaVersion\":1,\"revision\":7,\"theme\":\"dark\",\"locale\":\"xx\",\"split\":{\"mode\":\"ratio\",\"sourceRatio\":2},\"unknown\":1}\n";
        f.put(bytes); let s=f.store(); let read=s.read(); assert!(read.writable); assert_eq!(read.diagnostics[0].code,"SETTINGS_CORRUPT");
        assert_eq!(json(&read.value)["theme"],"dark"); assert_eq!(json(&read.value)["locale"],"auto"); assert_eq!(f.bytes(),bytes);
        s.write(request(7,"light")).unwrap();
        let backup=f.0.join(format!("settings-v1.corrupt-{:x}.json",Sha256::digest(bytes))); assert_eq!(fs::read(backup).unwrap(),bytes);
    }
    #[test] fn future_schema_and_oversized_are_readonly_and_preserved() {
        let f=Fixture::new(); for bytes in [b"{\"schemaVersion\":2,\"newField\":\"keep\"}".to_vec(),vec![b'x';(LIMIT+1) as usize]] {
            f.put(&bytes); let s=f.store(); assert!(!s.read().writable); assert!(s.write(request(0,"dark")).is_err()); assert_eq!(f.bytes(),bytes);
        }
    }
    #[test] fn numeric_version_spellings_match_js_and_never_overwrite_future_bytes() {
        let cases: Value=serde_json::from_str(include_str!("../../tests/m03-4/numeric-versions.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let f=Fixture::new(); let version=case["version"].as_str().unwrap();
            let bytes=format!("{{\"schemaVersion\":{version},\"revision\":0.0,\"theme\":\"dark\",\"locale\":\"auto\",\"split\":{{\"mode\":\"minimum\"}}}}\n");
            f.put(bytes.as_bytes()); let s=f.store(); let read=s.read(); let supported=case["supported"].as_bool().unwrap();
            assert_eq!(read.writable,supported,"{version}");
            if supported {
                assert!(read.diagnostics.is_empty(),"{version}");assert_eq!(json(&read.value)["theme"],"dark");
                assert_eq!(s.write(request(0,"dark")).unwrap().revision.0,0);
            } else {
                assert_eq!(read.diagnostics[0].code,"SETTINGS_VERSION","{version}");
                assert_eq!(s.write(request(0,"light")).unwrap_err().code,"SETTINGS_VERSION","{version}");
            }
            assert_eq!(f.bytes(),bytes.as_bytes(),"original path changed for {version}");
        }
    }
    #[test] fn escaped_future_header_duplicate_header_and_quoted_data_are_safe() {
        let f=Fixture::new();let s=f.store();
        for bytes in [br#"{"schema\u0056ersion":2.0}"#.as_slice(),br#"{"schemaVersion":2.0,"schemaVersion":1}"#.as_slice()] {
            f.put(bytes);assert!(!s.read().writable);assert!(s.write(request(0,"dark")).is_err());assert_eq!(f.bytes(),bytes);
        }
        assert!(!future_version_header(br#"{"data":"schemaVersion:2e400","schemaVersion":1}"#));
        assert!(!future_version_header(br#"{"nested":{"schemaVersion":2e400},"schemaVersion":1}"#));
    }
    #[test] fn malformed_json_preserved_before_repair() {
        let f=Fixture::new(); f.put(b"broken\xff\n"); let s=f.store(); assert!(s.read().writable); assert_eq!(s.read().value.revision.0,0);
        s.write(request(0,"dark")).unwrap(); assert!(fs::read_dir(&f.0).unwrap().filter_map(|e|e.ok()).any(|e|fs::read(e.path()).ok().as_deref()==Some(b"broken\xff\n")));
    }
    #[cfg(unix)]
    #[test] fn symlink_is_never_followed_or_replaced() {
        let f=Fixture::new(); let outside=f.0.join("outside"); fs::write(&outside,b"keep").unwrap();
        std::os::unix::fs::symlink(&outside,f.0.join(NAME)).unwrap(); let s=f.store(); assert!(!s.read().writable);
        assert!(s.write(request(0,"dark")).is_err()); assert_eq!(fs::read(outside).unwrap(),b"keep");
    }
    #[test] fn each_precommit_failure_keeps_original_and_retry_uses_new_id() {
        for step in ["create","write","flush","rename"] {
            let f=Fixture::new(); let s=f.store(); s.write(request(0,"dark")).unwrap(); let before=f.bytes();
            *s.fault.lock().unwrap()=Some(step); let a=request(1,"light");
            assert_eq!(s.write(a.clone()).unwrap_err().code,"SETTINGS_WRITE_FAILED"); assert_eq!(f.bytes(),before);
            assert_eq!(s.write(a).unwrap_err().code,"SETTINGS_WRITE_FAILED");
            assert_eq!(s.write(request(1,"light")).unwrap().revision.0,2);
            assert!(!fs::read_dir(&f.0).unwrap().filter_map(|e|e.ok()).any(|e|e.file_name().to_string_lossy().ends_with(".tmp")));
        }
    }
    #[test] fn postrename_uncertainty_blocks_new_operations_and_recovers_same_request() {
        let f=Fixture::new(); let s=f.store(); *s.fault.lock().unwrap()=Some("directory-sync"); let a=request(0,"dark");
        assert_eq!(s.write(a.clone()).unwrap_err().code,"SETTINGS_UNCERTAIN"); assert_eq!(f.store().read().value.revision.0,1);
        assert_eq!(s.write(request(1,"light")).unwrap_err().code,"SETTINGS_UNCERTAIN");
        assert_eq!(s.write(a).unwrap().revision.0,1); assert_eq!(s.write(request(1,"light")).unwrap().revision.0,2);
    }
    #[test] fn read_reconciles_uncertain_publication_before_frontend_reconstruction() {
        let f=Fixture::new();let s=f.store();*s.fault.lock().unwrap()=Some("directory-sync");let a=request(0,"dark");
        assert_eq!(s.write(a.clone()).unwrap_err().code,"SETTINGS_UNCERTAIN");
        let read=s.read();assert!(read.writable);assert!(read.diagnostics.is_empty());assert_eq!(read.value.revision.0,1);
        assert_eq!(s.write(a).unwrap().revision.0,1);assert_eq!(s.write(request(1,"light")).unwrap().revision.0,2);
    }
    #[test] fn manually_constructed_invalid_dto_is_rejected() {
        let f=Fixture::new(); let s=f.store(); let mut a=request(0,"dark"); a.value.schema_version=2;
        assert_eq!(s.write(a).unwrap_err().code,"IPC_PAYLOAD_INVALID");
        let mut a=request(0,"dark"); a.operation_id.0="not-uuid".into(); assert_eq!(s.write(a).unwrap_err().code,"IPC_PAYLOAD_INVALID");
        let mut a=request(0,"dark"); a.expected_revision=Counter(u64::MAX); assert_eq!(s.write(a).unwrap_err().code,"IPC_PAYLOAD_INVALID");
    }
    #[test] fn revision_exhaustion_never_wraps() {
        let f=Fixture::new(); let mut d=defaults();d.revision=Counter(crate::contracts03::MAX_SAFE_INTEGER);f.put(&serde_json::to_vec(&d).unwrap());
        assert_eq!(f.store().write(request(d.revision.0,"dark")).unwrap_err().code,"SETTINGS_REVISION_EXHAUSTED");
    }
    #[test] fn unexpired_receipts_are_bounded_without_early_eviction() {
        let f=Fixture::new(); let s=f.store(); let first=request(0,"auto"); s.write(first.clone()).unwrap();
        for _ in 1..RECEIPT_CAPACITY { s.write(request(0,"auto")).unwrap(); }
        assert_eq!(s.write(request(0,"dark")).unwrap_err().code,"SETTINGS_BUSY"); assert!(s.write(first).is_ok());
        for r in s.state.lock().unwrap().receipts.values_mut(){r.at=Instant::now()-RECEIPT_TTL;}
        assert!(s.write(request(0,"dark")).is_ok());
    }
}
