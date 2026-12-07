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
    html_alias_matches: bool,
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
            html_alias_matches: true,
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
            "md" | "markdown" => (MARKDOWN, &["md", "markdown"]),
            "pdf" => (PDF, &["pdf"]),
            "json" => (JSON, &["json"]),
            "htm" | "html" => ("public.html", &["htm", "html", "shtml"]),
            "shtml" if self.html_alias_matches => ("public.html", &["htm", "html", "shtml"]),
            "shtml" => ("fixture.web.other", &["shtml"]),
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
    assert_eq!(row("public.html").restriction, None);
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
fn alias_scope_is_rechecked_at_submission_and_before_native_dispatch() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, "public.html", "QuickFile");
    fixture.html_alias_matches = false;
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Changed
    );
    assert!(!fixture.root.join(HISTORY_FILE).exists());

    let request = fixture.request(&service, "public.html", "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    fixture.html_alias_matches = true;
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
        .finish(&fixture.root, &change, Status::Confirmed);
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
fn timed_out_operation_reconciles_on_restart_with_a_missing_previous_app() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request.clone()).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .record(PDF, change.report(Status::Pending), None);
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Pending
    );
    let no_ack = fixture.catalog(&service);
    assert_eq!(
        no_ack.rows[0].activity.as_ref().unwrap().status,
        Status::Pending
    );
    assert!(history::History::read(&fixture.root)
        .unwrap()
        .previous
        .is_empty());
    drop(service);
    let resumed = fixture.service();
    assert_eq!(
        fixture.catalog(&resumed).rows[0]
            .activity
            .as_ref()
            .unwrap()
            .status,
        Status::Unconfirmed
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
        persisted.pending[PDF].previous,
        Some(fixture.old.identity.clone())
    );
    fixture.set_finder(PDF, fixture.installed.clone());
    fixture
        .candidates
        .retain(|app| app.identity != fixture.old.identity);
    let seen = fixture.catalog(&resumed);
    assert_eq!(
        seen.rows[0].activity.as_ref().unwrap().status,
        Status::Observed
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
fn callback_readback_may_lag_and_cancel_never_updates_history() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Status::Cancelled);
    let history = history::History::read(&fixture.root).unwrap();
    assert!(history.pending.is_empty() && history.previous.is_empty());

    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Status::Unconfirmed);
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
fn timed_out_readback_settles_before_callback_and_keeps_the_next_operation() {
    let mut fixture = Fixture::new();
    let service = fixture.service();
    let request = fixture.request(&service, PDF, "QuickFile");
    let change = fixture.begin(&service, request.clone()).ok().unwrap();
    fixture.set_finder(PDF, fixture.installed.clone());
    let waiting = fixture.catalog(&service);
    assert!(waiting.rows[0].pending);
    assert_eq!(
        waiting.rows[0].activity.as_ref().unwrap().status,
        Status::Waiting
    );

    service
        .state
        .lock()
        .unwrap()
        .record(PDF, change.report(Status::Pending), None);
    fixture.readbacks.get_mut(PDF).unwrap().disagrees = true;
    assert!(fixture.catalog(&service).rows[0].pending);
    assert!(history::History::read(&fixture.root)
        .unwrap()
        .previous
        .is_empty());
    fixture.set_finder(PDF, fixture.installed.clone());
    let observed = fixture.catalog(&service);
    assert!(!observed.rows[0].pending);
    assert_eq!(
        observed.rows[0].activity.as_ref().unwrap().status,
        Status::Observed
    );
    assert_eq!(
        fixture.begin(&service, request).err().unwrap().status,
        Status::Observed
    );
    let disk = history::History::read(&fixture.root).unwrap();
    assert!(disk.pending.is_empty());
    assert_eq!(disk.previous[PDF], fixture.old.identity);

    let replacement = fixture.request(&service, PDF, "Other");
    let next = fixture.begin(&service, replacement).ok().unwrap();
    service
        .state
        .lock()
        .unwrap()
        .finish(&fixture.root, &change, Status::Confirmed);
    let outstanding = fixture.catalog(&service);
    assert!(outstanding.rows[0].pending);
    assert_eq!(
        outstanding.rows[0].activity.as_ref().unwrap().operation_id,
        next.request.operation_id
    );
    assert_eq!(
        history::History::read(&fixture.root).unwrap().pending[PDF].operation_id,
        next.request.operation_id
    );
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
