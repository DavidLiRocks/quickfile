#!/usr/bin/env python3
"""RV02-M0-004 independent recheck; leaves original evidence unchanged."""
from pathlib import Path
import ast
import hashlib
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]
original = ast.parse(Path(__file__).with_name('m0_native_probe.py').read_text())
values = {}
for node in original.body:
    if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name) and isinstance(node.value, ast.Constant):
        values[node.targets[0].id] = node.value.value
manifest = values['manifest']
rust = values['rust'].split('fn main()')[0] + r'''
fn main() {
    for variant in ["file", "symlink", "missing", "in-place", "control"] {
        let root = std::env::temp_dir().join(format!("ff-review-recheck-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source.md");
        fs::write(&source, b"old").unwrap();
        let service = Broker::default();
        let doc = service.register_document(&source).unwrap();
        let read = service.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
        let request = SaveBeginRequest {
            document_id: doc.id.clone(), registration_id: doc.registration_id.clone(),
            save_operation_id: uuid::Uuid::new_v4().to_string(), buffer_revision: 1,
            base_version: read.base_version, byte_length: 3, sha256: sha256(b"new"),
            overwrite_conflict_token: None,
        };
        let result = service.begin_document_save(request.clone()).unwrap();
        let SaveResult::Pending { save_token, .. } = result else { panic!("{result:?}") };
        service.write_document_save_chunk(&save_token, 0, b"new").unwrap();
        let stage = fs::read_dir(&root).unwrap().filter_map(Result::ok)
            .find(|entry| entry.file_name().to_string_lossy().starts_with(".fast-file-save-"))
            .unwrap().path();
        if variant == "in-place" { fs::write(&stage, b"bad").unwrap(); }
        else if variant != "control" { fs::remove_file(&stage).unwrap(); }
        match variant {
            "file" => fs::write(&stage, b"wrong").unwrap(),
            "symlink" => {
                fs::write(root.join("other.md"), b"wrong").unwrap();
                std::os::unix::fs::symlink("other.md", &stage).unwrap();
            }
            _ => {}
        }
        let result = service.commit_document_save(&save_token).unwrap();
        let actual = fs::read(&source).unwrap();
        println!("variant={variant}; result={result:?}; source={actual:?}");
        if variant == "control" {
            assert!(matches!(result, SaveResult::Committed { .. }));
            assert_eq!(actual, b"new");
            assert!(!stage.exists());
        } else {
            assert!(matches!(result, SaveResult::Failed {ref error, ..} if error.code == "SAVE_STAGING_REPLACED" || error.code == "SAVE_DIGEST_MISMATCH"));
            assert_eq!(actual, b"old");
            assert!(!fs::symlink_metadata(&source).unwrap().file_type().is_symlink());
            if variant == "file" { assert_eq!(fs::read(&stage).unwrap(), b"wrong"); }
            if variant == "symlink" {
                assert!(fs::symlink_metadata(&stage).unwrap().file_type().is_symlink());
                assert_eq!(fs::read(root.join("other.md")).unwrap(), b"wrong");
            }
            if variant == "missing" || variant == "in-place" { assert!(!stage.exists()); }
            let queried = service.get_document_save_result(&doc.id, &doc.registration_id, &request.save_operation_id).unwrap();
            assert_eq!(serde_json::to_value(&result).unwrap(), serde_json::to_value(queried).unwrap());
            let aborted = service.abort_document_save(&save_token).unwrap();
            assert_eq!(serde_json::to_value(&result).unwrap(), serde_json::to_value(aborted).unwrap());
        }
        fs::remove_dir_all(root).unwrap();
    }

    // Adversarial non-regular staging names must be inspected without waiting
    // for a FIFO peer. Keep the writer open to release both commit and Drop.
    for action in ["commit", "abort"] {
        use std::{ffi::CString, fs::OpenOptions, os::unix::ffi::OsStrExt, sync::{Arc, mpsc}, time::{Duration, Instant}};
        let root = std::env::temp_dir().join(format!("ff-review-fifo-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source.md");
        fs::write(&source, b"old").unwrap();
        let service = Arc::new(Broker::default());
        let doc = service.register_document(&source).unwrap();
        let read = service.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
        let request = SaveBeginRequest {
            document_id: doc.id.clone(), registration_id: doc.registration_id,
            save_operation_id: uuid::Uuid::new_v4().to_string(), buffer_revision: 1,
            base_version: read.base_version, byte_length: 3, sha256: sha256(b"new"), overwrite_conflict_token: None,
        };
        let SaveResult::Pending { save_token, .. } = service.begin_document_save(request).unwrap() else { panic!("begin failed") };
        service.write_document_save_chunk(&save_token, 0, b"new").unwrap();
        let stage = fs::read_dir(&root).unwrap().filter_map(Result::ok)
            .find(|entry| entry.file_name().to_string_lossy().starts_with(".fast-file-save-"))
            .unwrap().path();
        fs::remove_file(&stage).unwrap();
        let name = CString::new(stage.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let (started_tx, started_rx) = mpsc::channel();
        let (result_tx, result_rx) = mpsc::channel();
        let task_service = Arc::clone(&service);
        let task = std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            let result = if action == "commit" { task_service.commit_document_save(&save_token) }
                else { task_service.abort_document_save(&save_token) };
            result_tx.send(result).unwrap();
        });
        started_rx.recv().unwrap();
        let began = Instant::now();
        let (result, waited_for_peer) = match result_rx.recv_timeout(Duration::from_millis(250)) {
            Ok(result) => { println!("FIFO {action} returned without peer: {result:?}"); (result, false) },
            Err(mpsc::RecvTimeoutError::Timeout) => {
                println!("FIFO {action} blocked for {:?}; connecting an external writer to release it", began.elapsed());
                let _writer = OpenOptions::new().write(true).open(&stage).unwrap();
                let result = result_rx.recv_timeout(Duration::from_secs(2)).unwrap();
                println!("FIFO {action} returned only after writer connected: {result:?}");
                (result, true)
            }
            Err(error) => panic!("worker channel: {error:?}"),
        };
        task.join().unwrap();
        let result = result.unwrap();
        assert!(if action == "commit" { matches!(result, SaveResult::Failed {ref error, ..} if error.code == "SAVE_STAGING_REPLACED") }
            else { matches!(result, SaveResult::Aborted {..}) });
        use std::os::unix::fs::FileTypeExt;
        assert!(fs::symlink_metadata(&stage).unwrap().file_type().is_fifo());
        if std::env::var_os("REVIEW_REQUIRE_NO_FIFO_WAIT").is_some() { assert!(!waited_for_peer, "FIFO required an external writer"); }
        assert_eq!(fs::read(&source).unwrap(), b"old");
        fs::remove_dir_all(root).unwrap();
    }
}
'''
rust = rust.replace('BROKER_PATH', str(ROOT / 'src-tauri/src/broker.rs')).replace('ERROR_PATH', str(ROOT / 'src-tauri/src/error.rs'))
files = [ROOT / 'src-tauri/src' / name for name in ['save.rs', 'text_read.rs', 'broker.rs', 'registry.rs', 'resources.rs', 'links.rs', 'error.rs']]
files += [ROOT / 'tests/native-02/save.rs', ROOT / 'src-tauri/Cargo.lock']
before = {p: p.read_bytes() for p in files}
for path, data in before.items():
    print(f'{path.relative_to(ROOT)} sha256={hashlib.sha256(data).hexdigest()}', flush=True)
with tempfile.TemporaryDirectory(prefix='ff-review-native-recheck-') as folder:
    folder = Path(folder)
    (folder / 'src').mkdir()
    (folder / 'Cargo.toml').write_text(manifest)
    (folder / 'src/main.rs').write_text(rust)
    (folder / 'Cargo.lock').write_bytes(before[ROOT / 'src-tauri/Cargo.lock'])
    env = {**os.environ, 'RUSTFLAGS': '-Awarnings'}
    cargo = '/Users/newmac/.cargo/bin/cargo'
    for mode in ['run', 'test']:
        print(f'Independent cargo {mode}:', flush=True)
        result = subprocess.run([cargo, mode, '--quiet', '--offline', '--manifest-path', str(folder / 'Cargo.toml'), '--features', 'native-02'], env=env, cwd=ROOT, timeout=90)
        if result.returncode:
            raise SystemExit(result.returncode)
for path, data in before.items():
    if path.read_bytes() != data:
        raise SystemExit(f'Source changed during recheck: {path}; rerun')
print('All source fingerprints unchanged during recheck.', flush=True)
