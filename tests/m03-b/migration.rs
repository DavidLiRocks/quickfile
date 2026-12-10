use super::*;
use crate::broker::Broker;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    process::{Command, Stdio},
    rc::Rc,
};

struct Sandbox {
    base: PathBuf,
    old: PathBuf,
    new: PathBuf,
    docs: PathBuf,
}
impl Sandbox {
    fn new() -> Self {
        let base =
            std::env::temp_dir().join(format!("quickfile-migration-test-{}", uuid::Uuid::new_v4()));
        let old = base.join("legacy");
        let new = base.join("current");
        let docs = base.join("documents");
        for p in [&old, &new, &docs] {
            fs::create_dir_all(p).unwrap();
        }
        fs::write(base.join("test-only-marker"), b"M03-B isolated fixture").unwrap();
        Self {
            base,
            old,
            new,
            docs,
        }
    }
    fn service(&self) -> Service {
        Service::open(self.new.clone(), Some(self.old.clone())).unwrap()
    }
    fn seed(&self) -> Value {
        let salt = vec![7; 32];
        fs::write(self.old.join(TARGETS[0]), &salt).unwrap();
        fs::write(
            self.old.join("session-v1.backup-existing.json"),
            b"original unique backup; preserve",
        )
        .unwrap();
        let broker = Broker::with_salt(salt);
        let mut docs = Vec::new();
        let mut ids = Vec::new();
        for (i, (name, kind)) in [
            ("Fast File report.md", "markdown"),
            ("ff-a-title.html", "html"),
            ("literal-ff-md.md", "markdown"),
            ("raw.txt", "text"),
            ("document.pdf", "pdf"),
        ]
        .into_iter()
        .enumerate()
        {
            let path = self.docs.join(name);
            fs::write(
                &path,
                if kind == "pdf" {
                    b"%PDF-1.7\nfixture".as_slice()
                } else {
                    b"# Fast File ff-md-heading-abc-0\nUser title and bytes must not be renamed\n"
                        .as_slice()
                },
            )
            .unwrap();
            let registered = broker.register_document(&path).unwrap();
            ids.push(registered.id.clone());
            let group = if i == 1 || i == 3 {
                "pinned"
            } else {
                "reading"
            };
            let preview = json!({"id":if i==0 {"ff-md-gap:ff-md-heading-abc-0:ff-md-paragraph-def-1"}else if i==2 {"ff-md-code-ab12-0-part-2"}else{"ff-md-heading-abc-0"},"ratio":0.3,"fallbackRatio":0.4});
            let view = if kind == "html" {
                json!({"kind":"html","mode":"split","wrap":true,"splitRatio":0.71,"codePreviewFormatting":false,"anchor":{"id":"ff-a-abc-1","ratio":0.25,"fallbackRatio":0.6}})
            } else if kind == "pdf" {
                json!({"kind":"pdf","page":3,"pageRatio":0.2,"zoom":{"mode":"fixed","value":1.5}})
            } else {
                json!({"kind":kind,"mode":"split","wrap":true,"codePreviewFormatting":false,"sourceLine":12,"sourceLineRatio":0.2,"sourceX":7.0,"preview":preview,"previewX":8.0,"driver":"preview","syncEnabled":false,"splitRatio":0.71})
            };
            docs.push(json!({"id":registered.id,"fileRef":registered.file_ref,"kind":kind,"language":null,"group":group,"addedAt":10+i,"addedSequence":i+1,"groupJoinedAt":20+i,"pinnedAt":if group=="pinned"{json!(30+i)}else{Value::Null},"pinOrder":if group=="pinned"{json!(i)}else{Value::Null},"lastActivatedAt":40+i,"lastActivatedOrder":i+1,"viewState":view}));
        }
        let snapshot:session::SessionSnapshot=serde_json::from_value(json!({"schemaVersion":2,"revision":1,"activeDocumentId":ids[0],"documents":docs,"order":{"pinnedIds":[ids[1],ids[3]],"readingIds":[ids[2],ids[4],ids[0]]},"layout":{"sidebarVisible":false,"outlineVisible":true,"sidebarWidth":310.0,"outlineWidth":270.0,"windowWidth":1180.0,"windowHeight":800.0}})).unwrap();
        let store = session::SessionStore::new(self.old.clone());
        store.restore(&broker).unwrap();
        store.save(&broker, snapshot).unwrap();
        serde_json::from_slice(&fs::read(self.old.join(TARGETS[1])).unwrap()).unwrap()
    }
    fn future_new(&self) {
        fs::write(self.new.join(TARGETS[0]), vec![9; 32]).unwrap();
        fs::write(
            self.new.join(TARGETS[1]),
            br#"{"schemaVersion":99,"preserve":"future session"}"#,
        )
        .unwrap();
        fs::write(
            self.new.join(TARGETS[2]),
            br#"{"schemaVersion":99,"preserve":"future settings"}"#,
        )
        .unwrap();
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}
fn tree(root: &Path) -> BTreeMap<String, String> {
    fn walk(root: &Path, at: &Path, out: &mut BTreeMap<String, String>) {
        for e in fs::read_dir(at).unwrap() {
            let p = e.unwrap().path();
            let m = fs::symlink_metadata(&p).unwrap();
            if m.is_dir() {
                walk(root, &p, out)
            } else if m.is_file() {
                let relative = p.strip_prefix(root).unwrap();
                if cfg!(windows) && relative == Path::new(".startup-v1.lock") {
                    out.insert(relative.to_string_lossy().into_owned(), format!("lock:{}", m.len()));
                } else {
                    out.insert(relative.to_string_lossy().into_owned(), sha(&fs::read(p).unwrap()));
                }
            }
        }
    }
    let mut result = BTreeMap::new();
    walk(root, root, &mut result);
    result
}
fn empty_bytes(revision: u64) -> Vec<u8> {
    let mut value = serde_json::to_value(session::SessionSnapshot::empty()).unwrap();
    value["revision"] = json!(revision);
    serde_json::to_vec(&value).unwrap()
}
fn fail_at(service: &mut Service, point: &str) {
    let target = point.to_owned();
    service.hook = Some(Box::new(move |label| {
        if label == target {
            Err(Issue::new("MIGRATION_INTERRUPTED", label, true))
        } else {
            Ok(())
        }
    }));
}
fn marker(root: &Path) -> Initialization {
    decode_initialization(&fs::read(root.join(INITIALIZATION)).unwrap()).unwrap()
}

#[test]
fn salt_identity_order_layout_modes_positions_and_authority_survive_and_tokens_are_reissued() {
    let f = Sandbox::new();
    let before = f.seed();
    let old = tree(&f.old);
    let documents = tree(&f.docs);
    let legacy_broker = Broker::with_salt(vec![7; 32]);
    let old_restore = serde_json::to_value(
        session::SessionStore::new(f.old.clone())
            .restore(&legacy_broker)
            .unwrap(),
    )
    .unwrap();
    let old_lease = legacy_broker
        .begin(
            old_restore["snapshot"]["documents"][0]["id"]
                .as_str()
                .unwrap(),
            1,
        )
        .unwrap();
    let mut service = f.service();
    let salt = service.prepare().unwrap();
    assert_eq!(salt, vec![7; 32]);
    let after: Value = serde_json::from_slice(&fs::read(f.new.join(TARGETS[1])).unwrap()).unwrap();
    for key in ["revision", "activeDocumentId", "order", "layout"] {
        assert_eq!(after[key], before[key], "{key}");
    }
    for (a, b) in after["documents"]
        .as_array()
        .unwrap()
        .iter()
        .zip(before["documents"].as_array().unwrap())
    {
        for key in [
            "id",
            "path",
            "kind",
            "group",
            "addedAt",
            "addedSequence",
            "groupJoinedAt",
            "pinnedAt",
            "pinOrder",
            "lastActivatedAt",
            "lastActivatedOrder",
        ] {
            assert_eq!(a[key], b[key], "{key}");
        }
    }
    assert_eq!(
        after["documents"][0]["viewState"]["preview"]["id"],
        "qf-md-gap:qf-md-heading-abc-0:qf-md-paragraph-def-1"
    );
    assert_eq!(
        after["documents"][1]["viewState"]["anchor"]["id"],
        "qf-a-abc-1"
    );
    assert_eq!(
        after["documents"][2]["viewState"]["preview"]["id"],
        "qf-md-code-ab12-0-part-2"
    );
    assert_eq!(
        after["documents"][3]["viewState"]["preview"]["id"],
        before["documents"][3]["viewState"]["preview"]["id"]
    );
    for doc in after["documents"].as_array().unwrap() {
        if doc["kind"] != "pdf" {
            assert_eq!(doc["viewState"]["mode"], "split");
            assert_eq!(doc["viewState"]["splitRatio"], 0.71);
        }
    }
    let defaults: Value =
        serde_json::from_slice(&fs::read(f.new.join(TARGETS[2])).unwrap()).unwrap();
    assert_eq!(
        defaults,
        json!({"schemaVersion":1,"revision":0,"theme":"auto","locale":"auto","split":{"mode":"minimum"}})
    );
    let new_broker = Broker::with_salt(salt);
    let restored = serde_json::to_value(
        session::SessionStore::new(f.new.clone())
            .restore(&new_broker)
            .unwrap(),
    )
    .unwrap();
    for (old, new) in old_restore["references"]
        .as_array()
        .unwrap()
        .iter()
        .zip(restored["references"].as_array().unwrap())
    {
        assert_eq!(old["id"], new["id"]);
        assert_ne!(old["fileRef"], new["fileRef"]);
        assert_ne!(old["registrationId"], new["registrationId"]);
    }
    assert!(new_broker.read(&old_lease.read_token, 0, 1).is_err());
    assert!(new_broker
        .begin(
            restored["snapshot"]["documents"][0]["id"].as_str().unwrap(),
            2
        )
        .is_ok());
    assert_eq!(tree(&f.old), old);
    assert_eq!(tree(&f.docs), documents);
    let saved = tree(&f.new);
    assert_eq!(service.prepare().unwrap(), vec![7; 32]);
    assert_eq!(tree(&f.new), saved);
}

#[test]
fn known_anchor_shapes_only_and_never_paths_user_text_or_other_document_kinds() {
    let f = Sandbox::new();
    let mut value = f.seed();
    let unchanged = "ff-md-a-user-heading-not-generated";
    value["documents"][0]["viewState"]["preview"]["id"] = json!(unchanged);
    let transformed: Value =
        serde_json::from_slice(&convert_anchors(&serde_json::to_vec(&value).unwrap()).unwrap())
            .unwrap();
    assert_eq!(
        transformed["documents"][0]["viewState"]["preview"]["id"],
        unchanged
    );
    for id in [
        "ff-md-gap::ff-md-heading-abc-0",
        "ff-md-gap:ff-md-heading-abc-0:",
        "ff-md-heading-abc-0",
        "ff-md-code-ab12-0-part-2",
    ] {
        value["documents"][0]["viewState"]["preview"]["id"] = json!(id);
        let out: Value =
            serde_json::from_slice(&convert_anchors(&serde_json::to_vec(&value).unwrap()).unwrap())
                .unwrap();
        assert!(out["documents"][0]["viewState"]["preview"]["id"]
            .as_str()
            .unwrap()
            .starts_with("qf-md-"));
        assert_eq!(out["documents"][0]["path"], value["documents"][0]["path"]);
    }
    for id in [
        "ff-md-gap::",
        "ff-md-gap:ff-md-heading-abc-0:author-id",
        "ff-md-heading-NOTAHASH-0",
        "ff-md-heading-zzzzzzz-0",
        "ff-md-script-abc-0",
        "ff-a-author-title",
    ] {
        value["documents"][0]["viewState"]["preview"]["id"] = json!(id);
        let out: Value =
            serde_json::from_slice(&convert_anchors(&serde_json::to_vec(&value).unwrap()).unwrap())
                .unwrap();
        assert_eq!(out["documents"][0]["viewState"]["preview"]["id"], id);
    }
    for id in ["ff-a-abc-1", "ff-b-1-1"] {
        value["documents"][1]["viewState"]["anchor"]["id"] = json!(id);
        let out: Value =
            serde_json::from_slice(&convert_anchors(&serde_json::to_vec(&value).unwrap()).unwrap())
                .unwrap();
        assert!(out["documents"][1]["viewState"]["anchor"]["id"]
            .as_str()
            .unwrap()
            .starts_with("qf-"));
    }
}

#[test]
fn v1_conversion_is_pure_and_old_v2_has_priority_over_v1() {
    let f = Sandbox::new();
    let mut legacy = f.seed();
    legacy["documents"] = json!([legacy["documents"][0].clone()]);
    legacy["schemaVersion"] = json!(1);
    legacy.as_object_mut().unwrap().remove("order");
    for key in ["sidebarWidth", "outlineWidth"] {
        legacy["layout"].as_object_mut().unwrap().remove(key);
    }
    for doc in legacy["documents"].as_array_mut().unwrap() {
        for key in [
            "language",
            "group",
            "addedAt",
            "addedSequence",
            "groupJoinedAt",
        ] {
            doc.as_object_mut().unwrap().remove(key);
        }
        for key in ["mode", "wrap", "codePreviewFormatting"] {
            doc["viewState"].as_object_mut().unwrap().remove(key);
        }
    }
    let original = serde_json::to_vec(&legacy).unwrap();
    fs::write(f.old.join("session-v1.json"), &original).unwrap();
    fs::remove_file(f.old.join(TARGETS[1])).unwrap();
    let old = tree(&f.old);
    let mut service = f.service();
    service.prepare().unwrap();
    let out: Value = serde_json::from_slice(&fs::read(f.new.join(TARGETS[1])).unwrap()).unwrap();
    assert_eq!(out["schemaVersion"], 2);
    assert_eq!(out["documents"][0]["viewState"]["sourceLine"], 12);
    assert_eq!(tree(&f.old), old);
    assert!(!f.old.join(TARGETS[1]).exists());
    drop(service);
    let g = Sandbox::new();
    g.seed();
    fs::write(g.old.join("session-v1.json"), b"{broken-v1").unwrap();
    assert!(g.service().prepare().is_ok());
    let h = Sandbox::new();
    h.seed();
    fs::write(h.old.join(TARGETS[1]), br#"{"schemaVersion":99}"#).unwrap();
    fs::write(h.old.join("session-v1.json"), &original).unwrap();
    assert_eq!(
        h.service().prepare().unwrap_err().diagnostic.code,
        "SESSION_VERSION"
    );
    assert!(!h.new.join(INITIALIZATION).exists());
}

#[test]
fn existing_new_empty_session_wins_even_without_marker_and_unknown_settings_are_preserved() {
    let f = Sandbox::new();
    f.seed();
    let salt = vec![8; 32];
    let empty = empty_bytes(9);
    let future = br#"{"schemaVersion":99,"preserve":"future settings"}"#;
    fs::write(f.new.join(TARGETS[0]), &salt).unwrap();
    fs::write(f.new.join(TARGETS[1]), &empty).unwrap();
    fs::write(f.new.join(TARGETS[2]), future).unwrap();
    let mut service = f.service();
    service.legacy_running_override = true;
    assert_eq!(service.prepare().unwrap(), salt);
    assert_eq!(fs::read(f.new.join(TARGETS[1])).unwrap(), empty);
    assert_eq!(fs::read(f.new.join(TARGETS[2])).unwrap(), future);
    assert_eq!(marker(&f.new).source, Origin::Existing);
    fs::write(f.old.join(TARGETS[1]), b"broken legacy now").unwrap();
    assert_eq!(service.prepare().unwrap(), vec![8; 32]);
    assert!(
        serde_json::from_slice::<Value>(&fs::read(f.new.join(TARGETS[1])).unwrap()).unwrap()
            ["documents"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn corrupt_future_partial_mismatched_salt_and_oversized_sources_preserve_all_bytes() {
    for case in [
        "corrupt",
        "future",
        "missing-salt",
        "short-salt",
        "wrong-salt",
        "oversize",
        "invalid-order",
        "runtime-capability",
    ] {
        let f = Sandbox::new();
        let mut value = f.seed();
        match case {
            "corrupt" => fs::write(f.old.join(TARGETS[1]), b"{partial").unwrap(),
            "future" => fs::write(
                f.old.join(TARGETS[1]),
                br#"{"schemaVersion":99,"preserve":"future"}"#,
            )
            .unwrap(),
            "missing-salt" => fs::remove_file(f.old.join(TARGETS[0])).unwrap(),
            "short-salt" => fs::write(f.old.join(TARGETS[0]), [1; 31]).unwrap(),
            "wrong-salt" => fs::write(f.old.join(TARGETS[0]), [1; 32]).unwrap(),
            "oversize" => {
                let file = fs::File::create(f.old.join(TARGETS[1])).unwrap();
                file.set_len(SESSION_LIMIT as u64 + 1).unwrap();
            }
            "runtime-capability" => {
                value["documents"][0]["readToken"] = json!(uuid::Uuid::new_v4().to_string());
                fs::write(f.old.join(TARGETS[1]), serde_json::to_vec(&value).unwrap()).unwrap();
            }
            "invalid-order" => {
                value["order"]["readingIds"] = json!([]);
                fs::write(f.old.join(TARGETS[1]), serde_json::to_vec(&value).unwrap()).unwrap();
            }
            _ => unreachable!(),
        }
        let original = tree(&f.old);
        let mut service = f.service();
        assert!(service.prepare().is_err(), "{case}");
        assert_eq!(tree(&f.old), original, "{case}");
        assert!(!f.new.join(INITIALIZATION).exists(), "{case}");
        assert!(!f.new.join(TARGETS[0]).exists(), "{case}");
    }
}

#[test]
fn retained_startup_lock_excludes_a_second_process_and_running_legacy_is_not_killed() {
    let f = Sandbox::new();
    f.seed();
    let old = tree(&f.old);
    let mut service = f.service();
    assert_eq!(
        Service::open(f.new.clone(), None)
            .err()
            .unwrap()
            .diagnostic
            .code,
        "MIGRATION_BUSY"
    );
    service.legacy_running_override = true;
    let issue = service.prepare().unwrap_err();
    assert_eq!(issue.diagnostic.code, "MIGRATION_LEGACY_RUNNING");
    assert!(!issue.can_start_new);
    assert!(!f.new.join(JOURNAL).exists());
    assert_eq!(tree(&f.old), old);
    service.legacy_running_override = false;
    assert!(service.prepare().is_ok());
    drop(service);
    assert!(Service::open(f.new.clone(), None).is_ok());
}

#[test]
fn target_collision_and_changed_stage_source_or_control_never_commit_or_overwrite() {
    for scenario in ["target", "source", "stage", "journal"] {
        let f = Sandbox::new();
        f.seed();
        let new = f.new.clone();
        let old = f.old.clone();
        let flag = Rc::new(RefCell::new(false));
        let fired = flag.clone();
        let scenario = scenario.to_string();
        let name = scenario.clone();
        let mut service = f.service();
        service.hook = Some(Box::new(move |point| {
            if !*fired.borrow()
                && point
                    == if scenario == "stage" {
                        "after:stage-0"
                    } else if scenario == "journal" {
                        "before:journal-staged"
                    } else {
                        "before:publish-1"
                    }
            {
                *fired.borrow_mut() = true;
                match scenario.as_str() {
                    "target" => fs::write(new.join(TARGETS[1]), empty_bytes(55)).unwrap(),
                    "source" => {
                        let mut v: Value =
                            serde_json::from_slice(&fs::read(old.join(TARGETS[1])).unwrap())
                                .unwrap();
                        v["revision"] = json!(55);
                        fs::write(old.join(TARGETS[1]), serde_json::to_vec(&v).unwrap()).unwrap();
                    }
                    "stage" => {
                        let j = decode_journal(&fs::read(new.join(JOURNAL)).unwrap()).unwrap();
                        fs::write(
                            new.join(format!(".migration-{}-0.stage", j.transaction_id)),
                            b"changed-stage",
                        )
                        .unwrap();
                        return Err(Issue::new("MIGRATION_INTERRUPTED", point, true));
                    }
                    "journal" => {
                        fs::write(new.join(JOURNAL), b"independent control bytes").unwrap();
                    }
                    _ => unreachable!(),
                }
            }
            Ok(())
        }));
        assert!(service.prepare().is_err(), "{name}");
        assert!(*flag.borrow());
        service.hook = None;
        assert!(!f.new.join(INITIALIZATION).exists(), "{name}");
        assert!(service.prepare().is_err(), "retry must not ignore {name}");
        if name == "target" {
            assert_eq!(fs::read(f.new.join(TARGETS[1])).unwrap(), empty_bytes(55));
        }
        if name == "journal" {
            assert_eq!(
                fs::read(f.new.join(JOURNAL)).unwrap(),
                b"independent control bytes"
            );
        }
    }
}

#[test]
fn committed_journal_cleanup_accepts_later_valid_session_and_settings_writes() {
    let f = Sandbox::new();
    f.seed();
    let mut service = f.service();
    fail_at(&mut service, "after:initialization");
    assert!(service.prepare().is_err());
    assert!(f.new.join(JOURNAL).exists());
    let empty = empty_bytes(77);
    let settings=br#"{"schemaVersion":1,"revision":22,"theme":"dark","locale":"en","split":{"mode":"ratio","sourceRatio":0.4}}"#;
    fs::write(f.new.join(TARGETS[1]), &empty).unwrap();
    fs::write(f.new.join(TARGETS[2]), settings).unwrap();
    service.hook = None;
    assert!(service.prepare().is_ok());
    assert!(!f.new.join(JOURNAL).exists());
    assert_eq!(fs::read(f.new.join(TARGETS[1])).unwrap(), empty);
    assert_eq!(fs::read(f.new.join(TARGETS[2])).unwrap(), settings);
}

#[test]
fn explicit_new_session_preserves_future_new_files_old_root_and_records_choice() {
    let f = Sandbox::new();
    f.seed();
    f.future_new();
    let old = tree(&f.old);
    let previous: Vec<_> = TARGETS
        .iter()
        .map(|name| (name.to_string(), fs::read(f.new.join(name)).unwrap()))
        .collect();
    let mut service = f.service();
    assert!(service.prepare().is_err());
    assert!(service.start_new().is_ok());
    assert_eq!(marker(&f.new).source, Origin::NewSession);
    let archive = fs::read_dir(&f.new)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".recovery-")
        })
        .unwrap();
    for (name, bytes) in previous {
        assert_eq!(fs::read(archive.join(name)).unwrap(), bytes);
    }
    assert!(archive.join("choice.json").is_file());
    assert_eq!(tree(&f.old), old);
    assert!(service.prepare().is_ok());
    let after: Value = serde_json::from_slice(&fs::read(f.new.join(TARGETS[1])).unwrap()).unwrap();
    assert!(after["documents"].as_array().unwrap().is_empty());
}

#[test]
fn structured_recovery_allows_retry_or_quit_without_bootstrapping_a_new_salt() {
    let f = Sandbox::new();
    fs::write(f.new.join(TARGETS[1]), b"{broken").unwrap();
    let before = tree(&f.new);
    let mut seen = 0;
    let result = initialize_with(&f.new, false, |issue| {
        seen += 1;
        let state = serde_json::to_value(issue).unwrap();
        assert_eq!(state["diagnostic"]["scope"], "session");
        assert!(!serde_json::to_string(&state)
            .unwrap()
            .contains(f.base.to_str().unwrap()));
        RecoveryAction::Quit
    });
    assert!(result.is_err());
    assert_eq!(seen, 1);
    assert!(!f.new.join(TARGETS[0]).exists());
    for (name, digest) in before {
        assert_eq!(sha(&fs::read(f.new.join(name)).unwrap()), digest);
    }
    let g = Sandbox::new();
    fs::write(g.new.join(TARGETS[1]), b"{broken").unwrap();
    let ready = initialize_with(&g.new, false, |_| RecoveryAction::NewSession).unwrap();
    assert_eq!(ready.salt.len(), 32);
    assert_eq!(marker(&g.new).source, Origin::NewSession);
    drop(ready);
    let h = Sandbox::new();
    h.seed();
    fs::write(h.new.join(TARGETS[1]), b"{broken").unwrap();
    fs::rename(&h.old, h.base.join(LEGACY_BUNDLE)).unwrap();
    let mut count = 0;
    let ready = initialize_with(&h.new, true, |_| {
        count += 1;
        fs::remove_file(h.new.join(TARGETS[1])).unwrap();
        RecoveryAction::Retry
    })
    .unwrap();
    assert_eq!(count, 1);
    assert_eq!(ready.salt, vec![7; 32]);
}

#[cfg(windows)]
#[test]
fn unavailable_local_data_root_can_be_retried_without_a_new_session_choice() {
    let fixture = Sandbox::new();
    fs::write(fixture.new.join(TARGETS[1]), b"original session").unwrap();
    let original = tree(&fixture.new);
    let mut paths = [Err(tauri::Error::UnknownPath), Ok(fixture.new.clone())].into_iter();
    let retried = resolve_startup_root_with(
        || paths.next().unwrap(),
        |issue| {
            assert_eq!(issue.diagnostic.code, "MIGRATION_ROOT");
            assert_eq!(issue.stage, "app-local-data");
            assert!(!issue.can_start_new);
            RecoveryAction::Retry
        },
    );
    assert_eq!(retried, Some(fixture.new.clone()));
    let aborted = resolve_startup_root_with(
        || Err(tauri::Error::UnknownPath),
        |_| RecoveryAction::NewSession,
    );
    assert_eq!(aborted, None);
    assert_eq!(tree(&fixture.new), original);
}

#[cfg(unix)]
#[test]
fn no_symlink_or_fifo_following_and_no_path_traversal_in_control_records() {
    use std::os::unix::fs::symlink;
    let f = Sandbox::new();
    f.seed();
    let outside = f.base.join("outside");
    fs::write(&outside, b"outside original").unwrap();
    fs::remove_file(f.old.join(TARGETS[1])).unwrap();
    symlink(&outside, f.old.join(TARGETS[1])).unwrap();
    assert_eq!(
        f.service().prepare().unwrap_err().diagnostic.code,
        "MIGRATION_FILE_TYPE"
    );
    assert_eq!(fs::read(&outside).unwrap(), b"outside original");
    let g = Sandbox::new();
    g.seed();
    fs::remove_file(g.old.join(TARGETS[1])).unwrap();
    let fifo =
        std::ffi::CString::new(g.old.join(TARGETS[1]).as_os_str().as_encoded_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    assert_eq!(
        g.service().prepare().unwrap_err().diagnostic.code,
        "MIGRATION_FILE_TYPE"
    );
    let h = Sandbox::new();
    h.seed();
    let mut service = h.service();
    fail_at(&mut service, "after:journal-validated");
    assert!(service.prepare().is_err());
    let mut value: Value = serde_json::from_slice(&fs::read(h.new.join(JOURNAL)).unwrap()).unwrap();
    value["targets"][0]["name"] = json!("../outside");
    fs::write(h.new.join(JOURNAL), serde_json::to_vec(&value).unwrap()).unwrap();
    service.hook = None;
    assert_eq!(
        service.prepare().unwrap_err().diagnostic.code,
        "MIGRATION_CORRUPT"
    );
    assert!(!h.base.join("outside").exists());
}

#[test]
fn subprocess_crash_worker() {
    let Some(base) = std::env::var_os("QUICKFILE_MIGRATION_CRASH_ROOT") else {
        return;
    };
    let base = PathBuf::from(base);
    assert_eq!(
        fs::read(base.join("test-only-marker")).unwrap(),
        b"M03-B isolated fixture"
    );
    assert!(base
        .canonicalize()
        .unwrap()
        .starts_with(std::env::temp_dir().canonicalize().unwrap()));
    let point = std::env::var("QUICKFILE_MIGRATION_CRASH_POINT").unwrap();
    let fresh = std::env::var_os("QUICKFILE_MIGRATION_CRASH_FRESH").is_some();
    let mut service = Service::open(base.join("current"), Some(base.join("legacy"))).unwrap();
    service.hook = Some(Box::new(move |label| {
        if label == point {
            unsafe { libc::_exit(86) }
        }
        Ok(())
    }));
    if std::env::var_os("QUICKFILE_MIGRATION_CRASH_RETRY").is_some() {
        let issue = service.prepare().unwrap_err();
        service.retry_after(&issue).unwrap();
    } else if fresh {
        let _ = service.start_new();
    } else {
        let _ = service.prepare();
    }
    panic!("crash checkpoint was not reached");
}
fn crash_at(f: &Sandbox, point: &str, fresh: bool) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "migration::tests::subprocess_crash_worker",
            "--nocapture",
        ])
        .env("QUICKFILE_MIGRATION_CRASH_ROOT", &f.base)
        .env("QUICKFILE_MIGRATION_CRASH_POINT", point)
        .env_remove("QUICKFILE_MIGRATION_CRASH_RETRY")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if fresh {
        command.env("QUICKFILE_MIGRATION_CRASH_FRESH", "1");
    } else {
        command.env_remove("QUICKFILE_MIGRATION_CRASH_FRESH");
    }
    let status = command.status().unwrap();
    assert_eq!(status.code(), Some(86), "{point}");
}
#[test]
fn real_process_exit_at_every_publish_boundary_resumes_without_reimport_or_data_loss() {
    let probe = Sandbox::new();
    probe.seed();
    let points = Rc::new(RefCell::new(Vec::new()));
    let sink = points.clone();
    let mut service = probe.service();
    service.hook = Some(Box::new(move |label| {
        sink.borrow_mut().push(label.to_string());
        Ok(())
    }));
    service.prepare().unwrap();
    drop(service);
    let points = points.borrow().clone();
    assert!(points.len() >= 30);
    for point in &points {
        let f = Sandbox::new();
        f.seed();
        let old = tree(&f.old);
        let docs = tree(&f.docs);
        crash_at(&f, point, false);
        let mut service = f.service();
        assert_eq!(service.prepare().unwrap(), vec![7; 32], "{point}");
        assert_eq!(tree(&f.old), old, "{point}");
        assert_eq!(tree(&f.docs), docs, "{point}");
        let after = tree(&f.new);
        assert!(service.prepare().is_ok());
        assert_eq!(tree(&f.new), after, "{point}");
    }
    println!(
        "M03_B_REAL_CRASH_POINTS={}",
        serde_json::to_string(&points).unwrap()
    );
}
#[test]
fn real_process_exit_during_explicit_fresh_archive_preserves_unique_future_bytes() {
    let probe = Sandbox::new();
    probe.seed();
    probe.future_new();
    let points = Rc::new(RefCell::new(Vec::new()));
    let sink = points.clone();
    let mut service = probe.service();
    service.hook = Some(Box::new(move |label| {
        sink.borrow_mut().push(label.to_string());
        Ok(())
    }));
    service.start_new().unwrap();
    drop(service);
    let points: Vec<_> = points
        .borrow()
        .iter()
        .filter(|s| {
            s.contains("fresh-choice") || s.contains("archive-") || s.contains("choice-cleanup")
        })
        .cloned()
        .collect();
    assert!(points.len() >= 10);
    for point in &points {
        let f = Sandbox::new();
        f.seed();
        f.future_new();
        let old = tree(&f.old);
        let previous: Vec<_> = TARGETS
            .iter()
            .map(|name| (name.to_string(), fs::read(f.new.join(name)).unwrap()))
            .collect();
        crash_at(&f, point, true);
        let mut service = f.service();
        if f.new.join(CHOICE).exists() || f.new.join(INITIALIZATION).exists() {
            service.prepare().unwrap();
        } else {
            assert!(service.prepare().is_err());
            service.start_new().unwrap();
        }
        assert_eq!(marker(&f.new).source, Origin::NewSession);
        let archive = fs::read_dir(&f.new)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(".recovery-")
            })
            .unwrap();
        for (name, bytes) in previous {
            assert_eq!(fs::read(archive.join(name)).unwrap(), bytes, "{point}");
        }
        assert_eq!(tree(&f.old), old, "{point}");
    }
    println!(
        "M03_B_FRESH_CRASH_POINTS={}",
        serde_json::to_string(&points).unwrap()
    );
}

#[test]
fn startup_document_is_deferred_until_native_stores_ready_and_keeps_original_url() {
    let gate = StartupNavigation::default();
    let app = url::Url::parse("tauri://localhost/index.html").unwrap();
    assert!(!gate.allow(&url::Url::parse("https://evil.invalid/").unwrap()));
    assert!(!gate.allow(&url::Url::parse("qf-html://localhost/id/__document__.html").unwrap()));
    assert!(gate.allow(&url::Url::parse("about:blank").unwrap()));
    assert!(!gate.allow(&app));
    assert!(!gate
        .clone()
        .allow(&url::Url::parse("tauri://localhost/later.html").unwrap()));
    assert_eq!(gate.finish(), Some(app.clone()));
    assert!(gate.allow(&app));
    assert!(gate.finish().is_none());
}

#[test]
fn explicit_retry_restarts_a_changed_legacy_snapshot_but_never_independent_new_state() {
    let f = Sandbox::new();
    f.seed();
    let mut service = f.service();
    fail_at(&mut service, "after:publish-0");
    assert!(service.prepare().is_err());
    service.hook = None;
    let mut changed: Value =
        serde_json::from_slice(&fs::read(f.old.join(TARGETS[1])).unwrap()).unwrap();
    changed["revision"] = json!(55);
    let bytes = serde_json::to_vec(&changed).unwrap();
    fs::write(f.old.join(TARGETS[1]), &bytes).unwrap();
    let issue = service.prepare().unwrap_err();
    assert_eq!(issue.diagnostic.code, "MIGRATION_SOURCE_CHANGED");
    service.retry_after(&issue).unwrap();
    assert_eq!(service.prepare().unwrap(), vec![7; 32]);
    let new: Value = serde_json::from_slice(&fs::read(f.new.join(TARGETS[1])).unwrap()).unwrap();
    assert_eq!(new["revision"], 55);
    assert_eq!(fs::read(f.old.join(TARGETS[1])).unwrap(), bytes);
    assert_eq!(marker(&f.new).source, Origin::Migration);
    let g = Sandbox::new();
    g.seed();
    let mut service = g.service();
    fail_at(&mut service, "after:publish-0");
    assert!(service.prepare().is_err());
    service.hook = None;
    fs::write(g.new.join(TARGETS[1]), empty_bytes(81)).unwrap();
    let issue = Issue::new("MIGRATION_SOURCE_CHANGED", "test", true);
    assert_eq!(
        service.retry_after(&issue).unwrap_err().diagnostic.code,
        "MIGRATION_TARGET_CHANGED"
    );
    assert_eq!(fs::read(g.new.join(TARGETS[1])).unwrap(), empty_bytes(81));
    assert!(!g.new.join(INITIALIZATION).exists());
}

#[test]
fn missing_source_is_retryable_and_never_initializes_an_empty_replacement() {
    let f = Sandbox::new();
    f.seed();
    let old = tree(&f.old);
    let mut service = f.service();
    fail_at(&mut service, "after:journal-validated");
    assert!(service.prepare().is_err());
    service.hook = None;
    let moved = f.base.join("temporarily-unavailable");
    fs::rename(&f.old, &moved).unwrap();
    let issue = service.prepare().unwrap_err();
    assert_eq!(issue.diagnostic.code, "MIGRATION_SOURCE_CHANGED");
    service.retry_after(&issue).unwrap();
    assert!(service.prepare().is_err());
    assert!(!f.new.join(INITIALIZATION).exists());
    fs::rename(&moved, &f.old).unwrap();
    assert!(service.prepare().is_ok());
    assert_eq!(tree(&f.old), old);
    assert_eq!(marker(&f.new).source, Origin::Migration);
}

#[cfg(unix)]
#[test]
fn real_permission_failure_is_not_acknowledged_and_can_retry_after_permission_repair() {
    use std::os::unix::fs::PermissionsExt;
    let f = Sandbox::new();
    f.seed();
    let old = tree(&f.old);
    let mut service = f.service();
    fs::set_permissions(&f.new, fs::Permissions::from_mode(0o500)).unwrap();
    let failed = service.prepare();
    fs::set_permissions(&f.new, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(failed.is_err());
    assert!(!f.new.join(INITIALIZATION).exists());
    assert!(!f.new.join(TARGETS[0]).exists());
    assert_eq!(tree(&f.old), old);
    assert!(service.prepare().is_ok());
}

#[test]
fn atomic_create_new_publication_has_one_winner_and_never_replaces_independent_bytes() {
    let f = Sandbox::new();
    let target = f.new.join("atomic-create-only");
    let first = target.clone();
    let second = target.clone();
    let a = std::thread::spawn(move || fsio::create_file(&first, b"first"));
    let b = std::thread::spawn(move || fsio::create_file(&second, b"second"));
    let a = a.join().unwrap();
    let b = b.join().unwrap();
    assert_ne!(a.is_ok(), b.is_ok());
    let bytes = fs::read(&target).unwrap();
    assert_eq!(
        bytes,
        if a.is_ok() {
            b"first".as_slice()
        } else {
            b"second".as_slice()
        }
    );
    assert!(fsio::create_file(&target, b"replacement").is_err());
    assert_eq!(fs::read(&target).unwrap(), bytes);
}

#[test]
fn interrupted_fresh_publication_and_future_initialization_keep_bytes_until_explicit_choice() {
    let f = Sandbox::new();
    let mut service = Service::open(f.new.clone(), None).unwrap();
    fail_at(&mut service, "after:publish-0");
    assert!(service.prepare().is_err());
    let salt = fs::read(f.new.join(TARGETS[0])).unwrap();
    service.hook = None;
    assert_eq!(service.prepare().unwrap(), salt);
    assert_eq!(marker(&f.new).source, Origin::Fresh);
    drop(service);
    let future = br#"{"schemaVersion":99,"keep":"future initialization"}"#;
    fs::write(f.new.join(INITIALIZATION), future).unwrap();
    let mut service = Service::open(f.new.clone(), None).unwrap();
    assert_eq!(
        service.prepare().unwrap_err().diagnostic.code,
        "MIGRATION_VERSION"
    );
    assert_eq!(fs::read(f.new.join(INITIALIZATION)).unwrap(), future);
    service.start_new().unwrap();
    let archive = fs::read_dir(&f.new)
        .unwrap()
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".recovery-")
        })
        .unwrap();
    assert_eq!(fs::read(archive.join(INITIALIZATION)).unwrap(), future);
    assert_eq!(marker(&f.new).source, Origin::NewSession);
}

#[test]
fn a_second_explicit_choice_can_replace_pending_retry_intent_without_losing_its_archive() {
    let f = Sandbox::new();
    f.seed();
    let mut service = f.service();
    fail_at(&mut service, "after:publish-0");
    assert!(service.prepare().is_err());
    service.hook = None;
    let mut value: Value =
        serde_json::from_slice(&fs::read(f.old.join(TARGETS[1])).unwrap()).unwrap();
    value["revision"] = json!(12);
    fs::write(f.old.join(TARGETS[1]), serde_json::to_vec(&value).unwrap()).unwrap();
    let issue = service.prepare().unwrap_err();
    service.retry_after(&issue).unwrap();
    let choice = decode_choice(&fs::read(f.new.join(CHOICE)).unwrap()).unwrap();
    assert_eq!(choice.purpose, RecoveryPurpose::RetryMigration);
    assert!(!choice.archived);
    assert!(service.start_new().is_ok());
    assert_eq!(marker(&f.new).source, Origin::NewSession);
    assert!(
        fs::read_dir(f.new.join(format!(".recovery-{}", choice.transaction_id)))
            .unwrap()
            .count()
            > 0
    );
}

#[test]
fn unknown_recovery_choice_stays_read_only_and_does_not_offer_an_unexecutable_new_choice() {
    let f = Sandbox::new();
    f.future_new();
    let raw = br#"{"schemaVersion":99,"preserve":"future recovery decision"}"#;
    fs::write(f.new.join(CHOICE), raw).unwrap();
    let mut service = Service::open(f.new.clone(), None).unwrap();
    let issue = service.prepare().unwrap_err();
    assert_eq!(issue.diagnostic.code, "MIGRATION_VERSION");
    assert!(!issue.can_start_new);
    assert!(service.start_new().is_err());
    assert_eq!(fs::read(f.new.join(CHOICE)).unwrap(), raw);
    assert!(!f.new.join(INITIALIZATION).exists());
}

#[test]
fn startup_io_worker_transfers_structured_choice_and_retained_lock_to_main_without_paths() {
    let f = Sandbox::new();
    f.future_new();
    let (events, actions) = start_worker(f.new.clone(), false).unwrap();
    let issue = match events
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap()
    {
        StartupEvent::NeedsChoice(issue) => issue,
        _ => panic!("expected restricted recovery state"),
    };
    assert!(issue.can_start_new);
    assert!(!serde_json::to_string(&issue)
        .unwrap()
        .contains(f.base.to_str().unwrap()));
    actions.send(RecoveryAction::NewSession).unwrap();
    let ready = match events
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap()
    {
        StartupEvent::Ready(ready) => ready,
        _ => panic!("expected readiness after explicit choice"),
    };
    assert_eq!(ready.salt.len(), 32);
    assert_eq!(
        Service::open(f.new.clone(), None)
            .err()
            .unwrap()
            .diagnostic
            .code,
        "MIGRATION_BUSY"
    );
    assert_eq!(marker(&f.new).source, Origin::NewSession);
    drop(ready);
    assert!(Service::open(f.new.clone(), None).is_ok());
}

#[test]
fn injected_disk_full_at_every_write_boundary_preserves_source_and_recovers_without_false_success()
{
    let probe = Sandbox::new();
    probe.seed();
    let points = Rc::new(RefCell::new(Vec::new()));
    let sink = points.clone();
    let mut service = probe.service();
    service.hook = Some(Box::new(move |label| {
        sink.borrow_mut().push(label.to_string());
        Ok(())
    }));
    service.prepare().unwrap();
    drop(service);
    let points = points.borrow().clone();
    for point in &points {
        let f = Sandbox::new();
        f.seed();
        let original = tree(&f.old);
        let docs = tree(&f.docs);
        let target = point.clone();
        let mut service = f.service();
        service.hook = Some(Box::new(move |label| {
            if label == target {
                Err(Issue::from_io(
                    &std::io::Error::new(std::io::ErrorKind::StorageFull, "injected disk full"),
                    label,
                ))
            } else {
                Ok(())
            }
        }));
        let failure = service.prepare().unwrap_err();
        assert_eq!(failure.diagnostic.code, "MIGRATION_DISK_FULL", "{point}");
        assert_eq!(tree(&f.old), original, "{point}");
        assert_eq!(tree(&f.docs), docs, "{point}");
        if point == "before:initialization"
            || point.starts_with("before:publish")
            || point.starts_with("after:publish")
            || point.starts_with("before:stage")
            || point.starts_with("after:stage")
        {
            assert!(!f.new.join(INITIALIZATION).exists(), "{point}");
        }
        service.hook = None;
        assert!(service.prepare().is_ok(), "{point}");
    }
    println!("M03_B_DISK_FULL_CHECKPOINTS={}", points.len());
}

#[cfg(unix)]
#[test]
fn rv001_actual_short_write_child() {
    let Some(base) = std::env::var_os("QUICKFILE_RV001_SHORT_ROOT") else {
        return;
    };
    let base = PathBuf::from(base);
    assert!(base
        .canonicalize()
        .unwrap()
        .starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert_eq!(
        fs::read(base.join("test-only-marker")).unwrap(),
        b"M03-B isolated fixture"
    );
    let kind = std::env::var("QUICKFILE_RV001_SHORT_ORIGIN").unwrap();
    let index: usize = std::env::var("QUICKFILE_RV001_SHORT_INDEX")
        .unwrap()
        .parse()
        .unwrap();
    assert!([1, 2].contains(&index));
    let mut service = Service::open(base.join("current"), Some(base.join("legacy"))).unwrap();
    let mut saved = std::mem::MaybeUninit::<libc::rlimit>::uninit();
    assert_eq!(
        unsafe { libc::getrlimit(libc::RLIMIT_FSIZE, saved.as_mut_ptr()) },
        0
    );
    let original = unsafe { saved.assume_init() };
    let old_signal = unsafe { libc::signal(libc::SIGXFSZ, libc::SIG_IGN) };
    service.hook = Some(Box::new(move |label| {
        if label == format!("before:stage-{index}") {
            let limit = libc::rlimit {
                rlim_cur: 64,
                rlim_max: original.rlim_max,
            };
            assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_FSIZE, &limit) }, 0);
        }
        Ok(())
    }));
    let result = if kind == "new-session" {
        service.start_new()
    } else {
        service.prepare()
    };
    assert_eq!(unsafe { libc::setrlimit(libc::RLIMIT_FSIZE, &original) }, 0);
    unsafe { libc::signal(libc::SIGXFSZ, old_signal) };
    let issue = result.unwrap_err();
    assert_eq!(issue.stage, "private-write-sync");
    assert_eq!(issue.diagnostic.code, "MIGRATION_IO");
    let journal = decode_journal(&fs::read(base.join("current").join(JOURNAL)).unwrap()).unwrap();
    assert_eq!(
        fs::metadata(service.stage_path(&journal, index))
            .unwrap()
            .len(),
        64
    );
    assert!(!base.join("current").join(INITIALIZATION).exists());
    println!(
        "RV001_REAL_SHORT_WRITE={}",
        json!({"origin": kind, "stageIndex": index, "partialBytes": 64, "code": issue.diagnostic.code, "stage": issue.stage})
    );
}

#[cfg(unix)]
fn rv001_short_write(f: &Sandbox, origin: &str, index: usize) {
    let child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "migration::tests::rv001_actual_short_write_child",
            "--nocapture",
        ])
        .env("QUICKFILE_RV001_SHORT_ROOT", &f.base)
        .env("QUICKFILE_RV001_SHORT_ORIGIN", origin)
        .env("QUICKFILE_RV001_SHORT_INDEX", index.to_string())
        .output()
        .unwrap();
    println!("{}", String::from_utf8_lossy(&child.stdout));
    assert!(
        child.status.success(),
        "{}",
        String::from_utf8_lossy(&child.stderr)
    );
}

#[cfg(unix)]
#[test]
fn rv001_real_partial_staging_retries_fresh_existing_and_new_session_without_changing_origin() {
    for origin in ["fresh", "existing", "new-session", "migration"] {
        for index in [1, 2] {
            let f = Sandbox::new();
            let mut existing = None;
            if origin != "fresh" {
                let value = f.seed();
                if origin == "existing" {
                    let mut value = value;
                    value["revision"] = json!(81);
                    value["order"]["readingIds"]
                        .as_array_mut()
                        .unwrap()
                        .reverse();
                    let bytes = serde_json::to_vec(&value).unwrap();
                    fs::write(f.new.join(TARGETS[0]), vec![7; 32]).unwrap();
                    fs::write(f.new.join(TARGETS[1]), &bytes).unwrap();
                    existing = Some(bytes);
                } else if origin == "new-session" {
                    f.future_new();
                }
            }
            if origin == "fresh" || origin == "existing" {
                fs::remove_dir_all(&f.old).unwrap();
            }
            let old = f.old.exists().then(|| tree(&f.old));
            let docs = tree(&f.docs);
            rv001_short_write(&f, origin, index);
            let mut service = f.service();
            let original = fs::read(f.new.join(JOURNAL)).unwrap();
            let journal = decode_journal(&original).unwrap();
            let stage = service.stage_path(&journal, index);
            let partial = fs::read(&stage).unwrap();
            assert_eq!(partial.len(), 64);
            let issue = service.prepare().unwrap_err();
            assert_eq!(issue.diagnostic.code, "MIGRATION_STAGE_CHANGED");
            service.retry_after(&issue).unwrap();
            let next = decode_journal(&fs::read(f.new.join(JOURNAL)).unwrap()).unwrap();
            assert_ne!(next.transaction_id, journal.transaction_id);
            assert_eq!(next.origin, journal.origin);
            assert_eq!(next.fresh_salt, journal.fresh_salt);
            assert_eq!(next.source_digest, journal.source_digest);
            let salt = service.prepare().unwrap();
            assert_eq!(marker(&f.new).source, journal.origin);
            if let Some(seed) = journal.fresh_salt.as_ref() {
                assert_eq!(
                    salt.iter()
                        .map(|byte| format!("{byte:02x}"))
                        .collect::<String>(),
                    *seed
                );
            } else {
                assert_eq!(salt, vec![7; 32]);
            }
            assert_eq!(
                fs::read(&stage).unwrap(),
                partial,
                "retain exact short stage {origin}/{index}"
            );
            let receipts: Vec<_> = fs::read_dir(&f.new)
                .unwrap()
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("migration-retry-v1-")
                })
                .collect();
            assert_eq!(receipts.len(), 1);
            assert_eq!(fs::read(&receipts[0]).unwrap(), original);
            if let Some(bytes) = existing {
                assert_eq!(fs::read(f.new.join(TARGETS[1])).unwrap(), bytes);
            }
            if let Some(old) = old {
                assert_eq!(tree(&f.old), old);
            } else {
                assert!(!f.old.exists());
            }
            assert_eq!(tree(&f.docs), docs);
            let ready = tree(&f.new);
            assert!(service.prepare().is_ok());
            assert_eq!(tree(&f.new), ready);
            println!(
                "RV001_ORIGIN_RETRY=passed origin={origin} stageIndex={index} partialBytes=64"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn rv001_short_staging_retry_journal_rotation_survives_each_new_crash_boundary() {
    let points = [
        "before:retry-receipt",
        "after:retry-receipt",
        "before:retry-journal",
        "after:retry-journal",
    ];
    for point in points {
        let f = Sandbox::new();
        fs::remove_dir_all(&f.old).unwrap();
        rv001_short_write(&f, "fresh", 1);
        let journal = decode_journal(&fs::read(f.new.join(JOURNAL)).unwrap()).unwrap();
        let stage = f
            .new
            .join(format!(".migration-{}-1.stage", journal.transaction_id));
        let partial = fs::read(&stage).unwrap();
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "migration::tests::subprocess_crash_worker",
                "--nocapture",
            ])
            .env("QUICKFILE_MIGRATION_CRASH_ROOT", &f.base)
            .env("QUICKFILE_MIGRATION_CRASH_POINT", point)
            .env("QUICKFILE_MIGRATION_CRASH_RETRY", "1")
            .env_remove("QUICKFILE_MIGRATION_CRASH_FRESH")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert_eq!(child.code(), Some(86), "{point}");
        let mut service = f.service();
        let salt = match service.prepare() {
            Ok(salt) => salt,
            Err(issue) => {
                assert_eq!(issue.diagnostic.code, "MIGRATION_STAGE_CHANGED");
                service.retry_after(&issue).unwrap();
                service.prepare().unwrap()
            }
        };
        assert_eq!(
            salt.iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
            journal.fresh_salt.unwrap()
        );
        assert_eq!(marker(&f.new).source, Origin::Fresh);
        assert_eq!(fs::read(stage).unwrap(), partial);
        assert!(!f.old.exists());
        println!("RV001_RETRY_CRASH_RECOVERED={point}");
    }
}

#[cfg(unix)]
#[test]
fn rv001_real_short_stage_does_not_authorize_replacing_independent_new_targets() {
    let f = Sandbox::new();
    fs::remove_dir_all(&f.old).unwrap();
    rv001_short_write(&f, "fresh", 1);
    let mut service = f.service();
    let issue = service.prepare().unwrap_err();
    assert_eq!(issue.diagnostic.code, "MIGRATION_STAGE_CHANGED");
    let original = fs::read(f.new.join(JOURNAL)).unwrap();
    fs::write(f.new.join(TARGETS[1]), empty_bytes(91)).unwrap();
    let before = tree(&f.new);
    assert_eq!(
        service.retry_after(&issue).unwrap_err().diagnostic.code,
        "MIGRATION_TARGET_CHANGED"
    );
    assert_eq!(tree(&f.new), before);
    assert_eq!(fs::read(f.new.join(JOURNAL)).unwrap(), original);
    assert!(!f.new.join(INITIALIZATION).exists());
}
