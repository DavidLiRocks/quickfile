use super::*;

const PDF: &str = "com.adobe.pdf";
const MARKDOWN: &str = "net.daringfireball.markdown";
const JSON: &str = "public.json";

struct Fixture {
    root: PathBuf,
    installed: App,
    other_copy: App,
    old: App,
    alternative: App,
    readbacks: BTreeMap<String, Readback>,
    candidates: Vec<App>,
    markdown_alias_matches: bool,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("quickfile-associations-{}", id()));
        std::fs::create_dir(&root).unwrap();
        let app = |bundle: &str, path: &str, name: &str| App {
            identity: Identity {
                bundle_id: bundle.into(),
                path: path.into(),
            },
            name: name.into(),
        };
        let installed = app(IDENTIFIER, "/Applications/QuickFile.app", "QuickFile");
        let other_copy = app(IDENTIFIER, "/Fixture/QuickFile.app", "QuickFile");
        let old = app("example.old", "/Fixture/Old.app", "Old");
        let alternative = app("example.other", "/Fixture/Other.app", "Other");
        Self {
            root,
            readbacks: [PDF, MARKDOWN, JSON]
                .into_iter()
                .map(|content_type| {
                    (
                        content_type.into(),
                        Readback {
                            finder: Some(old.clone()),
                            ..Readback::default()
                        },
                    )
                })
                .collect(),
            markdown_alias_matches: true,
            candidates: vec![
                installed.clone(),
                other_copy.clone(),
                old.clone(),
                alternative.clone(),
            ],
            installed,
            other_copy,
            old,
            alternative,
        }
    }

    fn service(&self) -> FileAssociations {
        FileAssociations::new(self.root.clone())
    }

    fn set_finder(&mut self, content_type: &str, app: App) {
        self.readbacks.insert(
            content_type.into(),
            Readback {
                finder: Some(app),
                ..Readback::default()
            },
        );
    }

    fn catalog(&self, service: &FileAssociations) -> Catalog {
        service
            .catalog(self, Some(&self.installed.identity))
            .unwrap()
    }

    fn request(&self, service: &FileAssociations, content_type: &str, name: &str) -> SetRequest {
        let catalog = self.catalog(service);
        let row = catalog
            .rows
            .iter()
            .find(|row| row.row_id == content_type)
            .unwrap();
        let choices = service
            .handlers(
                self,
                Some(&self.installed.identity),
                content_type,
                &catalog.catalog_revision,
            )
            .unwrap();
        SetRequest {
            operation_id: id(),
            row_id: row.row_id.clone(),
            catalog_revision: catalog.catalog_revision,
            expected_handler: row.current.as_ref().map(|app| app.handler_id.clone()),
            handler_id: choices
                .into_iter()
                .find(|app| app.name == name)
                .unwrap()
                .handler_id,
        }
    }

    fn begin(
        &self,
        service: &FileAssociations,
        request: SetRequest,
    ) -> std::result::Result<Change, Report> {
        service
            .begin(self, Some(&self.installed.identity), request)
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
impl Platform for Fixture {
    fn resolve(&self, ext: &str) -> Option<ResolvedType> {
        let (id, extensions): (&str, &[&str]) = match ext {
            "md" | "markdown" => (MARKDOWN, &["md", "markdown", "mdown"]),
            "mdown" if self.markdown_alias_matches => (MARKDOWN, &["md", "markdown", "mdown"]),
            "mdown" => ("fixture.text.other", &["mdown"]),
            "pdf" => (PDF, &["pdf"]),
            "json" => (JSON, &["json"]),
            "htm" | "html" | "shtml" => (HTML, &["htm", "html", "shtml"]),
            "txt" | "text" => ("public.plain-text", &["txt", "text"]),
            "ts" => ("public.mpeg-2-transport-stream", &["ts"]),
            "tsx" => ("com.microsoft.typescript", &["ts", "tsx"]),
            "mts" => ("public.avchd-mpeg-2-transport-stream", &["mts", "m2ts"]),
            "ini" => ("public.plain-text", &["txt", "text"]),
            "properties" => ("dyn.example", &[]),
            _ => return None,
        };
        Some(ResolvedType {
            id: id.into(),
            name: id.into(),
            extensions: extensions.iter().map(|value| (*value).into()).collect(),
            stable: !id.starts_with("dyn."),
            text: ext != "pdf" && ext != "ts" && ext != "mts",
        })
    }
    fn current(&self, content_type: &str) -> Readback {
        self.readbacks
            .get(content_type)
            .cloned()
            .unwrap_or_default()
    }
    fn candidates(&self, _: &str) -> Vec<App> {
        self.candidates.clone()
    }
    fn claims(&self, app: &Identity, _: &TypeRow) -> bool {
        app == &self.installed.identity
    }
}

#[test]
fn groups_extension_aliases_and_restricts_unsafe_types() {
    let fixture = Fixture::new();
    let catalog = fixture.catalog(&fixture.service());
    let row = |key| catalog.rows.iter().find(|row| row.row_id == key).unwrap();
    assert_eq!(
        row(MARKDOWN).extensions.iter().cloned().collect::<Vec<_>>(),
        ["markdown", "md"]
    );
    assert_eq!(row(MARKDOWN).restriction, None);
    assert_eq!(row(HTML).restriction, Some(Restriction::HtmlFolderRules));
    assert!(row("public.html").system_extensions.contains("shtml"));
    assert_eq!(
        row("com.microsoft.typescript").system_extensions,
        BTreeSet::from(["tsx".into()])
    );
    assert_eq!(
        row("public.plain-text").restriction,
        Some(Restriction::BroadType)
    );
    assert!(row("public.plain-text").extensions.contains("ini"));
    assert!(!row("public.plain-text").system_extensions.contains("ini"));
    assert_eq!(
        row("public.mpeg-2-transport-stream").restriction,
        Some(Restriction::DifferentFormat)
    );
    assert_eq!(
        row("extension:conf").restriction,
        Some(Restriction::UnknownType)
    );
    assert_eq!(
        row("dyn.example").restriction,
        Some(Restriction::UnknownType)
    );
    assert_eq!(
        row("filenames").restriction,
        Some(Restriction::FilenameOnly)
    );
    assert!(row("filenames").filenames.contains(&".gitignore".into()));
}

#[test]
fn preview_lists_real_candidates_without_history_or_writable_handles() {
    let mut fixture = Fixture::new();
    fixture.readbacks.get_mut(JSON).unwrap().disagrees = true;
    let service = fixture.service();
    let catalog = service.catalog(&fixture, None).unwrap();
    let row = catalog
        .rows
        .iter()
        .find(|row| row.row_id == MARKDOWN)
        .unwrap();
    assert_eq!(row.restriction, Some(Restriction::InstalledReleaseRequired));
    let preview = |key| service.handlers(&fixture, None, key, &catalog.catalog_revision);
    let choices = preview(MARKDOWN).unwrap();
    assert_eq!(choices.len(), 3);
    assert!(choices.iter().any(|app| app.current && app.name == "Old"));
    assert!(choices.iter().any(|app| !app.current && app.name == "Other"));
    let quick_file = choices.iter().find(|app| app.quick_file).unwrap();
    assert_eq!(quick_file.name, "QuickFile");
    for key in [HTML, "public.plain-text", JSON] {
        assert_eq!(preview(key).unwrap_err(), "ASSOCIATION_READ_ONLY");
    }
    let request = SetRequest {
        operation_id: id(),
        row_id: MARKDOWN.into(),
        catalog_revision: catalog.catalog_revision.clone(),
        expected_handler: row.current.as_ref().map(|app| app.handler_id.clone()),
        handler_id: quick_file.handler_id.clone(),
    };
    assert_eq!(
        service.begin(&fixture, None, request.clone()).err(),
        Some("INSTALLED_RELEASE_REQUIRED")
    );
    assert!(service.state.lock().unwrap().history.is_none());
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Changed
    );
    let writable = fixture.catalog(&service);
    assert_ne!(writable.catalog_revision, catalog.catalog_revision);
    assert_eq!(preview(MARKDOWN).unwrap_err(), "ASSOCIATION_CHANGED");
    let mut fresh = fixture.request(&service, MARKDOWN, "QuickFile");
    fresh.handler_id = quick_file.handler_id.clone();
    assert_eq!(
        fixture.begin(&service, fresh).err().unwrap().status,
        Status::Changed
    );
    assert!(!fixture.root.join(HISTORY_FILE).exists());
}

#[test]
fn alias_scope_is_rechecked_at_submission_and_before_native_dispatch() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, MARKDOWN, "QuickFile");
    fixture.markdown_alias_matches = false;
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Changed
    );
    assert!(!fixture.root.join(HISTORY_FILE).exists());

    let request = fixture.request(&service, MARKDOWN, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    fixture.markdown_alias_matches = true;
    assert!(!change.still_current(&fixture));
}

#[test]
fn exact_installed_copy_is_distinct_from_finder_copy_and_role_disagreement_blocks() {
    let mut fixture = Fixture::new();
    fixture.set_finder(PDF, fixture.other_copy.clone());
    fixture.readbacks.get_mut(JSON).unwrap().roles_differ = true;
    fixture.readbacks.get_mut(MARKDOWN).unwrap().disagrees = true;
    let service = fixture.service();
    let catalog = fixture.catalog(&service);
    let pdf = catalog.rows.iter().find(|row| row.row_id == PDF).unwrap();
    assert_eq!(
        pdf.current.as_ref().unwrap().location.as_deref(),
        Some(fixture.other_copy.identity.path.as_str())
    );
    assert!(!pdf.current.as_ref().unwrap().quick_file);
    let options = service
        .handlers(
            &fixture,
            Some(&fixture.installed.identity),
            PDF,
            &catalog.catalog_revision,
        )
        .unwrap();
    assert_eq!(
        options.iter().filter(|app| app.name == "QuickFile").count(),
        1
    );
    assert!(options
        .iter()
        .find(|app| app.quick_file)
        .is_some_and(|app| !app.current));
    assert_eq!(
        catalog
            .rows
            .iter()
            .find(|row| row.row_id == MARKDOWN)
            .unwrap()
            .restriction,
        Some(Restriction::ConflictingDefaults)
    );
    assert!(catalog
        .rows
        .iter()
        .find(|row| row.row_id == JSON)
        .is_some_and(|row| row.roles_differ && row.restriction.is_none()));
}

#[test]
fn rejects_foreign_handles_and_external_changes_before_recording_an_intent() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let other = fixture.request(&service, JSON, "QuickFile");
    let mut foreign = request.clone();
    foreign.operation_id = id();
    foreign.handler_id = other.handler_id;
    assert_eq!(
        fixture.begin(&service, foreign).err().unwrap().status,
        Status::Changed
    );
    fixture.set_finder(PDF, fixture.alternative.clone());
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Changed
    );
    assert!(!fixture.root.join(HISTORY_FILE).exists());
}

#[test]
fn one_operation_per_type_and_no_replay_after_success() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request.clone()).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .mark_may_have_issued(&fixture.root, &change)
        .unwrap();
    assert_eq!(
        fixture
            .begin(&service, request.clone())
            .err()
            .unwrap()
            .status,
        Status::Waiting
    );
    let duplicate = fixture.request(&service, PDF, "Other");
    assert_eq!(
        fixture.begin(&service, duplicate).err().unwrap().status,
        Status::Busy
    );
    let pending = history::History::read(&fixture.root).unwrap();
    assert_eq!(
        pending.pending[PDF].previous,
        Some(fixture.old.identity.clone())
    );
    assert!(pending.previous.is_empty());
    fixture.set_finder(PDF, fixture.installed.clone());
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Completion::Confirmed);
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Confirmed
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().previous[PDF],
        fixture.old.identity
    );
    let same = fixture.request(&service, PDF, "QuickFile");
    assert_eq!(
        fixture.begin(&service, same).err().unwrap().status,
        Status::AlreadyCurrent
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().previous[PDF],
        fixture.old.identity
    );
    assert_eq!(
        fixture.current(JSON).identity(),
        Some(&fixture.old.identity)
    );
}

#[test]
fn prepared_request_is_retired_on_restart() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    assert_eq!(
        history::History::read(&fixture.root).unwrap().pending[PDF].phase,
        IntentPhase::Prepared
    );
    drop(service);

    let resumed = fixture.service();
    let catalog = fixture.catalog(&resumed);
    assert!(!catalog.rows[0].pending);
    assert_eq!(
        catalog.rows[0].activity,
        Some(change.report(Status::NotSent))
    );
    assert!(history::History::read(&fixture.root)
        .unwrap()
        .pending
        .is_empty());
    let request = fixture.request(&resumed, PDF, "Other");
    assert!(fixture.begin(&resumed, request).is_ok());
}

#[test]
fn an_ambiguous_dispatch_restarts_with_its_original_handler_and_exclusion() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .mark_may_have_issued(&fixture.root, &change)
        .unwrap();
    drop(service);

    let resumed = fixture.service();
    fixture.set_finder(PDF, fixture.installed.clone());
    let catalog = fixture.catalog(&resumed);
    assert!(catalog.rows[0].pending);
    assert_eq!(
        catalog.rows[0].activity,
        Some(change.report(Status::Observed))
    );
    let competing = fixture.request(&resumed, PDF, "Other");
    assert_eq!(
        fixture.begin(&resumed, competing).err().unwrap().status,
        Status::Busy
    );
    let persisted = history::History::read(&fixture.root).unwrap();
    assert_eq!(
        persisted.pending[PDF].operation_id,
        change.request.operation_id
    );
    assert_eq!(
        persisted.pending[PDF].previous.as_ref(),
        Some(&fixture.old.identity)
    );
    assert!(persisted.previous.is_empty());

    // A vanished app cannot release an operation with no system callback.
    fixture
        .candidates
        .retain(|app| app.identity != fixture.installed.identity);
    fixture.set_finder(PDF, fixture.old.clone());
    drop(resumed);
    let resumed = fixture.service();
    let catalog = fixture.catalog(&resumed);
    assert!(catalog.rows[0].pending);
    assert_eq!(
        catalog.rows[0].activity,
        Some(change.report(Status::Unconfirmed))
    );
    let competing = fixture.request(&resumed, PDF, "Other");
    assert_eq!(
        fixture.begin(&resumed, competing).err().unwrap().status,
        Status::Busy
    );
}

#[test]
fn acknowledged_callback_recovers_on_restart_with_a_missing_previous_app() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    {
        let mut state = service.state.lock().unwrap();
        state.mark_may_have_issued(&fixture.root, &change).unwrap();
        state.finish(&fixture.root, &change, Completion::Unconfirmed);
    }
    drop(service);

    let resumed = fixture.service();
    let catalog = fixture.catalog(&resumed);
    assert!(catalog.rows[0].pending);
    assert_eq!(
        catalog.rows[0].activity,
        Some(change.report(Status::Unconfirmed))
    );
    fixture.set_finder(PDF, fixture.installed.clone());
    fixture
        .candidates
        .retain(|app| app.identity != fixture.old.identity);
    let seen = fixture.catalog(&resumed);
    assert!(!seen.rows[0].pending);
    assert_eq!(
        seen.rows[0].activity,
        Some(change.report(Status::Confirmed))
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().previous[PDF],
        fixture.old.identity
    );
    let options = resumed
        .handlers(
            &fixture,
            Some(&fixture.installed.identity),
            PDF,
            &seen.catalog_revision,
        )
        .unwrap();
    assert!(!options.iter().any(|app| app.previous));
    assert!(options.iter().any(|app| app.name == "Other"));
}

#[test]
fn acknowledged_request_with_removed_target_clears_on_restart() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "Other");
    let change = fixture.begin(&service, request).ok().unwrap();
    {
        let mut state = service.state.lock().unwrap();
        state.mark_may_have_issued(&fixture.root, &change).unwrap();
        state.finish(&fixture.root, &change, Completion::Unconfirmed);
    }
    assert!(fixture.catalog(&service).rows[0].pending);
    drop(service);

    fixture
        .candidates
        .retain(|app| app.identity != fixture.alternative.identity);
    let mut other_copy = fixture.alternative.clone();
    other_copy.identity.path = "/Fixture/ReinstalledOther.app".into();
    fixture.candidates.push(other_copy);

    let resumed = fixture.service();
    let row = fixture.catalog(&resumed).rows.remove(0);
    assert!(!row.pending);
    assert_eq!(row.activity, Some(change.report(Status::TargetUnavailable)));
    assert_eq!(row.current.unwrap().name, "Old");
    drop(resumed);

    let restarted_again = fixture.service();
    assert!(!fixture.catalog(&restarted_again).rows[0].pending);
    let disk = history::History::read(&fixture.root).unwrap();
    assert!(!disk.pending.contains_key(PDF));
    assert!(disk.previous.is_empty());
    let replacement = fixture.request(&restarted_again, PDF, "QuickFile");
    assert!(fixture.begin(&restarted_again, replacement).is_ok());
}

#[test]
fn callback_readback_may_lag_and_cancel_never_updates_history() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .mark_may_have_issued(&fixture.root, &change)
        .unwrap();
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Completion::Cancelled);
    let history = history::History::read(&fixture.root).unwrap();
    assert!(history.pending.is_empty() && history.previous.is_empty());

    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .mark_may_have_issued(&fixture.root, &change)
        .unwrap();
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Completion::Unconfirmed);
    assert_eq!(
        fixture.catalog(&service).rows[0]
            .activity
            .as_ref()
            .unwrap()
            .status,
        Status::Unconfirmed
    );
    let competing = fixture.request(&service, PDF, "Other");
    assert_eq!(
        fixture.begin(&service, competing).err().unwrap().status,
        Status::Busy
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().pending[PDF].operation_id,
        change.request.operation_id
    );
    fixture.set_finder(PDF, fixture.installed.clone());
    assert_eq!(
        fixture.catalog(&service).rows[0]
            .activity
            .as_ref()
            .unwrap()
            .status,
        Status::Confirmed
    );
    fixture.readbacks.get_mut(PDF).unwrap().disagrees = true;
    let conflict = fixture.catalog(&service);
    assert!(conflict.rows[0].activity.is_none());
    assert_eq!(
        conflict.rows[0].restriction,
        Some(Restriction::ConflictingDefaults)
    );
    fixture.set_finder(PDF, fixture.alternative.clone());
    assert!(fixture.catalog(&service).rows[0].activity.is_none());
}

#[test]
fn external_match_after_timeout_keeps_exclusion_until_original_callback() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request.clone()).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .mark_may_have_issued(&fixture.root, &change)
        .unwrap();
    fixture.set_finder(PDF, fixture.installed.clone());
    assert_eq!(
        fixture.catalog(&service).rows[0].activity,
        Some(change.report(Status::Waiting))
    );

    service
        .state
        .lock()
        .unwrap()
        .record(PDF, change.report(Status::Pending), None);
    fixture.readbacks.get_mut(PDF).unwrap().disagrees = true;
    assert_eq!(
        fixture.catalog(&service).rows[0].activity,
        Some(change.report(Status::Pending))
    );

    fixture.set_finder(PDF, fixture.installed.clone());
    let observed = fixture.catalog(&service);
    assert!(observed.rows[0].pending);
    assert_eq!(
        observed.rows[0].activity,
        Some(change.report(Status::Observed))
    );
    assert!(service.state.lock().unwrap().has_active(&change));
    let replacement = fixture.request(&service, PDF, "Other");
    assert_eq!(
        fixture.begin(&service, replacement).err().unwrap().status,
        Status::Busy
    );
    let disk = history::History::read(&fixture.root).unwrap();
    assert_eq!(
        disk.pending[PDF].previous.as_ref(),
        Some(&fixture.old.identity)
    );
    assert!(disk.previous.is_empty());

    fixture.set_finder(PDF, fixture.alternative.clone());
    assert_eq!(
        fixture.catalog(&service).rows[0].activity,
        Some(change.report(Status::Pending))
    );
    fixture.set_finder(PDF, fixture.installed.clone());
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Completion::Unconfirmed);
    let confirmed = fixture.catalog(&service);
    assert!(!confirmed.rows[0].pending);
    assert_eq!(
        confirmed.rows[0].activity,
        Some(change.report(Status::Confirmed))
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().previous[PDF],
        fixture.old.identity
    );

    let replacement = fixture.request(&service, PDF, "Other");
    let next = fixture.begin(&service, replacement).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .confirm_readback(&fixture.root, &change);
    let outstanding = fixture.catalog(&service);
    assert!(outstanding.rows[0].pending);
    assert_eq!(
        outstanding.rows[0].activity,
        Some(next.report(Status::Waiting))
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().pending[PDF].operation_id,
        next.request.operation_id
    );
}

fn with_history_unavailable(fixture: &Fixture, test: impl FnOnce()) {
    let backup = fixture.root.with_extension("history-backup");
    std::fs::rename(&fixture.root, &backup).unwrap();
    std::fs::write(&fixture.root, b"fixture root temporarily unavailable").unwrap();
    test();
    std::fs::remove_file(&fixture.root).unwrap();
    std::fs::rename(backup, &fixture.root).unwrap();
}

#[test]
fn terminal_outcome_retries_after_a_history_write_failure() {
    for outcome in [Completion::NotSent, Completion::Cancelled] {
        let mut fixture = Fixture::new();
        let service = fixture.service();
        let unsettled = fixture.request(&service, MARKDOWN, "QuickFile");
        let unsettled = fixture.begin(&service, unsettled).ok().unwrap();
        service
            .state
            .lock()
            .unwrap()
            .mark_may_have_issued(&fixture.root, &unsettled)
            .unwrap();
        let request = fixture.request(&service, PDF, "QuickFile");
        let change = fixture.begin(&service, request).ok().unwrap();
        service
            .state
            .lock()
            .unwrap()
            .mark_may_have_issued(&fixture.root, &change)
            .unwrap();

        with_history_unavailable(&fixture, || {
            service
                .state
                .lock()
                .unwrap()
                .finish(&fixture.root, &change, outcome);
            let unavailable = fixture.catalog(&service);
            assert!(unavailable.rows[0].pending);
            assert_eq!(
                unavailable.rows[0].activity,
                Some(change.report(outcome.status()))
            );
            assert_eq!(
                unavailable
                    .rows
                    .iter()
                    .find(|row| row.row_id == JSON)
                    .unwrap()
                    .restriction,
                Some(Restriction::HistoryUnavailable)
            );
        });
        assert_eq!(
            history::History::read(&fixture.root).unwrap().pending[PDF].phase,
            IntentPhase::MayHaveIssued
        );
        // Recovery must retry the known outcome even if Finder picked a third app.
        fixture.set_finder(PDF, fixture.alternative.clone());
        let recovered = fixture.catalog(&service);
        assert!(!recovered.rows[0].pending);
        assert_eq!(
            recovered.rows[0].activity,
            Some(change.report(outcome.status()))
        );
        assert_eq!(
            recovered
                .rows
                .iter()
                .find(|row| row.row_id == JSON)
                .unwrap()
                .restriction,
            None
        );
        assert!(
            recovered
                .rows
                .iter()
                .find(|row| row.row_id == MARKDOWN)
                .unwrap()
                .pending
        );
        let persisted = history::History::read(&fixture.root).unwrap();
        assert!(!persisted.pending.contains_key(PDF));
        assert_eq!(
            persisted.pending[MARKDOWN].operation_id,
            unsettled.request.operation_id
        );
        let retry = fixture.request(&service, PDF, "QuickFile");
        assert!(fixture.begin(&service, retry).is_ok());
    }
}

#[test]
fn restart_compacts_durable_terminal_outcome_without_replaying_it() {
    let fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    // Simulate the phase after the known outcome was synced and before compaction.
    let mut history = history::History::read(&fixture.root).unwrap();
    history.pending.get_mut(PDF).unwrap().phase = IntentPhase::Completed(Completion::Cancelled);
    history.write(&fixture.root).unwrap();
    drop(service);

    let resumed = fixture.service();
    let catalog = fixture.catalog(&resumed);
    assert!(!catalog.rows[0].pending);
    assert_eq!(
        catalog.rows[0].activity,
        Some(change.report(Status::Cancelled))
    );
    assert!(history::History::read(&fixture.root)
        .unwrap()
        .pending
        .is_empty());
}

#[test]
fn corrupt_history_is_preserved_and_prohibits_changing_defaults() {
    use std::{fs::OpenOptions, io::Write, os::unix::fs::OpenOptionsExt};
    let fixture = Fixture::new();
    let file = fixture.root.join(HISTORY_FILE);
    let bytes = br#"{"schemaVersion":2,"futureData":true}"#;
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&file)
        .unwrap()
        .write_all(bytes)
        .unwrap();
    let catalog = fixture.catalog(&fixture.service());
    assert_eq!(
        catalog.rows[0].restriction,
        Some(Restriction::HistoryUnavailable)
    );
    assert_eq!(std::fs::read(file).unwrap(), bytes);
}

#[test]
fn retires_old_setup_cli_without_catching_normal_args() {
    assert!(retired_cli(
        ["--quickfile-setup-file-associations-only", "doc.md"]
            .into_iter()
            .map(Into::into)
    ));
    assert!(!retired_cli(["doc.md"].into_iter().map(Into::into)));
}
