#!/usr/bin/env python3
"""Freeze actual native sources and run service tests in an independent target.
No Tauri instance, shared target, production edits or repository lock writes.
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]
DIR = Path(__file__).resolve().parent
paths = [f'src-tauri/src/{name}.rs' for name in ['broker', 'registry', 'resources', 'links', 'text_read', 'save', 'error', 'session']]
paths += ['src/domain/file-types.json', 'tests/native-02/save.rs', 'tests/fixtures/session/v1-order.json', 'src-tauri/Cargo.lock']
frozen = {path: (ROOT / path).read_bytes() for path in paths}
fingerprints = {p: hashlib.sha256(b).hexdigest() for p, b in frozen.items()}
(DIR / 'native-fingerprints.json').write_text(json.dumps(fingerprints, indent=2) + '\n')
for p, sha in fingerprints.items():
    print(p, sha, flush=True)
manifest = '''[package]
name = "fast-file-review-m1-native"
version = "0.0.0"
edition = "2021"
[lib]
path = "src-tauri/src/lib.rs"
[features]
native-02 = []
native-test = []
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
with tempfile.TemporaryDirectory(prefix='ff-review-m1-native-') as temp:
    temp = Path(temp)
    for path, content in frozen.items():
        target = temp / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    (temp / 'Cargo.toml').write_text(manifest)
    (temp / 'src-tauri/src/lib.rs').write_text('mod broker;\nmod error;\nmod session;\n')
    # Copy only; any Cargo lock rewrite remains in the disposable project.
    (temp / 'Cargo.lock').write_bytes(frozen['src-tauri/Cargo.lock'])
    env = dict(os.environ, CARGO_TARGET_DIR='/tmp/fast-file-review-m1-native-target')
    result = subprocess.run(['/Users/newmac/.cargo/bin/cargo', 'test', '--offline', '--manifest-path', str(temp / 'Cargo.toml')], env=env)
    print('CARGO_EXIT', result.returncode, flush=True)
changed = [p for p, b in frozen.items() if (ROOT / p).read_bytes() != b]
print('SHARED_SOURCES_CHANGED_DURING_FROZEN_RUN', changed, flush=True)
raise SystemExit(result.returncode)
