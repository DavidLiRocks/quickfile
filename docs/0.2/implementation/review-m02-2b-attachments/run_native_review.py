#!/usr/bin/env python3
"""Freeze and test native services in a private temporary Cargo target.

No shared Tauri target, build script, app, port, or original evidence is changed.
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import tarfile
import tempfile

ROOT=Path(__file__).resolve().parents[4]
OUT=Path(__file__).resolve().parent
paths=[f'src-tauri/src/{name}.rs' for name in ['main','native02','broker','registry','resources','links','error','save','text_read','open_events','fullscreen','session']]
paths += ['src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/build.rs','src-tauri/tauri.conf.json','src-tauri/capabilities/main.json',
          'src/domain/file-types.json','tests/native-02/save.rs','tests/native-02/product_ownership.rs','tests/native-02/open_events.rs','docs/0.2/implementation/m02-2b-contracts.md']
frozen={path:(ROOT/path).read_bytes() for path in paths}
manifest={path:{'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()} for path,data in frozen.items()}
(OUT/'native-fingerprints.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(json.dumps(manifest,indent=2),flush=True)
cargo='''[package]
name="fast-file-m2b-independent-review"
version="0.0.0"
edition="2021"
[features]
native-test=[]
native-02=[]
[dependencies]
cap-std="4"
cap-fs-ext="4"
serde={version="1",features=["derive"]}
serde_json="1"
uuid={version="1",features=["v4"]}
sha2="0.10"
percent-encoding="2"
url="2"
libc="0.2"
[[bin]]
name="native-review"
path="src-tauri/src/review_main.rs"
'''
with tempfile.TemporaryDirectory(prefix='ff-m2b-review-') as folder:
    folder=Path(folder)
    for path,data in frozen.items():
        p=folder/path;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(data)
    (folder/'Cargo.toml').write_text(cargo)
    (folder/'Cargo.lock').write_bytes(frozen['src-tauri/Cargo.lock'])
    (folder/'src-tauri/src/review_main.rs').write_text('mod broker;mod error;mod open_events;\n#[cfg(test)]#[path="ownership_review.rs"]mod review_tests;\nfn main() {}\n')
    (folder/'src-tauri/src/ownership_review.rs').write_bytes((OUT/'ownership_review.rs').read_bytes())
    with tarfile.open(OUT/'frozen-native-sources.tar.gz','w:gz') as archive:
        for path in frozen:archive.add(folder/path,arcname=path)
    env={**os.environ,'RUSTFLAGS':'-Awarnings','CARGO_TARGET_DIR':str(folder/'review-target')}
    command=['/Users/newmac/.cargo/bin/cargo','test','--offline','--manifest-path',str(folder/'Cargo.toml'),'--','--nocapture']
    print('Independent native tests (default markers, isolated Cargo project/target):',flush=True)
    result=subprocess.run(command,cwd=folder,env=env,timeout=120)
    if result.returncode:raise SystemExit(result.returncode)
changed=[path for path,data in frozen.items() if (ROOT/path).read_bytes()!=data]
print(json.dumps({'sourceChangesAfterFreeze':changed,'scope':'broker/save/text_read/registry/resources/links/open_events plus independent ownership cases; no Tauri app or native runtime launched'},indent=2),flush=True)
