#!/usr/bin/env python3
"""Read-only review of the shared default-feature resource/link paths.

Freezes source bytes into a temporary Cargo project so parallel implementation
cannot silently change the code being tested. No production build is run.
"""
from pathlib import Path
import ast
import hashlib
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[4]
tree = ast.parse(Path(__file__).with_name('m0_native_probe.py').read_text())
manifest = next(ast.literal_eval(node.value) for node in tree.body
                if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id == 'manifest')
manifest += '\n[[bin]]\nname = "native-boundary-review"\npath = "src-tauri/src/main.rs"\n'
paths = [f'src-tauri/src/{name}.rs' for name in ['broker', 'registry', 'resources', 'links', 'text_read', 'save', 'error']]
paths += ['tests/native-02/save.rs', 'src-tauri/Cargo.lock']
frozen = {path: (ROOT / path).read_bytes() for path in paths}
for path, data in frozen.items():
    print(f'{path} sha256={hashlib.sha256(data).hexdigest()}', flush=True)

rust = r'''
mod broker;
mod error;
use broker::Broker;
use std::{fs, path::{Path, PathBuf}, sync::{Arc, mpsc}, time::Duration};
struct Folder(PathBuf);
impl Drop for Folder { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
fn png(text: &[u8]) -> Vec<u8> { [b"\x89PNG\r\n\x1a\n".as_slice(), text].concat() }
fn resolve_link(service: &Broker, token: &str, name: &str) -> Result<broker::RegisteredDto, String> {
    let descriptor = service.register_link(token, name)?;
    let json = serde_json::to_value(descriptor).unwrap();
    let id = json["linkId"].as_str().unwrap();
    let gesture = service.link_gesture(token, id)?;
    service.resolve_document_link(token, id, &gesture)
}
fn timely_rejection(label: &str, fifo: &Path, action: impl FnOnce() -> bool + Send + 'static) {
    use std::os::unix::fs::{FileTypeExt, OpenOptionsExt};
    let (send, recv) = mpsc::channel();
    let task = std::thread::spawn(move || { send.send(action()).unwrap(); });
    let observed = recv.recv_timeout(Duration::from_millis(250));
    // Rescue only a regression; retain a writer while joining, then fail clearly.
    let _rescue = if observed.is_err() {
        Some(fs::OpenOptions::new().read(true).write(true).custom_flags(libc::O_NONBLOCK).open(fifo).unwrap())
    } else { None };
    task.join().unwrap();
    assert_eq!(observed.expect("shared path blocked before rejecting a FIFO"), true, "{label}");
    assert!(fs::symlink_metadata(fifo).unwrap().file_type().is_fifo());
    println!("{label}: rejected without peer within 250 ms; FIFO retained");
}
fn main() {
    assert!(!cfg!(feature = "native-02"));
    println!("Shared path probe executes with native-02 disabled.");
    let temp = std::env::temp_dir().join(format!("ff-boundary-review-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&temp).unwrap();
    let _cleanup = Folder(temp.clone());
    let outside = temp.join("outside"); fs::create_dir(&outside).unwrap();
    fs::write(outside.join("secret.png"), png(b"OUTSIDE")).unwrap();
    fs::write(outside.join("secret.md"), b"OUTSIDE").unwrap();
    for kind in ["pdf", "html"] {
        let root = temp.join(kind); fs::create_dir(&root).unwrap(); let root = root.canonicalize().unwrap();
        for dir in ["css", "css/nested", "aliases", "real", "real/theme"] { fs::create_dir_all(root.join(dir)).unwrap(); }
        fs::write(root.join(format!("reader.{kind}")), if kind == "pdf" { b"%PDF-1.7".as_slice() } else { b"<h1>reader</h1>" }).unwrap();
        fs::write(root.join("image.png"), png(b"ROOT")).unwrap();
        fs::write(root.join("asset.png"), png(b"WRONG-BASE")).unwrap();
        fs::write(root.join("real/asset.png"), png(b"CSS-BASE")).unwrap();
        fs::write(root.join("real/theme/main.css"), b"body{background:url(../asset.png)}").unwrap();
        fs::write(root.join("css/main.css"), b"body{background:url(../image.png)}").unwrap();
        fs::write(root.join("css/nested/import.css"), b"body{background:url(../../image.png)}").unwrap();
        fs::write(root.join("next.md"), b"LOCAL").unwrap();
        std::os::unix::fs::symlink("../image.png", root.join("aliases/inside.png")).unwrap();
        std::os::unix::fs::symlink("css", root.join("theme")).unwrap();
        std::os::unix::fs::symlink("../real/theme/main.css", root.join("aliases/theme.css")).unwrap();
        std::os::unix::fs::symlink("next.md", root.join("linked.md")).unwrap();
        std::os::unix::fs::symlink("../outside", root.join("escape")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.png"), root.join("absolute.png")).unwrap();
        std::os::unix::fs::symlink(root.join("image.png"), root.join("absolute-inside.png")).unwrap();
        std::os::unix::fs::symlink("cycle.png", root.join("cycle.png")).unwrap();
        let service = Arc::new(Broker::default());
        let doc = service.register_document(&root.join(format!("reader.{kind}"))).unwrap();
        let lease = service.begin(&doc.id, 1).unwrap();
        let token = lease.read_token.clone();
        let image = service.resolve_resource(&token, None, "image.png").unwrap();
        assert_eq!(service.read_resource(&image.resource_token, 8, 4).unwrap(), b"ROOT");
        for name in ["css/../image.png", "aliases/inside.png", "./image.png"] {
            assert_eq!(service.resolve_resource(&token, None, name).unwrap().resource_token, image.resource_token);
        }
        let style = service.resolve_resource(&token, None, "theme/main.css").unwrap();
        assert_eq!(service.resolve_resource(&token, Some(&style.resource_id), "../image.png").unwrap().resource_token, image.resource_token);
        let nested = service.resolve_resource(&token, None, "css/nested/import.css").unwrap();
        assert_eq!(service.resolve_resource(&token, Some(&nested.resource_id), "../../image.png").unwrap().resource_token, image.resource_token);
        let linked_css = service.resolve_resource(&token, None, "aliases/theme.css").unwrap();
        let actual = service.resolve_resource(&token, Some(&linked_css.resource_id), "../asset.png").unwrap();
        assert_eq!(service.read_resource(&actual.resource_token, 8, 8).unwrap(), b"CSS-BASE");
        assert!(service.resolve_resource(&token, Some(&image.resource_id), "image.png").is_err());
        assert!(service.resolve_resource(&token, Some("invented"), "image.png").is_err());
        let second = service.begin(&doc.id, 2).unwrap();
        assert!(service.resolve_resource(&second.read_token, Some(&style.resource_id), "../image.png").is_err());
        for name in ["../outside/secret.png", "escape/secret.png", "absolute.png", "cycle.png", "%2e%2e/outside/secret.png", "%252e%252e/outside/secret.png", "/etc/passwd", "https://example.org/x.png", "//server/x.png"] {
            assert!(service.resolve_resource(&token, None, name).is_err(), "{kind}: {name}");
        }
        assert!(service.resolve_resource(&token, Some(&style.resource_id), "../../outside/secret.png").is_err());
        // Compare an absolute symlink within the root to the old capability
        // canonicalizer; the new resolver must not silently broaden that rule.
        let cap = cap_std::fs::Dir::open_ambient_dir(&root, cap_std::ambient_authority()).unwrap();
        let previous = cap.canonicalize("absolute-inside.png").is_ok();
        let current = service.resolve_resource(&token, None, "absolute-inside.png").is_ok();
        assert_eq!(previous, current);
        assert_eq!(resolve_link(&service, &token, "linked.md").unwrap().id, service.identity(&root.join("next.md")));
        for name in ["../outside/secret.md", "escape/secret.md", "file:///etc/passwd", "javascript:alert(1)"] {
            assert!(resolve_link(&service, &token, name).is_err(), "{kind}: link {name}");
        }
        println!("{kind}: root/symlink/CSS base/cross-scope/local-link boundaries passed; absolute-inside previous={previous} current={current}");
        for name in ["fifo.png", "fifo.md", "fifo-dir"] {
            use std::{ffi::CString, os::unix::ffi::OsStrExt};
            let fifo = root.join(name); let raw = CString::new(fifo.as_os_str().as_bytes()).unwrap();
            assert_eq!(unsafe { libc::mkfifo(raw.as_ptr(), 0o600) }, 0);
            let cloned = Arc::clone(&service); let read = token.clone();
            match name {
                "fifo.png" => timely_rejection(&format!("{kind} resource FIFO"), &fifo, move || cloned.resolve_resource(&read, None, "fifo.png").is_err()),
                "fifo.md" => timely_rejection(&format!("{kind} local-link FIFO"), &fifo, move || resolve_link(&cloned, &read, "fifo.md").is_err()),
                _ => timely_rejection(&format!("{kind} intermediate FIFO"), &fifo, move || cloned.resolve_resource(&read, None, "fifo-dir/image.png").is_err()),
            }
        }
        service.end(&token);
        assert!(service.read_resource(&image.resource_token, 0, 1).is_err());
        assert!(resolve_link(&service, &token, "next.md").is_err());
    }
}
'''
with tempfile.TemporaryDirectory(prefix='ff-native-boundary-build-') as folder:
    folder = Path(folder)
    for path, data in frozen.items():
        destination = folder / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
    (folder / 'Cargo.lock').write_bytes(frozen['src-tauri/Cargo.lock'])
    (folder / 'Cargo.toml').write_text(manifest)
    (folder / 'src-tauri/src/main.rs').write_text(rust)
    env = {**os.environ, 'RUSTFLAGS': '-Awarnings'}
    base = ['/Users/newmac/.cargo/bin/cargo']
    common = ['--quiet', '--offline', '--manifest-path', str(folder / 'Cargo.toml')]
    calls = [['run', *common]]
    calls += [['test', *common, group, '--', '--nocapture'] for group in ['broker::resources::tests::', 'broker::links::tests::', 'broker::tests::']]
    for args in calls:
        print('Independent: cargo ' + ' '.join(args[:1] + args[5:]), flush=True)
        result = subprocess.run(base + args, env=env, cwd=ROOT, timeout=90)
        if result.returncode:
            raise SystemExit(result.returncode)
for path, data in frozen.items():
    if (ROOT / path).read_bytes() != data:
        print(f'Parallel source changed after snapshot: {path}; test conclusion belongs to printed frozen hash.', flush=True)
print('Read-only boundary review complete; production files were not edited.', flush=True)
