use super::*;
#[test]
fn queue_is_ordered_replayable_acknowledged_and_bounded() {
    let q = OpenEventQueue::default();
    let broker = Broker::default();
    let a = q.reserve("system", 2).unwrap();
    let b = q.reserve("drop", 1).unwrap();
    q.complete(&b, RegistrationBatch::default()).unwrap();
    assert!(q.list().unwrap().events.is_empty());
    q.complete(&a, RegistrationBatch::default()).unwrap();
    assert_eq!(
        q.list()
            .unwrap()
            .events
            .iter()
            .map(|e| &e.event_id)
            .collect::<Vec<_>>(),
        [&a, &b]
    );
    assert_eq!(q.list().unwrap().events.len(), 2);
    assert!(q.ack(&broker, &b, true).is_err());
    q.ack(&broker, &a, true).unwrap();
    q.ack(&broker, &a, true).unwrap();
    q.ack(&broker, &b, true).unwrap();
    for _ in 0..128 {
        q.reserve("system", 1).unwrap();
    }
    assert_eq!(q.reserve("system", 1).unwrap_err(), "OPEN_QUEUE_LIMIT");
    assert_eq!(
        OpenEventQueue::default()
            .reserve("system", 257)
            .unwrap_err(),
        "OPEN_QUEUE_LIMIT"
    );
    assert_eq!(q.list().unwrap().failures, ["OPEN_QUEUE_LIMIT"]);
}
#[test]
fn url_decodes_once_and_rejects_nonlocal_inputs() {
    #[cfg(unix)]
    let original = std::path::Path::new("/tmp/中文 %25 😀.md");
    #[cfg(windows)]
    let original = std::path::Path::new(r"C:\Temp\中文 %25 😀.md");
    assert_eq!(
        local_file_url(&url::Url::from_file_path(original).unwrap()).unwrap(),
        original
    );
    for input in [
        "https://example.com/x.md",
        "file://evil.invalid/tmp/x.md",
        "file:///tmp/x.md?x=1",
        "file:///tmp/x.md#x",
        "file:///tmp/%00.md",
        "file:///C:/Temp/x.md?x=1",
        "file:///C:/Temp/x.md#x",
        "file:///C:/Temp/%00.md",
    ] {
        assert!(
            local_file_url(&url::Url::parse(input).unwrap()).is_err(),
            "{input}"
        );
    }
}

#[test]
fn explicit_document_paths_accept_local_input_and_reject_invalid_targets() {
    struct TempRoot(PathBuf);
    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = TempRoot(std::env::temp_dir().join(format!("quickfile-open-path-{}", Uuid::new_v4())));
    std::fs::create_dir(&root.0).unwrap();
    let filename = if cfg!(windows) { "中文 %25 #.md" } else { "中文 %25 #?.md" };
    let path = root.0.join(filename);
    std::fs::write(&path, b"document").unwrap();
    let canonical = path.canonicalize().unwrap();
    let url = url::Url::from_file_path(&path).unwrap();
    assert_eq!(document_path(path.to_str().unwrap()).unwrap(), canonical);
    assert_eq!(document_path(url.as_str()).unwrap(), canonical);
    let localhost = url.as_str().replacen("file://", "FILE://localhost", 1);
    assert_eq!(document_path(&localhost).unwrap(), canonical);

    for input in [
        "",
        "relative/file.md",
        "~/file.md",
        "file:/tmp/file.md",
        "file://example.invalid/tmp/file.md",
        "file://localhost:99/tmp/file.md",
        "file://user@localhost/tmp/file.md",
        "file:///tmp/file.md?query",
        "file:///tmp/file.md#fragment",
        "file:///tmp/%00.md",
        "https://localhost/tmp/file.md",
        "/tmp/null\0.md",
    ] {
        assert_eq!(document_path(input).unwrap_err(), "OPEN_URL_REJECTED", "{input:?}");
    }
    let missing = root.0.join("missing.md");
    assert_eq!(document_path(missing.to_str().unwrap()).unwrap_err(), "FILE_NOT_FOUND");
    let unsupported = root.0.join("file.bin");
    std::fs::write(&unsupported, b"document").unwrap();
    assert_eq!(document_path(unsupported.to_str().unwrap()).unwrap_err(), "FORMAT_INVALID");
    let directory = root.0.join("directory.md");
    std::fs::create_dir(&directory).unwrap();
    assert_eq!(document_path(directory.to_str().unwrap()).unwrap_err(), "FORMAT_INVALID");
    let oversized = root.0.join("oversized.md");
    std::fs::File::create(&oversized).unwrap().set_len(5 * 1024 * 1024 + 1).unwrap();
    assert_eq!(document_path(oversized.to_str().unwrap()).unwrap_err(), "FILE_TOO_LARGE");
}

#[test]
fn early_cold_event_waits_for_native_setup_and_ack_releases_only_its_owner() {
    let queue = OpenEventQueue::default();
    let event = queue.reserve("system", 1).unwrap();
    std::thread::scope(|scope| {
        let waiter = scope.spawn(|| queue.wait_ready());
        queue.mark_ready();
        waiter.join().unwrap().unwrap();
    });
    let root = std::env::temp_dir().join(format!("quickfile-open02-{}", Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("file.md");
    std::fs::write(&path, b"test").unwrap();
    let broker = Broker::default();
    let batch = OpenEventQueue::register_paths(
        &broker,
        &[path.clone(), path.clone(), root.join("bad.bin")],
    );
    assert_eq!(batch.successes.len(), 1);
    assert_eq!(batch.failures[0].input_index, 2);
    queue.complete(&event, batch).unwrap();
    let current = broker.register_document(&path).unwrap();
    queue.ack(&broker, &event, false).unwrap();
    assert!(broker
        .begin_text_read(&current.id, &current.registration_id, 1)
        .is_ok());
    drop(broker);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn invalid_system_url_is_retained_as_a_bounded_application_failure() {
    let queue = OpenEventQueue::default();
    for _ in 0..300 {
        queue.reject_input();
    }
    let pending = queue.list().unwrap();
    assert!(pending.events.is_empty());
    assert_eq!(pending.failures.len(), 128);
    assert!(pending
        .failures
        .iter()
        .all(|code| code == "OPEN_URL_REJECTED"));
}
