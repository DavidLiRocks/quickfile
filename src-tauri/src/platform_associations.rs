//! Finder default-open settings. Application registration and Quick Look election
//! do not use this service.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use uuid::Uuid;

mod history;
pub(super) mod macos;

const IDENTIFIER: &str = "dev.quickfile.reader";
const HTML: &str = "public.html";
const TIMEOUT: Duration = Duration::from_secs(30);
const HISTORY_FILE: &str = "association-history-v1.json";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Identity {
    bundle_id: String,
    path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct App {
    identity: Identity,
    name: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ResolvedType {
    id: String,
    name: String,
    extensions: BTreeSet<String>,
    stable: bool,
    text: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Readback {
    finder: Option<App>,
    disagrees: bool,
    roles_differ: bool,
}
impl Readback {
    fn identity(&self) -> Option<&Identity> {
        self.finder.as_ref().map(|app| &app.identity)
    }

    fn matches(&self, target: &Identity) -> bool {
        !self.disagrees && self.identity() == Some(target)
    }
}

trait Platform {
    fn resolve(&self, extension: &str) -> Option<ResolvedType>;
    fn current(&self, content_type: &str) -> Readback;
    fn candidates(&self, content_type: &str) -> Vec<App>;
    fn claims(&self, app: &Identity, row: &TypeRow) -> bool;
}

#[derive(Deserialize)]
struct Family {
    extensions: Vec<String>,
    names: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Restriction {
    UnknownType,
    BroadType,
    DifferentFormat,
    FilenameOnly,
    HtmlFolderRules,
    ConflictingDefaults,
    InstalledReleaseRequired,
    HistoryUnavailable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TypeRow {
    id: String,
    content_type: Option<String>,
    name: String,
    extensions: BTreeSet<String>,
    system_extensions: BTreeSet<String>,
    filenames: Vec<String>,
    restriction: Option<Restriction>,
}

fn type_rows(platform: &impl Platform) -> Vec<TypeRow> {
    let families: Vec<Family> =
        serde_json::from_str(include_str!("../../src/domain/file-types.json"))
            .expect("shared file types");
    let mut rows: Vec<TypeRow> = Vec::new();
    let mut resolved_types = BTreeMap::new();
    for family in families {
        for extension in family.extensions {
            let resolved = resolved_types
                .entry(extension.clone())
                .or_insert_with(|| platform.resolve(&extension))
                .clone();
            let content_type = resolved.as_ref().map(|value| value.id.clone());
            let restriction = match resolved.as_ref() {
                None => Some(Restriction::UnknownType),
                Some(value) if !value.stable => Some(Restriction::UnknownType),
                // Type-wide setters for public.html can also change HTTP/HTTPS.
                Some(value) if value.id == HTML => Some(Restriction::HtmlFolderRules),
                Some(value)
                    if matches!(
                        value.id.as_str(),
                        "public.item"
                            | "public.content"
                            | "public.data"
                            | "public.text"
                            | "public.plain-text"
                    ) || !value.extensions.contains(&extension) =>
                {
                    Some(Restriction::BroadType)
                }
                Some(value)
                    if (extension == "pdf" && value.id != "com.adobe.pdf")
                        || (extension != "pdf" && !value.text) =>
                {
                    Some(Restriction::DifferentFormat)
                }
                _ => None,
            };
            let id = content_type
                .clone()
                .unwrap_or_else(|| format!("extension:{extension}"));
            if let Some(row) = rows.iter_mut().find(|row| row.id == id) {
                row.extensions.insert(extension);
                row.restriction = row.restriction.or(restriction);
                continue;
            }
            let (name, system_extensions) = resolved
                .map(|value| (value.name, value.extensions))
                .unwrap_or_default();
            rows.push(TypeRow {
                id,
                content_type,
                name,
                extensions: BTreeSet::from([extension]),
                system_extensions,
                filenames: Vec::new(),
                restriction,
            });
        }
        if !family.names.is_empty() {
            rows.push(TypeRow {
                id: "filenames".into(),
                content_type: None,
                name: String::new(),
                extensions: BTreeSet::new(),
                system_extensions: BTreeSet::new(),
                filenames: family.names,
                restriction: Some(Restriction::FilenameOnly),
            });
        }
    }
    // A declaration's tags can include aliases whose preferred system type is
    // different. Rebuild this effective scope on every write preflight as well.
    for row in &mut rows {
        row.system_extensions.retain(|extension| {
            resolved_types
                .entry(extension.clone())
                .or_insert_with(|| platform.resolve(extension))
                .as_ref()
                .is_some_and(|resolved| resolved.stable && resolved.id == row.id)
        });
    }
    rows
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Status {
    Waiting,
    Pending,
    Confirmed,
    AlreadyCurrent,
    Observed,
    Unconfirmed,
    Cancelled,
    Denied,
    Failed,
    TargetUnavailable,
    NotSent,
    Changed,
    Busy,
    HistoryUnavailable,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report {
    operation_id: String,
    status: Status,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AppOption {
    handler_id: String,
    name: String,
    location: Option<String>,
    quick_file: bool,
    previous: bool,
    current: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CatalogRow {
    row_id: String,
    content_type: Option<String>,
    name: String,
    extensions: BTreeSet<String>,
    system_extensions: BTreeSet<String>,
    filenames: Vec<String>,
    restriction: Option<Restriction>,
    current: Option<AppOption>,
    roles_differ: bool,
    pending: bool,
    activity: Option<Report>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    catalog_revision: String,
    rows: Vec<CatalogRow>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetRequest {
    operation_id: String,
    row_id: String,
    catalog_revision: String,
    expected_handler: Option<String>,
    handler_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Completion {
    Confirmed,
    Unconfirmed,
    Cancelled,
    Denied,
    Failed,
    TargetUnavailable,
    NotSent,
    Changed,
}
impl Completion {
    fn status(self) -> Status {
        match self {
            Self::Confirmed => Status::Confirmed,
            Self::Unconfirmed => Status::Unconfirmed,
            Self::Cancelled => Status::Cancelled,
            Self::Denied => Status::Denied,
            Self::Failed => Status::Failed,
            Self::TargetUnavailable => Status::TargetUnavailable,
            Self::NotSent => Status::NotSent,
            Self::Changed => Status::Changed,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum IntentPhase {
    Prepared,
    // Files written before phases existed cannot prove that dispatch did not happen.
    #[default]
    MayHaveIssued,
    Completed(Completion),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Intent {
    operation_id: String,
    target: Identity,
    previous: Option<Identity>,
    #[serde(default)]
    phase: IntentPhase,
    #[serde(default, skip_serializing)]
    callback_confirmed: bool,
}

#[derive(Clone)]
struct Change {
    request: SetRequest,
    row: TypeRow,
    before: Readback,
    target: App,
    intent: Intent,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Snapshot {
    row: TypeRow,
    readback: Readback,
}
impl Snapshot {
    fn new(row: TypeRow, platform: &impl Platform) -> Self {
        let readback = row
            .content_type
            .as_deref()
            .map(|content_type| platform.current(content_type))
            .unwrap_or_default();
        Self { row, readback }
    }

    fn restriction(&self, installed: Option<&Identity>) -> Option<Restriction> {
        self.row.restriction.or_else(|| {
            if self.readback.disagrees {
                Some(Restriction::ConflictingDefaults)
            } else if installed.is_none() {
                Some(Restriction::InstalledReleaseRequired)
            } else {
                None
            }
        })
    }
}

struct Receipt {
    request: SetRequest,
    report: Report,
}

#[derive(Default)]
struct State {
    revision: String,
    installed: Option<Identity>,
    rows: Vec<Snapshot>,
    current_ids: BTreeMap<String, String>,
    choices: BTreeMap<String, Vec<(String, App)>>,
    history: Option<history::History>,
    history_dirty: bool,
    history_retry_scheduled: bool,
    active: BTreeMap<String, String>,
    activity: BTreeMap<String, (Report, Option<Identity>)>,
    receipts: VecDeque<Receipt>,
}
impl State {
    fn invalidate(&mut self) {
        self.revision = id();
        self.choices.clear();
    }

    fn set_rows(&mut self, rows: Vec<Snapshot>, installed: Option<&Identity>) {
        if self.rows == rows && self.installed.as_ref() == installed {
            return;
        }
        // Preview handles must never carry over to a writable catalog.
        self.installed = installed.cloned();
        let fresh: BTreeMap<_, _> = rows
            .iter()
            .filter(|entry| entry.readback.finder.is_some())
            .map(|entry| (entry.row.id.clone(), id()))
            .collect();
        self.current_ids = fresh;
        self.rows = rows;
        self.invalidate();
    }

    fn record(&mut self, row: &str, report: Report, applied: Option<Identity>) {
        for receipt in &mut self.receipts {
            if receipt.report.operation_id == report.operation_id {
                receipt.report = report.clone();
                break;
            }
        }
        self.activity.insert(row.into(), (report, applied));
    }

    fn has_active(&self, change: &Change) -> bool {
        self.active.get(&change.row.id) == Some(&change.request.operation_id)
    }

    fn is_pending(&self, row: &str) -> bool {
        self.active.contains_key(row)
            || self
                .history
                .as_ref()
                .is_some_and(|history| history.pending.contains_key(row))
    }

    fn history_unavailable(&self) -> bool {
        self.history.is_none() || self.history_dirty
    }

    fn flush_history(&mut self, root: &Path) -> Result<()> {
        if self.history_dirty {
            self.history
                .as_ref()
                .ok_or("ASSOCIATION_HISTORY_UNAVAILABLE")?
                .write(root)
                .map_err(|_| "ASSOCIATION_HISTORY_UNAVAILABLE")?;
            self.history_dirty = false;
        }
        Ok(())
    }

    fn intent_mut(&mut self, change: &Change) -> Option<&mut Intent> {
        self.history
            .as_mut()?
            .pending
            .get_mut(&change.row.id)
            .filter(|intent| intent.operation_id == change.request.operation_id)
    }

    fn mark_may_have_issued(&mut self, root: &Path, change: &Change) -> Result<()> {
        if !self.has_active(change) {
            return Err("ASSOCIATION_OPERATION_GONE");
        }
        let intent = self
            .intent_mut(change)
            .filter(|intent| intent.phase == IntentPhase::Prepared)
            .ok_or("ASSOCIATION_OPERATION_GONE")?;
        intent.phase = IntentPhase::MayHaveIssued;
        self.history_dirty = true;
        self.flush_history(root)
    }

    fn finish(&mut self, root: &Path, change: &Change, outcome: Completion) {
        if !self.has_active(change) {
            return;
        }
        let Some(intent) = self.intent_mut(change) else {
            return;
        };
        intent.phase = IntentPhase::Completed(outcome);
        self.history_dirty = true;
        self.active.remove(&change.row.id);
        self.record(
            &change.row.id,
            change.report(outcome.status()),
            (outcome == Completion::Confirmed).then(|| change.intent.target.clone()),
        );
        self.compact_history(root);
    }

    fn confirm_readback(&mut self, root: &Path, change: &Change) {
        if let Some(intent) = self
            .intent_mut(change)
            .filter(|intent| intent.phase == IntentPhase::Completed(Completion::Unconfirmed))
        {
            intent.phase = IntentPhase::Completed(Completion::Confirmed);
            self.history_dirty = true;
            self.compact_history(root);
        }
    }

    fn compact_history(&mut self, root: &Path) {
        // Preserve known outcomes in memory until their write succeeds. Once
        // durable, the outcome remains recoverable if compaction is interrupted.
        if self.flush_history(root).is_err() {
            return;
        }
        let Some(history) = &mut self.history else {
            return;
        };
        let finished: Vec<_> = history
            .pending
            .iter()
            .filter_map(|(row, intent)| match intent.phase {
                IntentPhase::Completed(outcome) if outcome != Completion::Unconfirmed => {
                    Some((row.clone(), intent.clone(), outcome))
                }
                _ => None,
            })
            .collect();
        for (row, intent, outcome) in &finished {
            history.complete(row, &intent.operation_id, *outcome == Completion::Confirmed);
        }
        for (row, intent, outcome) in finished {
            self.history_dirty = true;
            self.record(
                &row,
                Report {
                    operation_id: intent.operation_id,
                    status: outcome.status(),
                },
                (outcome == Completion::Confirmed).then_some(intent.target),
            );
        }
        let _ = self.flush_history(root);
    }

    fn reconcile(&mut self, root: &Path, platform: &impl Platform) {
        if self.history.is_none() {
            self.history = history::History::read(root).ok();
        }
        if self.flush_history(root).is_err() {
            return;
        }
        let Some(history) = &mut self.history else {
            return;
        };
        let mut reports = Vec::new();
        for (row, intent) in &mut history.pending {
            let active = self.active.get(row);
            let current = self
                .rows
                .iter()
                .find(|entry| entry.row.id == *row && entry.row.restriction.is_none());
            let matches_target =
                current.is_some_and(|entry| entry.readback.matches(&intent.target));
            let status = match intent.phase {
                IntentPhase::Prepared if active.is_none() => {
                    intent.phase = IntentPhase::Completed(Completion::NotSent);
                    self.history_dirty = true;
                    continue;
                }
                IntentPhase::MayHaveIssued => {
                    if active.is_some()
                        && !self.activity.get(row).is_some_and(|(report, _)| {
                            active == Some(&intent.operation_id)
                                && report.operation_id == intent.operation_id
                                && matches!(report.status, Status::Pending | Status::Observed)
                        })
                    {
                        continue;
                    }
                    // Finder can independently select the same app. Retain the
                    // intent and its exclusion until a callback establishes the outcome.
                    if matches_target {
                        Status::Observed
                    } else if active.is_some() {
                        Status::Pending
                    } else {
                        Status::Unconfirmed
                    }
                }
                IntentPhase::Completed(Completion::Unconfirmed) if matches_target => {
                    intent.phase = IntentPhase::Completed(Completion::Confirmed);
                    self.history_dirty = true;
                    continue;
                }
                IntentPhase::Completed(Completion::Unconfirmed)
                    if current
                        .is_some_and(|entry| entry.readback.identity() != Some(&intent.target))
                        && !platform
                            .candidates(row)
                            .iter()
                            .any(|app| app.identity == intent.target) =>
                {
                    // The successful callback already ended the native request.
                    // A different copy with the same bundle ID cannot settle it.
                    intent.phase = IntentPhase::Completed(Completion::TargetUnavailable);
                    self.history_dirty = true;
                    continue;
                }
                IntentPhase::Completed(Completion::Unconfirmed) => Status::Unconfirmed,
                _ => continue,
            };
            let report = Report {
                operation_id: intent.operation_id.clone(),
                status,
            };
            reports.push((row.clone(), report));
        }
        for (row, report) in reports {
            self.record(&row, report, None);
        }
        self.compact_history(root);
    }
}

fn id() -> String {
    Uuid::new_v4().to_string()
}

impl Change {
    fn report(&self, status: Status) -> Report {
        self.request.report(status)
    }

    fn still_current(&self, platform: &impl Platform) -> bool {
        type_rows(platform)
            .into_iter()
            .find(|row| row.id == self.row.id)
            .as_ref()
            == Some(&self.row)
            && platform.current(&self.row.id) == self.before
            && platform
                .candidates(&self.row.id)
                .iter()
                .any(|app| app.identity == self.target.identity)
    }
}
impl SetRequest {
    fn report(&self, status: Status) -> Report {
        Report {
            operation_id: self.operation_id.clone(),
            status,
        }
    }
}

pub struct FileAssociations {
    root: PathBuf,
    state: Mutex<State>,
}
impl FileAssociations {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            state: Mutex::new(State::default()),
        }
    }

    fn catalog(&self, platform: &impl Platform, installed: Option<&Identity>) -> Result<Catalog> {
        let mut state = self.state.lock().map_err(|_| "ASSOCIATION_UNAVAILABLE")?;
        state.set_rows(
            type_rows(platform)
                .into_iter()
                .map(|row| Snapshot::new(row, platform))
                .collect(),
            installed,
        );
        if installed.is_some() {
            state.reconcile(&self.root, platform);
        }
        let rows = state
            .rows
            .iter()
            .map(|entry| {
                let row = &entry.row;
                let current = entry.readback.finder.as_ref().map(|app| {
                    option(
                        app,
                        state.current_ids[&row.id].clone(),
                        installed == Some(&app.identity),
                        None,
                        true,
                        app.identity.bundle_id == IDENTIFIER && Some(&app.identity) != installed,
                    )
                });
                let activity = state.activity.get(&row.id).and_then(|(report, applied)| {
                    applied
                        .as_ref()
                        .is_none_or(|target| {
                            entry.row.restriction.is_none() && entry.readback.matches(target)
                        })
                        .then(|| report.clone())
                });
                CatalogRow {
                    row_id: row.id.clone(),
                    content_type: row.content_type.clone(),
                    name: row.name.clone(),
                    extensions: row.extensions.clone(),
                    system_extensions: row.system_extensions.clone(),
                    filenames: row.filenames.clone(),
                    restriction: entry.restriction(installed).or(state
                        .history_unavailable()
                        .then_some(Restriction::HistoryUnavailable)),
                    current,
                    roles_differ: entry.readback.roles_differ,
                    pending: state.is_pending(&row.id),
                    activity,
                }
            })
            .collect();
        Ok(Catalog {
            catalog_revision: state.revision.clone(),
            rows,
        })
    }

    fn handlers(
        &self,
        platform: &impl Platform,
        installed: Option<&Identity>,
        row: &str,
        revision: &str,
    ) -> Result<Vec<AppOption>> {
        let mut state = self.state.lock().map_err(|_| "ASSOCIATION_UNAVAILABLE")?;
        if state.revision != revision
            || state.installed.as_ref() != installed
            || (installed.is_some() && state.history_unavailable())
        {
            return Err("ASSOCIATION_CHANGED");
        }
        let row_data = state
            .rows
            .iter()
            .find(|entry| entry.row.id == row)
            .ok_or("ASSOCIATION_ROW_UNKNOWN")?;
        if !matches!(
            row_data.restriction(installed),
            None | Some(Restriction::InstalledReleaseRequired)
        ) {
            return Err("ASSOCIATION_READ_ONLY");
        }
        let row_data = row_data.clone();
        let previous = state
            .history
            .as_ref()
            .and_then(|history| history.previous.get(row))
            .cloned();
        let mut apps = platform.candidates(row);
        apps.retain(|app| {
            app.identity.bundle_id != IDENTIFIER
                || (installed.is_none_or(|identity| app.identity == *identity)
                    && platform.claims(&app.identity, &row_data.row))
        });
        let choices = state.choices.entry(row.to_owned()).or_default();
        // Stable IDs within one catalog snapshot, including if a chooser is reopened.
        *choices = apps
            .into_iter()
            .map(|app| {
                let key = choices
                    .iter()
                    .find(|(_, old)| old.identity == app.identity)
                    .map(|(key, _)| key.clone())
                    .unwrap_or_else(id);
                (key, app)
            })
            .collect();
        Ok(choices
            .iter()
            .map(|(key, app)| {
                let duplicate = choices
                    .iter()
                    .filter(|(_, other)| other.name == app.name)
                    .nth(1)
                    .is_some();
                option(
                    app,
                    key.clone(),
                    app.identity.bundle_id == IDENTIFIER,
                    previous.as_ref(),
                    row_data.readback.identity() == Some(&app.identity),
                    duplicate,
                )
            })
            .collect())
    }

    fn begin(
        &self,
        platform: &impl Platform,
        installed: Option<&Identity>,
        request: SetRequest,
    ) -> Result<std::result::Result<Change, Report>> {
        if Uuid::parse_str(&request.operation_id).is_err() {
            return Err("ASSOCIATION_OPERATION_INVALID");
        }
        let installed = installed.ok_or("INSTALLED_RELEASE_REQUIRED")?;
        let mut state = self.state.lock().map_err(|_| "ASSOCIATION_UNAVAILABLE")?;
        if let Some(saved) = state
            .receipts
            .iter()
            .find(|saved| saved.request.operation_id == request.operation_id)
        {
            return if saved.request == request {
                Ok(Err(saved.report.clone()))
            } else {
                Err("ASSOCIATION_OPERATION_REUSED")
            };
        }

        if state.history.as_ref().is_some_and(|history| {
            history.pending.iter().any(|(row, intent)| {
                row != &request.row_id && intent.operation_id == request.operation_id
            })
        }) {
            return Err("ASSOCIATION_OPERATION_REUSED");
        }
        let prepare = (|| {
            if state.is_pending(&request.row_id) {
                return Err(Status::Busy);
            }
            if state.revision != request.catalog_revision
                || state.installed.as_ref() != Some(installed)
                || state.current_ids.get(&request.row_id) != request.expected_handler.as_ref()
            {
                return Err(Status::Changed);
            }
            let entry = state
                .rows
                .iter()
                .find(|entry| entry.row.id == request.row_id)
                .ok_or(Status::Changed)?;
            if state.history_unavailable() {
                return Err(Status::HistoryUnavailable);
            }
            if entry.restriction(Some(installed)).is_some() {
                return Err(Status::Changed);
            }
            let target = state
                .choices
                .get(&request.row_id)
                .and_then(|choices| choices.iter().find(|(key, _)| key == &request.handler_id))
                .map(|(_, app)| app.clone())
                .ok_or(Status::Changed)?;
            let previous = (target.identity == *installed)
                .then(|| {
                    entry
                        .readback
                        .identity()
                        .filter(|identity| identity.bundle_id != IDENTIFIER)
                        .cloned()
                })
                .flatten();
            let change = Change {
                row: entry.row.clone(),
                before: entry.readback.clone(),
                intent: Intent {
                    operation_id: request.operation_id.clone(),
                    target: target.identity.clone(),
                    previous,
                    phase: IntentPhase::Prepared,
                    callback_confirmed: false,
                },
                request: request.clone(),
                target,
            };
            if !change.still_current(platform) {
                state.invalidate();
                return Err(Status::Changed);
            }
            if change.before.matches(&change.target.identity) {
                return Err(Status::AlreadyCurrent);
            }
            let history = state.history.as_mut().ok_or(Status::HistoryUnavailable)?;
            history
                .pending
                .insert(request.row_id.clone(), change.intent.clone());
            state.history_dirty = true;
            state
                .flush_history(&self.root)
                .map_err(|_| Status::HistoryUnavailable)?;
            state
                .active
                .insert(request.row_id.clone(), request.operation_id.clone());
            state.invalidate();
            Ok(change)
        })();

        let status = prepare.as_ref().err().copied().unwrap_or(Status::Waiting);
        let report = request.report(status);
        if state.receipts.len() >= 256 {
            // Any receipt this evicts that issued a request already invalidated its catalog.
            state.receipts.pop_front();
        }
        state.receipts.push_back(Receipt {
            request,
            report: report.clone(),
        });
        if let Ok(change) = &prepare {
            state.record(&change.row.id, report.clone(), None);
        }
        Ok(prepare.map_err(|_| report))
    }
}

fn option(
    app: &App,
    handler_id: String,
    quick_file: bool,
    previous: Option<&Identity>,
    current: bool,
    show_path: bool,
) -> AppOption {
    AppOption {
        handler_id,
        name: app.name.clone(),
        location: show_path.then(|| app.identity.path.clone()),
        quick_file,
        current,
        previous: previous == Some(&app.identity) && !current,
    }
}

/// Keep the retired flag out of ordinary argument/file handling.
pub fn retired_cli(args: impl Iterator<Item = std::ffi::OsString>) -> bool {
    args.into_iter()
        .any(|arg| arg == "--quickfile-setup-file-associations-only")
}

#[cfg(test)]
#[path = "../../tests/platform/associations.rs"]
mod tests;
