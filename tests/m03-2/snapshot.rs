//! Production immutable backing, real capability reads and deterministic writes.
use crate::immutable_snapshot::*;
use cap_std::{ambient_authority, fs::Dir};
use std::{
    fs::{self, File, FileTimes},
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
struct Fixture {
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = PathBuf::from(std::env::var_os("QF_M03_2_FS_ROOT").unwrap())
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        Self {
            root: root.canonicalize().unwrap(),
        }
    }
    fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.root.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }
    fn source(&self, path: &Path, kind: SnapshotKind) -> AuthorizedSnapshotSource {
        AuthorizedSnapshotSource::from_authorized_parent(
            Dir::open_ambient_dir(path.parent().unwrap(), ambient_authority()).unwrap(),
            path.parent().unwrap().to_owned(),
            path.file_name().unwrap().to_owned(),
            kind,
        )
        .unwrap()
    }
    fn storage(&self) -> ImmutableSnapshotStorage {
        ImmutableSnapshotStorage::create_in(
            Dir::open_ambient_dir(&self.root, ambient_authority()).unwrap(),
            MAX_BACKING_BYTES,
            MAX_BACKINGS,
        )
        .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn code<T>(result: Result<T, SnapshotError>) -> &'static str {
    match result {
        Err(error) => error.0,
        Ok(_) => panic!("expected rejection"),
    }
}
fn cancelled() -> AtomicBool {
    AtomicBool::new(false)
}

#[test]
fn full_100mib_pdf_backing_never_mixes_ranges_after_same_size_restored_mtime_write() {
    let f = Fixture::new();
    let path = f.file("large.pdf", b"");
    let mut disk = File::options().read(true).write(true).open(&path).unwrap();
    disk.set_len(MAX_PDF).unwrap();
    disk.write_all(b"OLD1").unwrap();
    disk.seek(SeekFrom::Start(MAX_PDF - 4)).unwrap();
    disk.write_all(b"OLD2").unwrap();
    let before = disk.metadata().unwrap().modified().unwrap();
    let source = f.source(&path, SnapshotKind::Pdf);
    let storage = f.storage();
    let old = storage.capture(&source, &cancelled()).unwrap();
    disk.seek(SeekFrom::Start(0)).unwrap();
    disk.write_all(b"NEW1").unwrap();
    disk.seek(SeekFrom::Start(MAX_PDF - 4)).unwrap();
    disk.write_all(b"NEW2").unwrap();
    disk.set_times(FileTimes::new().set_modified(before))
        .unwrap();
    assert_eq!(disk.metadata().unwrap().modified().unwrap(), before);
    assert_eq!(old.read_range(0, 4).unwrap(), b"OLD1");
    assert_eq!(old.read_range(MAX_PDF - 4, 4).unwrap(), b"OLD2");
    assert_eq!(code(old.revalidate(&source, &cancelled())), "PROBE_STALE");
    let new = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(new.read_range(0, 4).unwrap(), b"NEW1");
    assert_eq!(new.read_range(MAX_PDF - 4, 4).unwrap(), b"NEW2");
    assert_ne!(old.version().sha256, new.version().sha256);
    assert_eq!(storage.usage().unwrap(), (MAX_BACKING_BYTES, 2));
    assert_eq!(code(storage.capture(&source, &cancelled())), "PROBE_LIMIT");
    drop(old);
    assert_eq!(storage.usage().unwrap(), (MAX_PDF, 1));
    drop(new);
    assert_eq!(storage.usage().unwrap(), (0, 0));
    println!("full-pdf-bytes={MAX_PDF} live-backing-budget={MAX_BACKING_BYTES} scratch={CHUNK}");
}

#[test]
fn text_snapshot_digest_matches_the_disk_baseline_across_a_chunk_boundary() {
    use sha2::{Digest, Sha256};

    let f = Fixture::new();
    let mut bytes = vec![b'a'; CHUNK - 1];
    bytes.extend_from_slice("末\r\n".as_bytes());
    let path = f.file("active.md", &bytes);
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    let old = storage.capture(&source, &cancelled()).unwrap();
    // Normal opens and saves hash the original bytes, including line endings.
    assert_eq!(old.version().sha256, format!("{:x}", Sha256::digest(&bytes)));
    old.revalidate(&source, &cancelled()).unwrap();

    bytes[0] = b'b';
    fs::write(&path, &bytes).unwrap();
    assert_eq!(code(old.revalidate(&source, &cancelled())), "PROBE_STALE");
    let new = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(new.version().sha256, format!("{:x}", Sha256::digest(&bytes)));
    assert_ne!(old.version().sha256, new.version().sha256);
    assert_eq!(old.read_range(0, 1).unwrap(), b"a");
    assert_eq!(new.read_range(0, 1).unwrap(), b"b");
}

#[test]
fn in_place_mutation_during_copy_or_verification_rejects_and_releases_backing() {
    for phase in [CapturePhase::Copy, CapturePhase::Verify] {
        let f = Fixture::new();
        let path = f.file("mutate.txt", &vec![b'a'; CHUNK * 2]);
        let original_time = fs::metadata(&path).unwrap().modified().unwrap();
        let source = f.source(&path, SnapshotKind::Text);
        let storage = f.storage();
        let mut wrote = false;
        let result = storage.capture_with_hook(&source, &cancelled(), |at, _| {
            if at == phase && !wrote {
                wrote = true;
                let mut file = File::options().write(true).open(&path).unwrap();
                file.write_all(b"b").unwrap();
                file.set_times(FileTimes::new().set_modified(original_time))
                    .unwrap();
            }
        });
        assert_eq!(code(result), "FILE_CHANGED");
        assert!(wrote);
        assert_eq!(storage.usage().unwrap(), (0, 0));
    }
}

#[test]
fn rename_replacement_during_capture_is_not_published_as_authorized_old_identity() {
    let f = Fixture::new();
    let path = f.file("active.txt", &vec![b'a'; CHUNK * 2]);
    let replacement = f.file("new.tmp", &vec![b'b'; CHUNK * 2]);
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    let mut replaced = false;
    let result = storage.capture_with_hook(&source, &cancelled(), |phase, _| {
        if phase == CapturePhase::Copy && !replaced {
            fs::rename(&replacement, &path).unwrap();
            replaced = true;
        }
    });
    assert_eq!(code(result), "FILE_CHANGED");
    assert_eq!(storage.usage().unwrap(), (0, 0));
}

#[test]
fn cancellation_mid_read_releases_all_reserved_bytes_and_fds() {
    let f = Fixture::new();
    let path = f.file("active.txt", &vec![b'a'; CHUNK * 2]);
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    let stop = cancelled();
    let result =
        storage.capture_with_hook(&source, &stop, |_, _| stop.store(true, Ordering::Release));
    assert_eq!(code(result), "CANCELLED");
    assert_eq!(storage.usage().unwrap(), (0, 0));
}

#[test]
fn text_validation_handles_empty_chunked_utf8_crlf_controls_and_limits() {
    let f = Fixture::new();
    let path = f.file("text.txt", b"");
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    let empty = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(empty.byte_length(), 0);
    drop(empty);
    let mut utf8 = vec![b'a'; CHUNK - 1];
    utf8.extend_from_slice("🧪\r\n尾".as_bytes());
    fs::write(&path, &utf8).unwrap();
    let snapshot = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(
        snapshot.read_range(CHUNK as u64 - 1, 4).unwrap(),
        "🧪".as_bytes()
    );
    drop(snapshot);
    for (bytes, expected) in [
        (vec![0xff], "INVALID_UTF8"),
        (vec![0xf0, 0x9f], "INVALID_UTF8"),
        (b"a\0b".to_vec(), "BINARY_TEXT"),
        ("\u{85}".as_bytes().to_vec(), "BINARY_TEXT"),
        (vec![b'\n'; 50_000], "LINE_LIMIT"),
    ] {
        fs::write(&path, bytes).unwrap();
        assert_eq!(code(storage.capture(&source, &cancelled())), expected);
        assert_eq!(storage.usage().unwrap(), (0, 0));
    }
    fs::write(&path, vec![b'\n'; 49_999]).unwrap();
    drop(storage.capture(&source, &cancelled()).unwrap());
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(MAX_TEXT + 1)
        .unwrap();
    assert_eq!(
        code(storage.capture(&source, &cancelled())),
        "FILE_TOO_LARGE"
    );
}

#[test]
fn removed_authorized_source_reports_file_missing() {
    let f = Fixture::new();
    let path = f.file("target.txt", b"allowed");
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    fs::remove_file(&path).unwrap();
    assert_eq!(code(storage.capture(&source, &cancelled())), "FILE_MISSING");
}

#[test]
#[cfg(unix)]
fn symlink_directory_permission_and_changed_parent_never_produce_snapshot() {
    let f = Fixture::new();
    let outside = Fixture::new();
    let secret = outside.file("secret.txt", b"private");
    let path = f.file("target.txt", b"allowed");
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(secret, &path).unwrap();
    assert_eq!(
        code(storage.capture(&source, &cancelled())),
        "FILE_FORBIDDEN"
    );
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(storage.capture(&source, &cancelled()).is_err());
    fs::remove_dir(&path).unwrap();
    fs::write(&path, b"allowed").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o0)).unwrap();
    assert_eq!(
        code(storage.capture(&source, &cancelled())),
        "FILE_FORBIDDEN"
    );
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    let moved = outside.root.join("moved");
    fs::rename(&f.root, &moved).unwrap();
    fs::create_dir(&f.root).unwrap();
    fs::write(f.root.join("target.txt"), b"other parent").unwrap();
    assert_eq!(
        code(storage.capture(&source, &cancelled())),
        "FILE_REPLACED"
    );
    assert_eq!(storage.usage().unwrap(), (0, 0));
    fs::remove_dir_all(&f.root).unwrap();
    fs::rename(moved, &f.root).unwrap();
}

#[test]
fn empty_candidates_use_slots_ranges_are_bounded_and_private_names_hold_no_body() {
    let f = Fixture::new();
    let path = f.file("empty.pdf", b"");
    let source = f.source(&path, SnapshotKind::Pdf);
    let storage = f.storage();
    let first = storage.capture(&source, &cancelled()).unwrap();
    let second = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(storage.usage().unwrap(), (0, 2));
    assert_eq!(code(storage.capture(&source, &cancelled())), "PROBE_LIMIT");
    assert_eq!(code(first.read_range(0, 0)), "RANGE_INVALID");
    assert_eq!(code(first.read_range(u64::MAX, 1)), "RANGE_INVALID");
    assert_eq!(code(first.read_range(0, CHUNK as u64 + 1)), "RANGE_INVALID");
    let private = fs::read_dir(&f.root)
        .unwrap()
        .map(|x| x.unwrap().path())
        .find(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("qf-snapshot-")
        })
        .unwrap();
    #[cfg(unix)]
    assert_eq!(
        fs::metadata(&private).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(fs::read_dir(&private).unwrap().count(), 0);
    drop(storage);
    assert!(private.exists());
    drop(first);
    drop(second);
    assert!(!private.exists());
}

#[test]
fn unchanged_bytes_with_new_inode_still_have_distinct_snapshot_identity() {
    let f = Fixture::new();
    let path = f.file("active.txt", b"same bytes");
    let source = f.source(&path, SnapshotKind::Text);
    let storage = f.storage();
    let old = storage.capture(&source, &cancelled()).unwrap();
    let replacement = f.file("replacement", b"same bytes");
    fs::rename(replacement, &path).unwrap();
    let next = storage.capture(&source, &cancelled()).unwrap();
    assert_eq!(old.version().sha256, next.version().sha256);
    assert_ne!(old.version().file.identity, next.version().file.identity);
}
