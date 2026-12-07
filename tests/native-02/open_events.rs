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
    let original = std::path::Path::new("/tmp/中文 %25 😀.md");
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
    ] {
        assert!(
            local_file_url(&url::Url::parse(input).unwrap()).is_err(),
            "{input}"
        );
    }
}
#[test]
fn system_document_events_ignore_web_urls_with_html_extensions() {
    let urls = [
        "https://example.com/index.html",
        "file:///tmp/example.htm",
        "http://example.com/index.htm",
        "file://example.com/tmp/example.html",
        "file:///tmp/%E4%B8%AD%E6%96%87.HTML",
    ]
    .map(|value| url::Url::parse(value).unwrap());
    assert!(system_document_urls(&urls[..1]).next().is_none());
    assert_eq!(
        system_document_urls(&urls).collect::<Vec<_>>(),
        [
            Ok(PathBuf::from("/tmp/example.htm")),
            Err("OPEN_URL_REJECTED".into()),
            Ok(PathBuf::from("/tmp/中文.HTML")),
        ],
    );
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
