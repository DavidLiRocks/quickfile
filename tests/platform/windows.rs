//! Windows native filesystem checks. All paths belong to the Rust test runner.
use crate::{broker::Broker, native_fs};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Barrier,
};

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        Self(root)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

pub(crate) fn junction(path: &Path, target: &Path) {
    let result = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference = 'Stop'; New-Item -ItemType Junction -Path $env:QF_TEST_JUNCTION_PATH -Target $env:QF_TEST_JUNCTION_TARGET | Out-Null"])
        .env("QF_TEST_JUNCTION_PATH", path)
        .env("QF_TEST_JUNCTION_TARGET", target)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn canonical_ntfs_paths_deduplicate_case_prefix_and_junction_aliases() {
    let f = Fixture::new();
    let directory = f.0.join("中文 路径 😀");
    fs::create_dir(&directory).unwrap();
    let name = "Mixed case 中文 😀.md";
    let short = directory.join(name);
    fs::write(&short, "# 中文 😀").unwrap();
    let alias = f.0.join("alias");
    junction(&alias, &directory);
    let broker = Broker::default();
    let registered = broker.register_document(&short).unwrap();
    for alternate in [
        short.canonicalize().unwrap(),
        directory.join("MIXED CASE 中文 😀.MD"),
        alias.join(name),
    ] {
        let duplicate = broker.register_document(&alternate).unwrap();
        assert_eq!(
            (duplicate.id, duplicate.file_ref),
            (registered.id.clone(), registered.file_ref.clone())
        );
        assert_eq!(duplicate.display_name, name);
        assert!(!duplicate.display_path.starts_with(r"\\?\"));
    }
    let folder = (0..38).fold(directory, |path, index| {
        path.join(format!("{index}-{}", "a".repeat(220)))
    });
    fs::create_dir_all(&folder).unwrap();
    let long = folder.join(name);
    assert!(long.as_os_str().len() > 8192);
    fs::write(&long, "# Long 中文 😀").unwrap();
    let registered_long = broker.register_document(&long).unwrap();
    assert_ne!(registered_long.id, registered.id);
    assert!(registered_long.display_path.encode_utf16().count() <= 8192);
    assert!(registered_long.display_path.ends_with(name));
    let read = broker
        .begin_text_read(&registered_long.id, &registered_long.registration_id, 1)
        .unwrap();
    assert!(read.writable);
    assert_eq!(
        broker.read(&read.read_token, 0, read.size_bytes).unwrap(),
        "# Long 中文 😀".as_bytes()
    );
    let path = broker
        .binding_path(
            &registered_long.id,
            Some(&registered_long.file_ref),
            "markdown",
        )
        .unwrap();
    assert_eq!(path, long.canonicalize().unwrap());
    assert_eq!(
        broker
            .restore_binding(&registered_long.id, &path, "markdown")
            .unwrap()
            .id,
        registered_long.id
    );
}

#[test]
fn directory_junctions_and_alternate_streams_cannot_extend_a_resource_scope() {
    let f = Fixture::new();
    let root = f.0.join("root");
    let outside = f.0.join("outside");
    let path = root.join("main.html");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::create_dir(root.join("assets")).unwrap();
    fs::write(&path, "<p>allowed</p>").unwrap();
    fs::write(root.join("assets/style.css"), "p { color: green; }").unwrap();
    fs::write(outside.join("style.css"), "p { color: red; }").unwrap();
    junction(&root.join("external"), &outside);
    let broker = Broker::default();
    let document = broker.register_document(&path).unwrap();
    let canonical = path.canonicalize().unwrap();
    let scope = broker
        .open_document_resources(&document.id, &document.registration_id, 1)
        .unwrap();
    assert!(broker
        .resolve_resource(&scope.resource_scope_token, None, "assets/style.css")
        .is_ok());
    for rejected in [
        "external/style.css",
        "assets/style.css%3Asecret",
        "assets/%2e%2e/%2e%2e/outside/style.css",
    ] {
        assert!(broker
            .resolve_resource(&scope.resource_scope_token, None, rejected)
            .is_err());
    }
    fs::remove_file(&path).unwrap();
    junction(&path, &outside);
    assert!(broker
        .begin_text_read(&document.id, &document.registration_id, 2)
        .is_err());
    assert!(broker
        .restore_binding(&document.id, &canonical, "html")
        .is_err());
    assert_eq!(
        fs::read_to_string(outside.join("style.css")).unwrap(),
        "p { color: red; }"
    );
}

#[test]
fn sealed_pdf_ranges_are_exact_during_concurrent_reads_and_leaf_replacement() {
    let f = Fixture::new();
    let path = f.0.join("ranges.pdf");
    let size = 2 * 1024 * 1024;
    let bytes: Vec<u8> = (0..size)
        .map(|index| ((index * 17 + index / 509) % 251) as u8)
        .collect();
    fs::write(&path, &bytes).unwrap();
    let first = native_fs::identity(&fs::File::open(&path).unwrap()).unwrap();
    let broker = Broker::default();
    let document = broker.register_document(&path).unwrap();
    let lease = broker.begin(&document.id, 1).unwrap();
    let ready = Barrier::new(9);
    std::thread::scope(|threads| {
        for lane in 0..8 {
            let (broker, bytes, ready, token) = (&broker, &bytes, &ready, &lease.read_token);
            threads.spawn(move || {
                ready.wait();
                for index in (0..80).rev() {
                    let offset = (lane * 8179 + index * 23059) % (bytes.len() - 8192);
                    assert_eq!(
                        broker.read(token, offset as u64, 8192).unwrap(),
                        bytes[offset..offset + 8192]
                    );
                }
            });
        }
        let replacement = f.0.join("replacement.pdf");
        fs::write(&replacement, vec![b'n'; size]).unwrap();
        ready.wait();
        fs::rename(replacement, &path).unwrap();
    });
    let second = native_fs::identity(&fs::File::open(&path).unwrap()).unwrap();
    assert_ne!(first, second);
    let fresh = broker.begin(&document.id, 2).unwrap();
    assert_eq!(broker.read(&fresh.read_token, 1, 4).unwrap(), b"nnnn");
}
