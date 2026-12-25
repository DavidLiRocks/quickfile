use super::*;
use std::{
    collections::BTreeMap,
    fs,
    process::Command,
    sync::mpsc,
    time::{Duration, Instant},
};

struct Fixtures(PathBuf);
impl Fixtures {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("qf-list-search-test-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        Self(dir.canonicalize().unwrap())
    }

    fn write(&self, name: &str, bytes: impl AsRef<[u8]>) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }
}
impl Drop for Fixtures {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn register(broker: &Broker, path: &Path) -> Target {
    let registered = broker.register_document(path).unwrap();
    Target {
        document_id: registered.id,
        registration_id: Some(registered.registration_id),
    }
}

fn start(
    service: &SearchService,
    broker: &Broker,
    request_id: u64,
    terms: &[&str],
    targets: Vec<Target>,
) -> mpsc::Receiver<Envelope> {
    let (sender, receiver) = mpsc::channel();
    service
        .start(
            broker.clone(),
            SearchRequest {
                request_id,
                terms: terms.iter().map(|term| (*term).into()).collect(),
                targets,
                target_count: None,
            },
            Box::new(move |event| sender.send(event).is_ok()),
        )
        .unwrap();
    receiver
}

fn collect(receiver: &mpsc::Receiver<Envelope>) -> BTreeMap<String, Outcome> {
    let mut found = BTreeMap::new();
    let mut sequence = 0;
    loop {
        let envelope = receiver.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(envelope.seq, sequence + 1);
        sequence = envelope.seq;
        match envelope.event {
            Event::Results { rows } => {
                for row in rows {
                    assert!(found.insert(row.document_id, row.outcome).is_none());
                }
            }
            Event::Finished => return found,
            Event::TextFinished => {}
            other => panic!("unexpected event {other:?}"),
        }
    }
}

#[test]
fn later_targets_finish_text_while_an_early_pdf_holds_the_only_lease() {
    let dir = Fixtures::new();
    let broker = Broker::default();
    let service = SearchService::default();
    let pdf = register(&broker, &dir.write("early.pdf", "%PDF-1.7 early"));
    let next_pdf = register(&broker, &dir.write("next.pdf", "%PDF-1.7 next"));
    let tail = register(&broker, &dir.write("tail.txt", "the needle is saved here"));
    let mut first = vec![pdf.clone(), next_pdf.clone()];
    first.extend((2..TARGETS_PER_BATCH).map(|id| Target {
        document_id: format!("absent-{id}"),
        registration_id: None,
    }));

    let request_id = 1;
    let (sender, receiver) = mpsc::channel();
    service
        .start(
            broker.clone(),
            SearchRequest {
                request_id,
                terms: vec!["needle".into()],
                targets: first,
                target_count: Some(TARGETS_PER_BATCH + 1),
            },
            Box::new(move |event| sender.send(event).is_ok()),
        )
        .unwrap();

    let mut received = HashSet::new();
    let mut held = None;
    let mut tail_matched = false;
    loop {
        match receiver.recv_timeout(Duration::from_secs(3)).unwrap().event {
            Event::TargetsNeeded { offset } => {
                assert_eq!(offset, TARGETS_PER_BATCH);
                assert!(service
                    .append_targets(request_id + 1, offset, vec![tail.clone()])
                    .is_err());
                assert!(service
                    .append_targets(request_id, offset - 1, vec![tail.clone()])
                    .is_err());
                assert!(service.append_targets(request_id, offset, vec![]).is_err());
                service
                    .append_targets(request_id, offset, vec![tail.clone()])
                    .unwrap();
                assert!(service
                    .append_targets(request_id, offset, vec![tail.clone()])
                    .is_err());
            }
            Event::Results { rows } => {
                for row in rows {
                    assert!(received.insert(row.document_id.clone()));
                    if row.document_id == tail.document_id {
                        assert!(matches!(
                            row.outcome,
                            Outcome::Matched { source: "content" }
                        ));
                        tail_matched = true;
                    }
                }
            }
            Event::Pdf {
                document_id,
                lease_id,
                ..
            } => {
                assert_eq!(document_id, pdf.document_id);
                assert!(held.replace(lease_id).is_none());
            }
            Event::TextFinished => {
                assert!(tail_matched);
                break;
            }
            Event::Finished => panic!("query finished before the held PDF"),
        }
    }
    let held = held.unwrap_or_else(|| {
        match receiver.recv_timeout(Duration::from_secs(3)).unwrap().event {
            Event::Pdf {
                document_id,
                lease_id,
                ..
            } => {
                assert_eq!(document_id, pdf.document_id);
                lease_id
            }
            other => panic!("expected first PDF lease, got {other:?}"),
        }
    });
    assert_eq!(
        service.read_pdf(&broker, request_id, &held, 0, 8).unwrap(),
        b"%PDF-1.7"
    );
    assert!(matches!(
        service.finish_pdf(&broker, request_id, &held, Finish::Complete),
        Ok(Push::Accepted)
    ));

    loop {
        match receiver.recv_timeout(Duration::from_secs(3)).unwrap().event {
            Event::Pdf {
                document_id,
                lease_id,
                ..
            } => {
                assert_eq!(document_id, next_pdf.document_id);
                assert!(service.read_pdf(&broker, request_id, &held, 0, 8).is_err());
                assert!(matches!(
                    service.finish_pdf(&broker, request_id, &lease_id, Finish::Complete),
                    Ok(Push::Accepted)
                ));
            }
            Event::Results { rows } => {
                for row in rows {
                    assert!(received.insert(row.document_id.clone()));
                    assert!(matches!(row.outcome, Outcome::Unmatched));
                }
            }
            Event::Finished => break,
            other => panic!("unexpected event {other:?}"),
        }
    }
    assert_eq!(received.len(), TARGETS_PER_BATCH + 1);
}

#[test]
fn cancels_a_pending_target_request_and_rejects_its_late_batch() {
    let service = SearchService::default();
    let broker = Broker::default();
    let targets = (0..TARGETS_PER_BATCH)
        .map(|id| Target {
            document_id: id.to_string(),
            registration_id: None,
        })
        .collect();
    let (sender, receiver) = mpsc::channel();
    service
        .start(
            broker.clone(),
            SearchRequest {
                request_id: 1,
                terms: vec!["needle".into()],
                targets,
                target_count: Some(TARGETS_PER_BATCH + 1),
            },
            Box::new(move |event| sender.send(event).is_ok()),
        )
        .unwrap();
    while !matches!(
        receiver.recv_timeout(Duration::from_secs(3)).unwrap().event,
        Event::TargetsNeeded { .. }
    ) {}
    service.cancel(Some(1));
    assert!(service
        .append_targets(
            1,
            TARGETS_PER_BATCH,
            vec![Target {
                document_id: "late".into(),
                registration_id: None,
            }]
        )
        .is_err());
    assert!(matches!(
        receiver.recv_timeout(Duration::from_secs(1)),
        Err(mpsc::RecvTimeoutError::Disconnected)
    ));
    assert!(collect(&start(&service, &broker, 2, &["next"], vec![])).is_empty());
}

#[test]
fn searches_only_current_broker_bindings_with_saved_source_and_literal_words() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let dir = Fixtures::new();
    let broker = Broker::default();
    let data: Vec<(&str, Vec<u8>, &str)> = vec![
        ("Quarter\n季度.md", b"gone".to_vec(), "path"),
        ("gone.txt", b"gone".to_vec(), "incomplete"),
        ("source.html", b"<!-- hidden BUDGET -->".to_vec(), "content"),
        ("draft.js", b"// -DRAFT".to_vec(), "content"),
        ("punctuation.md", b"a.b\n# markdown".to_vec(), "content"),
        ("similar.md", b"aXb\nnot a match".to_vec(), "unmatched"),
        ("empty.txt", vec![], "unmatched"),
        ("bom.txt", b"\xef\xbb\xbfBUDGET".to_vec(), "content"),
        ("unicode.txt", "RÉSUMÉ".as_bytes().to_vec(), "content"),
        ("unknown-encoding.txt", vec![255, 254], "incomplete"),
        (
            "overlimit.txt",
            vec![b'x'; 5 * 1024 * 1024 + 1],
            "incomplete",
        ),
        ("overlines.txt", b"line\r".repeat(50_000), "incomplete"),
        (
            "long.txt",
            format!("{}a.b", "x".repeat(900_000)).into_bytes(),
            "content",
        ),
        ("refused.txt", b"budget".to_vec(), "incomplete"),
        ("replaced.md", b"once registered".to_vec(), "content"),
        ("substitute.md", b"once registered".to_vec(), "incomplete"),
    ];
    let mut expected = Vec::new();
    let mut targets = Vec::new();
    let neighbor = dir.write("neighbor.md", "a.b");
    let out_of_scope = register(&broker, &dir.write("registered-neighbor.md", "a.b"));
    for (name, bytes, outcome) in data {
        let path = if name == "overlimit.txt" {
            dir.write(name, "initially small")
        } else {
            dir.write(name, &bytes)
        };
        let mut target = register(&broker, &path);
        match name {
            "overlimit.txt" => fs::write(path, bytes).unwrap(),
            "gone.txt" => fs::remove_file(path).unwrap(),
            "Quarter\n季度.md" => {
                broker.release_owned(&target.document_id, target.registration_id.as_deref());
                fs::remove_file(&path).unwrap();
                broker
                    .reserve_missing(&target.document_id, &path, "markdown")
                    .unwrap();
                target.registration_id = None;
            }
            "refused.txt" if unsafe { libc::geteuid() } != 0 => {
                fs::set_permissions(path, fs::Permissions::from_mode(0)).unwrap();
            }
            "refused.txt" => continue,
            "replaced.md" => fs::rename(dir.write("temporary.md", "budget"), path).unwrap(),
            "substitute.md" => {
                fs::remove_file(&path).unwrap();
                symlink(&neighbor, path).unwrap();
            }
            _ => {}
        }
        expected.push((target.document_id.clone(), outcome));
        targets.push(target);
    }
    let stale = register(&broker, &dir.write("budget-stale.md", "budget"));
    targets.push(Target {
        registration_id: Some(Uuid::new_v4().to_string()),
        ..stale.clone()
    });
    expected.push((stale.document_id, "incomplete"));
    let service = SearchService::default();
    let results = collect(&start(
        &service,
        &broker,
        1,
        &["季度", "budget", "a.b", "-draft", "résumé"],
        targets,
    ));
    assert_eq!(results.len(), expected.len());
    assert!(!results.contains_key(&out_of_scope.document_id));
    for (id, expected) in expected {
        let actual = match &results[&id] {
            Outcome::Matched { source } => *source,
            Outcome::Incomplete { .. } => "incomplete",
            Outcome::Unmatched => "unmatched",
        };
        assert_eq!(actual, expected);
    }
}

#[test]
fn pdf_lease_and_process_are_reaped_on_cancel_and_outcomes_stay_independent() {
    let dir = Fixtures::new();
    let broker = Broker::default();
    let pdf = register(&broker, &dir.write("01.pdf", "%PDF-1.7\nsynthetic bytes"));
    let another = register(&broker, &dir.write("02.pdf", "%PDF-1.7\nother bytes"));
    let text = register(&broker, &dir.write("source.txt", "saved NEEDLE"));
    let service = SearchService::default();
    let jobs = vec![pdf.clone(), another.clone(), text.clone()];
    let receiver = start(&service, &broker, 10, &["needle"], jobs.clone());
    let lease_id = loop {
        if let Event::Pdf { lease_id, .. } =
            receiver.recv_timeout(Duration::from_secs(5)).unwrap().event
        {
            break lease_id;
        }
    };

    assert_eq!(
        service.read_pdf(&broker, 10, &lease_id, 0, 8).unwrap(),
        b"%PDF-1.7"
    );
    assert!(service.read_pdf(&broker, 11, &lease_id, 0, 8).is_err());
    let cancelled_at = Instant::now();
    service.cancel(Some(10));
    assert!(service.read_pdf(&broker, 10, &lease_id, 0, 8).is_err());
    while receiver.recv_timeout(Duration::from_secs(1)).is_ok() {}
    assert!(cancelled_at.elapsed() < Duration::from_millis(500));
    assert!(service.read_pdf(&broker, 10, &lease_id, 0, 8).is_err());
    assert!(service
        .finish_pdf(&broker, 10, &lease_id, Finish::Complete)
        .is_err());

    let receiver = start(&service, &broker, 11, &["needle"], jobs);
    let mut known = BTreeMap::new();
    loop {
        match receiver
            .recv_timeout(Duration::from_secs(10))
            .unwrap()
            .event
        {
            Event::Pdf {
                document_id,
                lease_id,
                ..
            } => {
                if document_id == pdf.document_id {
                    service
                        .push_pdf(&broker, 11, &lease_id, "two lines\nNEEDLE\n".into())
                        .unwrap();
                }
                loop {
                    match service.finish_pdf(&broker, 11, &lease_id, Finish::Complete) {
                        Ok(Push::Busy) => thread::sleep(Duration::from_millis(1)),
                        Ok(Push::Accepted) | Err(_) => break,
                    }
                }
            }
            Event::Results { rows } => {
                known.extend(rows.into_iter().map(|row| (row.document_id, row.outcome)))
            }
            Event::TextFinished => {}
            Event::Finished => break,
            Event::TargetsNeeded { .. } => unreachable!("single target batch"),
        }
    }
    assert!(matches!(
        known[&pdf.document_id],
        Outcome::Matched { source: "content" }
    ));
    assert!(matches!(
        known[&text.document_id],
        Outcome::Matched { source: "content" }
    ));
    assert!(matches!(known[&another.document_id], Outcome::Unmatched));
}

#[test]
fn replacing_a_held_pdf_keeps_only_the_latest_pending_search() {
    let dir = Fixtures::new();
    let broker = Broker::default();
    let pdf = register(&broker, &dir.write("held.pdf", "%PDF-1.7\nfixture"));
    let text = register(&broker, &dir.write("current.txt", "current result"));
    let service = SearchService::default();
    let (events, receiver) = mpsc::channel();
    let (release, held) = mpsc::channel();
    // Hold delivery after lease creation so both replacements enter the queue
    // before the old worker can drain. No filesystem timing assumptions.
    service
        .start(
            broker.clone(),
            SearchRequest {
                request_id: 1,
                terms: vec!["absent".into()],
                targets: vec![pdf],
                target_count: None,
            },
            Box::new(move |event| {
                let pause = matches!(event.event, Event::Pdf { .. });
                events.send(event).is_ok()
                    && (!pause || held.recv_timeout(Duration::from_secs(5)).is_ok())
            }),
        )
        .unwrap();
    let lease_id = loop {
        if let Event::Pdf { lease_id, .. } =
            receiver.recv_timeout(Duration::from_secs(5)).unwrap().event
        {
            break lease_id;
        }
    };
    let lease = service.find_pdf(&broker, 1, &lease_id).unwrap().1;
    assert!(lease.snapshot_bytes() > 0);
    let obsolete = start(&service, &broker, 2, &["obsolete"], vec![text.clone()]);
    let current = start(&service, &broker, 3, &["result"], vec![text.clone()]);
    service.cancel(Some(2));
    assert!(service.read_pdf(&broker, 1, &lease_id, 0, 1).is_err());
    assert!(matches!(
        obsolete.try_recv(),
        Err(mpsc::TryRecvError::Disconnected)
    ));
    release.send(()).unwrap();
    let results = collect(&current);
    assert_eq!(results.len(), 1);
    assert!(matches!(
        results[&text.document_id],
        Outcome::Matched { source: "content" }
    ));
    assert_eq!(lease.snapshot_bytes(), 0);
    assert!(matches!(
        receiver.try_recv(),
        Err(mpsc::TryRecvError::Disconnected)
    ));
}

#[test]
fn validates_terms_for_unicode_whitespace_nul_and_utf16_length() {
    let valid = |term: &str| {
        SearchRequest {
            request_id: 1,
            terms: vec![term.into()],
            targets: Vec::new(),
            target_count: None,
        }
        .valid()
    };
    assert!(valid("-draft"));
    assert!(valid("季度"));
    for bad in [
        "",
        "line\nterm",
        "left\u{0085}right",
        "left\u{3000}right",
        "null\0term",
    ] {
        assert!(!valid(bad));
    }
    assert!(valid(&"𐐀".repeat(512)));
    assert!(!valid(&"𐐀".repeat(513)));
}

#[test]
#[ignore = "synthetic 1,000-file performance probe, run explicitly"]
fn text_scale_probe_matches_the_per_file_reference() {
    let dir = Fixtures::new();
    let broker = Broker::default();
    let mut paths = Vec::new();
    let mut targets = Vec::new();
    let fill = "ordinary source for this fixture\n".repeat(496);
    for id in 0..1000 {
        let mut content = fill.clone();
        if id == 999 {
            content.push_str("tail-only\n");
        }
        if id % 10 == 0 {
            content.push_str("季度 SPARSE\n");
        }
        content.push_str(&"dense text DENSE\n".repeat(5));
        let name = format!(
            "input-{id:04}{}.txt",
            if id == 0 { "-path-only" } else { "" }
        );
        let path = dir.write(&name, content);
        targets.push(register(&broker, &path));
        paths.push(path);
    }
    let service = SearchService::default();
    let mut request = 0;
    for (name, terms) in [
        ("zero", vec!["missing-needle"]),
        ("sparse", vec!["path-only", "季度", "sparse"]),
        ("tail", vec!["tail-only"]),
        ("dense", vec!["DENSE"]),
    ] {
        let baseline: HashSet<_> = paths
            .iter()
            .zip(&targets)
            .filter_map(|(path, target)| {
                let mut command = Command::new("/usr/bin/grep");
                command
                    .env_clear()
                    .env("LC_ALL", "en_US.UTF-8")
                    .args(["-a", "-q", "-F", "-i"]);
                for term in &terms {
                    command.args(["-e", term]);
                }
                let code = command.arg(path).status().unwrap().code().unwrap();
                assert!(code == 0 || code == 1);
                let path_match = grep::single(
                    &terms.iter().map(|word| (*word).into()).collect::<Vec<_>>(),
                    path.as_os_str().as_encoded_bytes(),
                    &AtomicBool::new(false),
                )
                .unwrap();
                (code == 0 || path_match).then_some(target.document_id.clone())
            })
            .collect();
        let mut path_times = Vec::new();
        let mut first_times = Vec::new();
        let mut total_times = Vec::new();
        for _ in 0..20 {
            request += 1;
            let now = Instant::now();
            let receiver = start(&service, &broker, request, &terms, targets.clone());
            let (mut first_path, mut first_content) = (None, None);
            let mut matched = HashSet::new();
            let mut visited = HashSet::new();
            loop {
                match receiver
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap()
                    .event
                {
                    Event::Results { rows } => {
                        for row in rows {
                            assert!(visited.insert(row.document_id.clone()));
                            if let Outcome::Matched { source } = row.outcome {
                                (if source == "path" {
                                    &mut first_path
                                } else {
                                    &mut first_content
                                })
                                .get_or_insert_with(|| now.elapsed());
                                matched.insert(row.document_id);
                            } else {
                                assert!(matches!(row.outcome, Outcome::Unmatched));
                            }
                        }
                    }
                    Event::TextFinished => {}
                    Event::Finished => break,
                    _ => unreachable!(),
                }
            }
            assert_eq!(visited.len(), 1000);
            assert_eq!(matched, baseline);
            path_times.extend(first_path);
            first_times.extend(first_content);
            total_times.push(now.elapsed());
        }
        assert!(grep::process_counts().1 <= 2);
        eprintln!(
            "{name}: {} matches, path {}, first content {}, total {}",
            baseline.len(),
            summary(&mut path_times),
            summary(&mut first_times),
            summary(&mut total_times)
        );
    }
}

#[test]
#[ignore = "standalone cancellation and FD probe, run without parallel tests"]
fn repeated_cancel_probe_reaps_grep_snapshot_and_descriptors() {
    let dir = Fixtures::new();
    let broker = Broker::default();
    let service = SearchService::default();
    let mut pdf_bytes = b"%PDF-1.7\n".to_vec();
    pdf_bytes.resize(4 * 1024 * 1024, b' ');
    let pdf = register(&broker, &dir.write("range.pdf", &pdf_bytes));
    let fds = || {
        (0..4096)
            .filter(|fd| unsafe { libc::fcntl(*fd, libc::F_GETFD) } != -1)
            .count()
    };
    let before = fds();
    let mut peak = before;
    let mut samples = Vec::new();
    for request in 1..=20 {
        let results = start(
            &service,
            &broker,
            request,
            &["nativereap-not-in-path"],
            vec![pdf.clone()],
        );
        let lease_id = loop {
            if let Event::Pdf { lease_id, .. } =
                results.recv_timeout(Duration::from_secs(2)).unwrap().event
            {
                break lease_id;
            }
        };
        let lease = service.find_pdf(&broker, request, &lease_id).unwrap().1;
        assert_eq!(lease.snapshot_bytes(), pdf_bytes.len() as u64);
        assert_eq!(grep::process_counts().0, 1);
        assert_eq!(
            service
                .read_pdf(&broker, request, &lease_id, 0, MAX_RANGE)
                .unwrap()
                .len() as u64,
            MAX_RANGE
        );
        peak = peak.max(fds());
        let start = Instant::now();
        service.cancel(Some(request));
        assert!(results.recv_timeout(Duration::from_millis(500)).is_err());
        assert_eq!(lease.snapshot_bytes(), 0);
        assert_eq!(grep::process_counts().0, 0);
        samples.push(start.elapsed());
        assert_eq!(fds(), before);
    }
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    assert_eq!(
        unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) },
        0
    );
    let usage = unsafe { usage.assume_init() };
    eprintln!("cancel: {}, FD baseline/peak/final {before}/{peak}/{}, grep peak {}, maxRSS {} bytes, snapshot peak {} bytes",
        summary(&mut samples), fds(), grep::process_counts().1, usage.ru_maxrss, pdf_bytes.len());
}

fn summary(samples: &mut [Duration]) -> String {
    samples.sort();
    if samples.is_empty() {
        return "n/a".into();
    }
    let ms = |i: usize| samples[i].as_secs_f64() * 1000.0;
    format!(
        "{:.1}/{:.1}/{:.1} ms (median/P95/max)",
        (ms(9) + ms(10)) / 2.0,
        ms(18),
        ms(19)
    )
}
