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

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Intent {
    operation_id: String,
    target: Identity,
    previous: Option<Identity>,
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
    rows: Vec<Snapshot>,
    current_ids: BTreeMap<String, String>,
    choices: BTreeMap<String, Vec<(String, App)>>,
    history: Option<history::History>,
    history_failed: bool,
    active: BTreeMap<String, String>,
    activity: BTreeMap<String, (Report, Option<Identity>)>,
    receipts: VecDeque<Receipt>,
}
impl State {
    fn invalidate(&mut self) {
        self.revision = id();
        self.choices.clear();
    }

    fn set_rows(&mut self, rows: Vec<Snapshot>) {
        if self.rows == rows {
            return;
        }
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

    fn finish(&mut self, root: &Path, change: &Change, mut status: Status) {
        let row = &change.row.id;
        if !self.has_active(change) {
            // A timed-out operation can be settled by readback first. Its late
            // callback may confirm that same observation while it is still current.
            if status == Status::Confirmed
                && self.activity.get(row).is_some_and(|(report, _)| {
                    report.operation_id == change.request.operation_id
                        && report.status == Status::Observed
                })
            {
                self.record(
                    row,
                    change.report(status),
                    Some(change.intent.target.clone()),
                );
            }
            return;
        }
        self.active.remove(row);
        let update = (|| {
            let mut next = self
                .history
                .clone()
                .map(Ok)
                .unwrap_or_else(|| history::History::read(root))?;
            let pending = next
                .pending
                .get_mut(row)
                .filter(|intent| intent.operation_id == change.request.operation_id)
                .ok_or("ASSOCIATION_HISTORY_UNAVAILABLE")?;
            if status == Status::Unconfirmed {
                pending.callback_confirmed = true;
            } else {
                next.complete(
                    row,
                    &change.request.operation_id,
                    status == Status::Confirmed,
                );
            }
            self.persist(root, next)
        })();
        if update.is_err() {
            self.history = None;
            self.history_failed = true;
            status = Status::HistoryUnavailable;
        }
        let applied = (status == Status::Confirmed).then(|| change.intent.target.clone());
        self.record(row, change.report(status), applied);
    }

    fn persist(&mut self, root: &Path, next: history::History) -> Result<()> {
        next.write(root)
            .map_err(|_| "ASSOCIATION_HISTORY_UNAVAILABLE")?;
        self.history = Some(next);
        self.history_failed = false;
        Ok(())
    }

    fn reconcile(&mut self, root: &Path) {
        if self.history.is_none() && self.active.is_empty() {
            self.history = history::History::read(root).ok();
            self.history_failed = self.history.is_none();
        }
        let Some(mut next) = self.history.clone() else {
            return;
        };
        let mut observed = Vec::new();
        for (row, intent) in &next.pending {
            let active = self.active.get(row);
            // Before the issue deadline, a matching system default could be
            // external. Wait until the callback or the issued-timeout state.
            if active.is_some()
                && !self.activity.get(row).is_some_and(|(report, _)| {
                    active == Some(&intent.operation_id)
                        && report.operation_id == intent.operation_id
                        && report.status == Status::Pending
                })
            {
                continue;
            }
            let matched = self.rows.iter().any(|entry| {
                entry.row.id == *row
                    && entry.row.restriction.is_none()
                    && entry.readback.matches(&intent.target)
            });
            let status = match (matched, intent.callback_confirmed) {
                (true, true) => Status::Confirmed,
                (true, false) => Status::Observed,
                (false, _) => Status::Unconfirmed,
            };
            let report = Report {
                operation_id: intent.operation_id.clone(),
                status,
            };
            if matched {
                observed.push((row.clone(), intent.target.clone(), report));
            } else if active.is_none() {
                self.activity.entry(row.clone()).or_insert((report, None));
            }
        }
        if observed.is_empty() {
            return;
        }
        for (row, _, report) in &observed {
            next.complete(row, &report.operation_id, true);
        }
        if self.persist(root, next).is_err() {
            self.history_failed = true;
            return;
        }
        for (row, target, report) in observed {
            if self.active.get(&row) == Some(&report.operation_id) {
                self.active.remove(&row);
            }
            self.record(&row, report, Some(target));
        }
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
        );
        if installed.is_some() {
            state.reconcile(&self.root);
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
                        installed,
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
                        .history_failed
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
        let installed = installed.ok_or("INSTALLED_RELEASE_REQUIRED")?;
        let mut state = self.state.lock().map_err(|_| "ASSOCIATION_UNAVAILABLE")?;
        if state.revision != revision || state.history_failed {
            return Err("ASSOCIATION_CHANGED");
        }
        let row_data = state
            .rows
            .iter()
            .find(|entry| entry.row.id == row)
            .ok_or("ASSOCIATION_ROW_UNKNOWN")?;
        if row_data.restriction(Some(installed)).is_some() {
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
                || (app.identity == *installed && platform.claims(&app.identity, &row_data.row))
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
                    Some(installed),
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
                || state.current_ids.get(&request.row_id) != request.expected_handler.as_ref()
            {
                return Err(Status::Changed);
            }
            let entry = state
                .rows
                .iter()
                .find(|entry| entry.row.id == request.row_id)
                .ok_or(Status::Changed)?;
            if state.history_failed {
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
            let mut next = state.history.clone().ok_or(Status::HistoryUnavailable)?;
            next.pending
                .insert(request.row_id.clone(), change.intent.clone());
            if state.persist(&self.root, next).is_err() {
                state.history = None;
                state.history_failed = true;
                return Err(Status::HistoryUnavailable);
            }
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
    installed: Option<&Identity>,
    previous: Option<&Identity>,
    current: bool,
    show_path: bool,
) -> AppOption {
    AppOption {
        handler_id,
        name: app.name.clone(),
        location: show_path.then(|| app.identity.path.clone()),
        quick_file: installed == Some(&app.identity),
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
