#!/usr/bin/env python3
"""Run the production native services as a small offline Cargo binary.

Only generated review files in a temporary directory are written; production
modules are imported by absolute path and the source hashes are printed.
"""
from pathlib import Path
import hashlib
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]
CARGO = '/Users/newmac/.cargo/bin/cargo'
source_files = ['broker.rs', 'registry.rs', 'resources.rs', 'links.rs', 'text_read.rs', 'save.rs', 'error.rs']
before = {name: (ROOT / 'src-tauri/src' / name).read_bytes() for name in source_files}
for name, data in before.items():
    print(f'{name} sha256={hashlib.sha256(data).hexdigest()}', flush=True)

manifest = '''[package]
name = "fast-file-review-native-probe"
version = "0.0.0"
edition = "2021"
[features]
native-02 = []
[dependencies]
cap-std = "4"
cap-fs-ext = "4"
serde = { version = "1", features = ["derive"] }
serde_json = "1"
uuid = { version = "1", features = ["v4"] }
sha2 = "0.10"
percent-encoding = "2"
url = "2"
libc = "0.2"
'''
rust = r'''
#[path = "BROKER_PATH"] mod broker;
#[path = "ERROR_PATH"] mod error;
use broker::{Broker, save::{SaveBeginRequest, SaveResult}, text_read::sha256};
use std::fs;

fn main() {
    for variant in ["file", "symlink"] {
        let root = std::env::temp_dir().join(format!("ff-review-stage-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let source = root.join("source.md");
        fs::write(&source, b"old").unwrap();
        let service = Broker::default();
        let doc = service.register_document(&source).unwrap();
        let read = service.begin_text_read(&doc.id, &doc.registration_id, 1).unwrap();
        let request = SaveBeginRequest {
            document_id: doc.id.clone(), registration_id: doc.registration_id,
            save_operation_id: uuid::Uuid::new_v4().to_string(), buffer_revision: 1,
            base_version: read.base_version, byte_length: 3, sha256: sha256(b"new"),
            overwrite_conflict_token: None,
        };
        let result = service.begin_document_save(request).unwrap();
        let SaveResult::Pending { save_token, .. } = result else { panic!("{result:?}") };
        service.write_document_save_chunk(&save_token, 0, b"new").unwrap();
        let stage = fs::read_dir(&root).unwrap().filter_map(Result::ok)
            .find(|entry| entry.file_name().to_string_lossy().starts_with(".fast-file-save-"))
            .unwrap().path();
        fs::remove_file(&stage).unwrap();
        if variant == "file" { fs::write(&stage, b"wrong").unwrap(); }
        else {
            fs::write(root.join("other.md"), b"wrong").unwrap();
            std::os::unix::fs::symlink("other.md", &stage).unwrap();
        }
        let result = service.commit_document_save(&save_token).unwrap();
        let actual = fs::read(&source).unwrap();
        let symlink = fs::symlink_metadata(&source).unwrap().file_type().is_symlink();
        println!("stage replaced with {variant}: result={result:?}; actual={actual:?}; source_is_symlink={symlink}");
        assert!(matches!(result, SaveResult::Committed {..}));
        assert_eq!(actual, b"wrong");
        assert_ne!(sha256(&actual), sha256(b"new"));
        fs::remove_dir_all(root).unwrap();
    }
}
'''
rust = rust.replace('BROKER_PATH', str(ROOT / 'src-tauri/src/broker.rs')).replace('ERROR_PATH', str(ROOT / 'src-tauri/src/error.rs'))
with tempfile.TemporaryDirectory(prefix='ff-review-native-build-') as folder:
    folder = Path(folder)
    (folder / 'src').mkdir()
    (folder / 'Cargo.toml').write_text(manifest)
    (folder / 'src/main.rs').write_text(rust)
    (folder / 'Cargo.lock').write_bytes((ROOT / 'src-tauri/Cargo.lock').read_bytes())
    env = {**os.environ, 'RUSTFLAGS': '-Awarnings'}
    result = subprocess.run([CARGO, 'run', '--quiet', '--offline', '--manifest-path', str(folder / 'Cargo.toml'), '--features', 'native-02'], env=env, cwd=ROOT)
    if result.returncode:
        raise SystemExit(result.returncode)
    print('Independent existing broker/text-read/save tests:', flush=True)
    result = subprocess.run([CARGO, 'test', '--quiet', '--offline', '--manifest-path', str(folder / 'Cargo.toml'), '--features', 'native-02'], env=env, cwd=ROOT)
    if result.returncode:
        raise SystemExit(result.returncode)
for name, data in before.items():
    if (ROOT / 'src-tauri/src' / name).read_bytes() != data:
        raise SystemExit(f'Source {name} changed during probe; rerun against stable files')
print('Native staging replacement reproduced; production sources unchanged.', flush=True)
