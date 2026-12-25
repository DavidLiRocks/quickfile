use crate::{broker::Broker, error::ReaderError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const MAX_SESSION_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SAFE: u64 = 9_007_199_254_740_991;

pub fn valid_preview_event_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|value| value.get_version_num() == 4 && value.to_string() == id)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Anchor {
    #[serde(deserialize_with = "required_option")]
    id: Option<String>,
    ratio: f64,
    fallback_ratio: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "mode", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Zoom {
    FitWidth,
    FitPage,
    Fixed { value: f64 },
}

// Older v2 sessions omit text zoom. Keep the default off disk as well.
fn default_zoom_percent() -> u16 {
    100
}

fn is_default_zoom_percent(value: &u16) -> bool {
    *value == default_zoom_percent()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ViewState {
    Pdf {
        page: u64,
        page_ratio: f64,
        zoom: Zoom,
    },
    Markdown {
        mode: String,
        wrap: bool,
        #[serde(default = "default_zoom_percent", skip_serializing_if = "is_default_zoom_percent")]
        zoom_percent: u16,
        code_preview_formatting: bool,
        source_line: u64,
        source_line_ratio: f64,
        source_x: f64,
        preview: Anchor,
        preview_x: f64,
        driver: String,
        sync_enabled: bool,
        split_ratio: f64,
    },
    Text {
        mode: String,
        wrap: bool,
        #[serde(default = "default_zoom_percent", skip_serializing_if = "is_default_zoom_percent")]
        zoom_percent: u16,
        code_preview_formatting: bool,
        source_line: u64,
        source_line_ratio: f64,
        source_x: f64,
        preview: Anchor,
        preview_x: f64,
        driver: String,
        sync_enabled: bool,
        split_ratio: f64,
    },
    Code {
        mode: String,
        wrap: bool,
        #[serde(default = "default_zoom_percent", skip_serializing_if = "is_default_zoom_percent")]
        zoom_percent: u16,
        code_preview_formatting: bool,
        source_line: u64,
        source_line_ratio: f64,
        source_x: f64,
        preview: Anchor,
        preview_x: f64,
        driver: String,
        sync_enabled: bool,
        split_ratio: f64,
    },
    Html {
        mode: String,
        wrap: bool,
        #[serde(default = "default_zoom_percent", skip_serializing_if = "is_default_zoom_percent")]
        zoom_percent: u16,
        split_ratio: f64,
        code_preview_formatting: bool,
        anchor: Anchor,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Layout {
    sidebar_visible: bool,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    sidebar_auto_expand: Option<bool>,
    outline_visible: bool,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    outline_auto: Option<bool>,
    sidebar_width: f64,
    outline_width: f64,
    window_width: f64,
    window_height: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Fingerprint {
    size: u64,
    modified_ms: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionDocument {
    pub id: String,
    #[serde(deserialize_with = "required_option")]
    pub file_ref: Option<String>,
    pub kind: String,
    #[serde(deserialize_with = "required_option")]
    language: Option<String>,
    group: String,
    added_at: f64,
    added_sequence: u64,
    group_joined_at: f64,
    #[serde(deserialize_with = "required_option")]
    pinned_at: Option<f64>,
    #[serde(deserialize_with = "required_option")]
    pin_order: Option<u64>,
    last_activated_at: f64,
    last_activated_order: u64,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    fingerprint: Option<Fingerprint>,
    view_state: ViewState,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionSnapshot {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preview_receipts: Vec<String>,
    schema_version: u32,
    pub revision: u64,
    #[serde(deserialize_with = "required_option")]
    pub active_document_id: Option<String>,
    pub documents: Vec<SessionDocument>,
    layout: Layout,
    order: ReadingOrder,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiskDocument {
    id: String,
    path: PathBuf,
    kind: String,
    #[serde(deserialize_with = "required_option")]
    language: Option<String>,
    group: String,
    added_at: f64,
    added_sequence: u64,
    group_joined_at: f64,
    #[serde(deserialize_with = "required_option")]
    pinned_at: Option<f64>,
    #[serde(deserialize_with = "required_option")]
    pin_order: Option<u64>,
    last_activated_at: f64,
    last_activated_order: u64,
    #[serde(
        default,
        deserialize_with = "present_value",
        skip_serializing_if = "Option::is_none"
    )]
    fingerprint: Option<Fingerprint>,
    view_state: ViewState,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiskSnapshot {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    preview_receipts: Vec<String>,
    schema_version: u32,
    revision: u64,
    #[serde(deserialize_with = "required_option")]
    active_document_id: Option<String>,
    documents: Vec<DiskDocument>,
    layout: Layout,
    order: ReadingOrder,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadingOrder {
    pinned_ids: Vec<String>,
    reading_ids: Vec<String>,
}

fn required_option<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(deserializer)
}

fn present_value<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredReference {
    id: String,
    file_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    registration_id: Option<String>,
    display_name: String,
    display_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<ReaderError>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pending: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub snapshot: SessionSnapshot,
    references: Vec<RestoredReference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<ReaderError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bulk: Option<RestoreBulk>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreBulk {
    progress: crate::contracts03::bulk::BulkProgress,
    document_ids: Vec<String>,
}

struct Inner {
    revision: u64,
    restored: bool,
    writable: bool,
    last_content: Option<Vec<u8>>,
    committed_refs: Option<HashMap<String,String>>,
}
pub struct SessionStore {
    root: PathBuf,
    inner: Mutex<Inner>,
}

impl SessionSnapshot {
    pub fn empty() -> Self {
        Self {
            preview_receipts: Vec::new(),
            schema_version: 2,
            revision: 0,
            active_document_id: None,
            documents: Vec::new(),
            order: ReadingOrder {
                pinned_ids: Vec::new(),
                reading_ids: Vec::new(),
            },
            layout: Layout {
                sidebar_visible: false,
                sidebar_auto_expand: Some(true),
                outline_visible: false,
                outline_auto: Some(true),
                sidebar_width: 228.0,
                outline_width: 216.0,
                window_width: 1180.0,
                window_height: 800.0,
            },
        }
    }
    fn validate(&mut self) -> Result<(), String> {
        if self.schema_version != 2 {
            return Err("SESSION_VERSION".into());
        }
        if self.revision > MAX_SAFE {
            return Err("SESSION_CORRUPT".into());
        }
        if self.preview_receipts.len() > 128
            || self.preview_receipts.iter().collect::<HashSet<_>>().len() != self.preview_receipts.len()
            || self.preview_receipts.iter().any(|id| !valid_preview_event_id(id)) {
            return Err("SESSION_CORRUPT".into());
        }
        let mut ids = HashSet::new();
        let mut sequences = HashSet::new();
        for doc in &mut self.documents {
            if !Broker::valid_document_language(&doc.kind, doc.language.as_deref())
                || !matches!(doc.group.as_str(), "reading" | "pinned")
                || (doc.group == "pinned") != doc.pinned_at.is_some()
                || !finite_nonnegative(doc.added_at)
                || !finite_nonnegative(doc.group_joined_at)
                || doc.added_sequence == 0
                || doc.added_sequence > MAX_SAFE
                || !sequences.insert(doc.added_sequence)
                || !valid_id(&doc.id)
                || !ids.insert(doc.id.clone())
                || doc.last_activated_order > MAX_SAFE
                || !finite_nonnegative(doc.last_activated_at)
                || doc.pinned_at.is_some_and(|at| !finite_nonnegative(at))
                || doc
                    .pin_order
                    .is_some_and(|order| order == 0 || order > MAX_SAFE)
                || (doc.pinned_at.is_some() != doc.pin_order.is_some())
                || doc.file_ref.as_ref().is_some_and(|value| !valid_id(value))
            {
                return Err("SESSION_CORRUPT".into());
            }
            if let Some(fp) = &doc.fingerprint {
                if fp.size > MAX_SAFE || !fp.modified_ms.is_finite() {
                    return Err("SESSION_CORRUPT".into());
                }
            }
            match &mut doc.view_state {
                ViewState::Markdown {
                    mode, split_ratio, zoom_percent, ..
                }
                | ViewState::Html {
                    mode, split_ratio, zoom_percent, ..
                }
                | ViewState::Text {
                    mode, split_ratio, zoom_percent, ..
                }
                | ViewState::Code {
                    mode, split_ratio, zoom_percent, ..
                } => {
                    if !matches!(mode.as_str(), "source" | "preview" | "split")
                        || !matches!(*zoom_percent, 50 | 75 | 90 | 100 | 110 | 125 | 150 | 175 | 200)
                    {
                        return Err("SESSION_CORRUPT".into());
                    }
                    ratio(split_ratio)?;
                }
                ViewState::Pdf { .. } => {}
            }
            match (&doc.kind[..], &mut doc.view_state) {
                (
                    "pdf",
                    ViewState::Pdf {
                        page,
                        page_ratio,
                        zoom,
                    },
                ) => {
                    if *page == 0 || *page > MAX_SAFE {
                        return Err("SESSION_CORRUPT".into());
                    }
                    *page = (*page).min(1000);
                    ratio(page_ratio)?;
                    if let Zoom::Fixed { value } = zoom {
                        if !value.is_finite() {
                            return Err("SESSION_CORRUPT".into());
                        }
                        *value = value.clamp(0.5, 2.0);
                    }
                }
                (
                    "markdown",
                    ViewState::Markdown {
                        source_line,
                        source_line_ratio,
                        source_x,
                        preview,
                        preview_x,
                        driver,
                        split_ratio,
                        ..
                    },
                )
                | (
                    "text",
                    ViewState::Text {
                        source_line,
                        source_line_ratio,
                        source_x,
                        preview,
                        preview_x,
                        driver,
                        split_ratio,
                        ..
                    },
                )
                | (
                    "code",
                    ViewState::Code {
                        source_line,
                        source_line_ratio,
                        source_x,
                        preview,
                        preview_x,
                        driver,
                        split_ratio,
                        ..
                    },
                ) => {
                    if *source_line > MAX_SAFE
                        || !finite_nonnegative(*source_x)
                        || !finite_nonnegative(*preview_x)
                        || !matches!(driver.as_str(), "source" | "preview")
                    {
                        return Err("SESSION_CORRUPT".into());
                    }
                    *source_line = (*source_line).min(49_999);
                    ratio(source_line_ratio)?;
                    ratio(split_ratio)?;
                    validate_anchor(preview)?;
                }
                ("html", ViewState::Html { anchor, .. }) => validate_anchor(anchor)?,
                _ => return Err("SESSION_CORRUPT".into()),
            }
        }
        if self
            .active_document_id
            .as_ref()
            .is_some_and(|id| !ids.contains(id))
            || (!self.documents.is_empty() && self.active_document_id.is_none())
        {
            return Err("SESSION_CORRUPT".into());
        }
        if !self.layout.window_width.is_finite() || !self.layout.window_height.is_finite() {
            return Err("SESSION_CORRUPT".into());
        }
        self.layout.window_width = self.layout.window_width.max(800.0);
        self.layout.window_height = self.layout.window_height.max(560.0);
        if !self.layout.sidebar_width.is_finite()
            || self.layout.sidebar_width <= 0.0
            || !self.layout.outline_width.is_finite()
            || self.layout.outline_width <= 0.0
        {
            return Err("SESSION_CORRUPT".into());
        }
        let ordered: Vec<_> = self
            .order
            .pinned_ids
            .iter()
            .chain(&self.order.reading_ids)
            .collect();
        let pinned_ids: HashSet<_> = self.order.pinned_ids.iter().collect();
        let reading_ids: HashSet<_> = self.order.reading_ids.iter().collect();
        if ordered.len() != ids.len()
            || ordered.iter().copied().collect::<HashSet<_>>().len() != ids.len()
            || ordered.iter().any(|id| !ids.contains(*id))
            || self.documents.iter().any(|doc| {
                !(if doc.group == "pinned" {
                    &pinned_ids
                } else {
                    &reading_ids
                })
                .contains(&doc.id)
            })
        {
            return Err("SESSION_CORRUPT".into());
        }
        Ok(())
    }
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && !value.contains('\0')
}
fn finite_nonnegative(value: f64) -> bool {
    value.is_finite() && value >= 0.0
}
fn ratio(value: &mut f64) -> Result<(), String> {
    if !value.is_finite() {
        return Err("SESSION_CORRUPT".into());
    }
    *value = value.clamp(0.0, 1.0);
    Ok(())
}
fn validate_anchor(anchor: &mut Anchor) -> Result<(), String> {
    if anchor.id.as_ref().is_some_and(|id| !valid_id(id)) {
        return Err("SESSION_CORRUPT".into());
    }
    ratio(&mut anchor.ratio)?;
    ratio(&mut anchor.fallback_ratio)
}

#[cfg(test)]
pub fn identity_salt(root: &Path) -> Result<Vec<u8>, String> {
    fs::create_dir_all(root).map_err(|_| "SESSION_WRITE_FAILED")?;
    let path = root.join("identity-salt-v1");
    match fs::read(&path) {
        Ok(bytes) if bytes.len() == 32 => return Ok(bytes),
        Ok(_) => return Err("SESSION_CORRUPT".into()),
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return Err("SESSION_WRITE_FAILED".into())
        }
        Err(_) => {}
    }
    let bytes = [
        Uuid::new_v4().as_bytes().as_slice(),
        Uuid::new_v4().as_bytes().as_slice(),
    ]
    .concat();
    let mut options = crate::native_fs::private_options();
    options.write(true).create_new(true);
    let mut file = options.open(path).map_err(|_| "SESSION_WRITE_FAILED")?;
    file.write_all(&bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| "SESSION_WRITE_FAILED")?;
    Ok(bytes)
}

impl SessionStore {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            inner: Mutex::new(Inner {
                revision: 0,
                restored: false,
                writable: true,
                last_content: None,
                committed_refs: None,
            }),
        }
    }
    fn target(&self) -> PathBuf {
        self.root.join("session-v2.json")
    }

    #[cfg(test)]
    pub fn restore(&self, broker: &Broker) -> Result<RestoreResult, String> {
        self.restore_inner(broker, None)
    }
    pub fn restore_bulk(
        &self,
        broker: &Broker,
        service: &crate::broker::bulk_open::BulkOpenService,
        stamp: crate::broker::bulk_open::IntentStamp,
    ) -> Result<RestoreResult, String> {
        self.restore_inner(broker, Some((service, stamp)))
    }
    fn restore_inner(
        &self,
        broker: &Broker,
        bulk: Option<(
            &crate::broker::bulk_open::BulkOpenService,
            crate::broker::bulk_open::IntentStamp,
        )>,
    ) -> Result<RestoreResult, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if inner.restored {
            return Err("SESSION_ALREADY_RESTORED".into());
        }
        let loaded = self.read_disk(broker);
        let disk = match loaded {
            Ok(value) => value,
            Err(code) => {
                // A recovery result is never authorization to replace the source with an empty session.
                inner.writable = false;
                let source = if self.target().exists() {
                    self.target()
                } else {
                    self.root.join("session-v1.json")
                };
                let backup = self
                    .root
                    .join(format!("session.recovery-{}.json", Uuid::new_v4()));
                let _ = backup_copy(&source, &backup);
                inner.restored = true;
                return Ok(RestoreResult {
                    snapshot: SessionSnapshot::empty(),
                    references: Vec::new(),
                    warning: Some(ReaderError::new(&code, "session", "session-restore")),
                    bulk: None,
                });
            }
        };
        let Some(disk) = disk else {
            inner.restored = true;
            return Ok(RestoreResult {
                snapshot: SessionSnapshot::empty(),
                references: Vec::new(),
                warning: None,
                bulk: None,
            });
        };
        let paths: Vec<_> = disk
            .documents
            .iter()
            .map(|doc| (doc.id.clone(), doc.path.clone(), doc.kind.clone()))
            .collect();
        let documents = disk
            .documents
            .into_iter()
            .map(|doc| SessionDocument {
                id: doc.id,
                file_ref: None,
                kind: doc.kind,
                language: doc.language,
                group: doc.group,
                added_at: doc.added_at,
                added_sequence: doc.added_sequence,
                group_joined_at: doc.group_joined_at,
                pinned_at: doc.pinned_at,
                pin_order: doc.pin_order,
                last_activated_at: doc.last_activated_at,
                last_activated_order: doc.last_activated_order,
                fingerprint: doc.fingerprint,
                view_state: doc.view_state,
            })
            .collect();
        let mut snapshot = SessionSnapshot {
            preview_receipts: disk.preview_receipts.clone(),
            schema_version: disk.schema_version,
            revision: disk.revision,
            active_document_id: disk.active_document_id,
            documents,
            layout: disk.layout,
            order: disk.order,
        };
        snapshot.validate()?;
        // Validate the whole disk file before registering a single reference.
        for (id, path, _) in &paths {
            if broker.identity(path) != *id {
                return Err("SESSION_CORRUPT".into());
            }
        }
        if let Some((service, stamp)) = bulk {
            let mut ordered = paths;
            if let Some(active) = &snapshot.active_document_id {
                if let Some(index) = ordered.iter().position(|(id, _, _)| id == active) {
                    let item = ordered.remove(index);
                    ordered.insert(0, item);
                }
            }
            let mut inputs = Vec::new();
            let mut document_ids = Vec::new();
            let languages: HashMap<_, _> = snapshot
                .documents
                .iter()
                .map(|doc| (doc.id.as_str(), doc.language.as_deref()))
                .collect();
            for (id, path, kind) in &ordered {
                let language = languages.get(id.as_str()).ok_or("SESSION_CORRUPT")?;
                if !Broker::path_matches_type(path, kind, *language) {
                    return Err("SESSION_CORRUPT".into());
                }
                inputs.push(path.clone());
                document_ids.push(id.clone());
            }
            let progress = if inputs.is_empty() {
                None
            } else {
                Some(service.begin(stamp, inputs)?)
            };
            let mut references = Vec::new();
            let paths_by_id: HashMap<_, _> = ordered
                .iter()
                .map(|(id, path, kind)| (id.as_str(), (path, kind)))
                .collect();
            for doc in &mut snapshot.documents {
                let (path, kind) = paths_by_id.get(doc.id.as_str()).ok_or("SESSION_CORRUPT")?;
                let existing = broker.reserve_session_metadata(&doc.id, path, kind)?;
                let (file_ref, registration_id) = match existing {
                    Some((file_ref, owner)) => (Some(file_ref), Some(owner)),
                    None => (None, None),
                };
                doc.file_ref.clone_from(&file_ref);
                references.push(RestoredReference {
                    id: doc.id.clone(),
                    file_ref,
                    registration_id,
                    display_name: path
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned(),
                    display_path: crate::native_fs::display_path(path),
                    error: None,
                    pending: true,
                });
            }
            inner.revision = snapshot.revision;
            inner.restored = true;
            return Ok(RestoreResult {
                snapshot,
                references,
                warning: None,
                bulk: progress.map(|progress| RestoreBulk {
                    progress,
                    document_ids,
                }),
            });
        }
        let mut references = Vec::new();
        for (doc, (_, path, kind)) in snapshot.documents.iter_mut().zip(paths) {
            let (file_ref, registration_id, error) =
                match broker.restore_binding(&doc.id, &path, &kind) {
                    Ok(binding) => (Some(binding.file_ref), Some(binding.registration_id), None),
                    Err(code) => {
                        broker.reserve_missing(&doc.id, &path, &kind)?;
                        (
                            None,
                            None,
                            Some(ReaderError::new(&code, "document", "session-restore")),
                        )
                    }
                };
            doc.file_ref.clone_from(&file_ref);
            references.push(RestoredReference {
                id: doc.id.clone(),
                file_ref,
                registration_id,
                display_name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                display_path: crate::native_fs::display_path(&path),
                error,
                pending: false,
            });
        }
        inner.revision = snapshot.revision;
        inner.restored = true;
        Ok(RestoreResult {
            snapshot,
            references,
            warning: None,
            bulk: None,
        })
    }

    fn read_disk(&self, broker: &Broker) -> Result<Option<DiskSnapshot>, String> {
        let source = match fs::symlink_metadata(self.target()) {
            Ok(_) => self.target(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                self.root.join("session-v1.json")
            }
            Err(_) => return Err("SESSION_CORRUPT".into()),
        };
        let mut file = match crate::native_fs::open_private_file(&source) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("SESSION_CORRUPT".into()),
        };
        if file.metadata().map_err(|_| "SESSION_CORRUPT")?.len() > MAX_SESSION_BYTES {
            return Err("SESSION_CORRUPT".into());
        }
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_SESSION_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "SESSION_CORRUPT")?;
        if bytes.len() as u64 > MAX_SESSION_BYTES {
            return Err("SESSION_CORRUPT".into());
        }
        let (disk, migrating) = decode_disk(&bytes, broker, migration_time())?;
        if migrating {
            let content = serde_json::to_vec(&disk).map_err(|_| "SESSION_WRITE_FAILED")?;
            // A unique create_new backup preserves exact original bytes without overwriting any earlier copy.
            let digest = format!("{:x}", Sha256::digest(&bytes));
            backup_bytes(
                &self.root.join(format!(
                    "session-v1.backup-{digest}-{}.json",
                    Uuid::new_v4()
                )),
                &bytes,
            )?;
            atomic_write(&self.target(), &content)?;
        }
        Ok(Some(disk))
    }

    pub fn save(&self, broker:&Broker,snapshot:SessionSnapshot)->Result<u64,String>{self.save_with_publication(broker,snapshot).map(|(revision,_)|revision)}
    pub fn has_preview_receipt(&self, id: &str) -> bool {
        self.inner.lock().ok().and_then(|inner| {
            inner.last_content.as_ref().and_then(|bytes| serde_json::from_slice::<serde_json::Value>(bytes).ok())
        }).and_then(|value| value.get("previewReceipts").and_then(|v| v.as_array()).map(|ids| ids.iter().any(|v| v.as_str() == Some(id)))).unwrap_or(false)
    }
    pub fn save_with_publication(&self, broker: &Broker, mut snapshot: SessionSnapshot) -> Result<(u64,HashMap<String,String>), String> {
        snapshot.validate()?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        if !inner.restored || !inner.writable {
            return Err("SESSION_WRITE_FAILED".into());
        }
        if snapshot.revision < inner.revision || snapshot.revision == 0 {
            return Err("SESSION_REVISION".into());
        }
        let committed_refs:HashMap<String,String> = snapshot.documents.iter().filter_map(|doc|doc.file_ref.clone().map(|reference|(doc.id.clone(),reference))).collect();
        let documents = snapshot
            .documents
            .into_iter()
            .map(|doc| {
                let path = broker.binding_path(&doc.id, doc.file_ref.as_deref(), &doc.kind)?;
                if !Broker::path_matches_type(&path, &doc.kind, doc.language.as_deref()) {
                    return Err("SESSION_CORRUPT".into());
                }
                Ok(DiskDocument {
                    id: doc.id,
                    path,
                    kind: doc.kind,
                    language: doc.language,
                    group: doc.group,
                    added_at: doc.added_at,
                    added_sequence: doc.added_sequence,
                    group_joined_at: doc.group_joined_at,
                    pinned_at: doc.pinned_at,
                    pin_order: doc.pin_order,
                    last_activated_at: doc.last_activated_at,
                    last_activated_order: doc.last_activated_order,
                    fingerprint: doc.fingerprint,
                    view_state: doc.view_state,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let disk = DiskSnapshot {
            preview_receipts: snapshot.preview_receipts,
            schema_version: 2,
            revision: snapshot.revision,
            active_document_id: snapshot.active_document_id,
            documents,
            layout: snapshot.layout,
            order: snapshot.order,
        };
        let content = serde_json::to_vec(&disk).map_err(|_| "SESSION_WRITE_FAILED")?;
        if content.len() as u64 > MAX_SESSION_BYTES {
            return Err("SESSION_WRITE_FAILED".into());
        }
        if disk.revision == inner.revision {
            return if inner.last_content.as_ref() == Some(&content) {
                inner.committed_refs = Some(committed_refs.clone());
                Ok((inner.revision,committed_refs))
            } else {
                Err("SESSION_REVISION".into())
            };
        }
        atomic_write(&self.target(), &content)?;
        inner.revision = disk.revision;
        inner.last_content = Some(content);
        inner.committed_refs = Some(committed_refs.clone());
        Ok((inner.revision,committed_refs))
    }
    /// Verify the exact committed revision used by the current close barrier.
    #[cfg(target_os = "macos")]
    pub fn has_close_revision(&self, revision: u64) -> bool {
        self.inner.lock().is_ok_and(|state| state.restored && state.writable && state.revision == revision)
    }
    /// Only an acknowledged atomic save creates this proof. Restore metadata
    /// alone is not proof that newly ACKed owners were published and saved.
    pub fn committed_bulk_publication(&self, required:u64)->Result<(u64,HashMap<String,String>),String>{
        let inner=self.inner.lock().map_err(|_|"INTERNAL")?;
        if required==0||!inner.restored||!inner.writable||inner.revision<required{return Err("BULK_SESSION_UNCOMMITTED".into());}
        Ok((inner.revision,inner.committed_refs.clone().ok_or("BULK_SESSION_UNCOMMITTED")?))
    }
}

// Pure validation: migration must never call restore/read_disk on the legacy root,
// because v1 restore publishes backups and v2 files there.
#[allow(dead_code)]
pub(crate) fn validate_migration_session(
    bytes: &[u8],
    salt: &[u8],
    at: f64,
) -> Result<Vec<u8>, String> {
    if salt.len() != 32 || bytes.len() as u64 > MAX_SESSION_BYTES || !finite_nonnegative(at) {
        return Err("SESSION_CORRUPT".into());
    }
    let (disk, _) = decode_disk(bytes, &Broker::with_salt(salt.to_vec()), at)?;
    serde_json::to_vec(&disk).map_err(|_| "SESSION_CORRUPT".into())
}

fn decode_disk(bytes: &[u8], broker: &Broker, at: f64) -> Result<(DiskSnapshot, bool), String> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "SESSION_CORRUPT")?;
    let migrating = match value
        .get("schemaVersion")
        .and_then(serde_json::Value::as_u64)
    {
        Some(1) => true,
        Some(2) => false,
        _ => return Err("SESSION_VERSION".into()),
    };
    let value = if migrating {
        migrate_v1(value, at)?
    } else {
        value
    };
    let mut disk: DiskSnapshot = serde_json::from_value(value).map_err(|_| "SESSION_CORRUPT")?;
    for doc in &disk.documents {
        if !doc.path.is_absolute()
            || broker.identity(&doc.path) != doc.id
            || !Broker::path_matches_type(&doc.path, &doc.kind, doc.language.as_deref())
        {
            return Err("SESSION_CORRUPT".into());
        }
    }
    // Validate runtime fields here so every malformed file takes the backup path.
    let mut probe = SessionSnapshot {
        preview_receipts: disk.preview_receipts.clone(),
        schema_version: disk.schema_version,
        revision: disk.revision,
        active_document_id: disk.active_document_id.clone(),
        layout: disk.layout.clone(),
        order: disk.order.clone(),
        documents: disk
            .documents
            .iter()
            .map(|doc| SessionDocument {
                id: doc.id.clone(),
                file_ref: None,
                kind: doc.kind.clone(),
                language: doc.language.clone(),
                group: doc.group.clone(),
                added_at: doc.added_at,
                added_sequence: doc.added_sequence,
                group_joined_at: doc.group_joined_at,
                pinned_at: doc.pinned_at,
                pin_order: doc.pin_order,
                last_activated_at: doc.last_activated_at,
                last_activated_order: doc.last_activated_order,
                fingerprint: doc.fingerprint.clone(),
                view_state: doc.view_state.clone(),
            })
            .collect(),
    };
    probe.validate()?;
    disk.layout = probe.layout;
    for (doc, normalized) in disk.documents.iter_mut().zip(probe.documents) {
        doc.view_state = normalized.view_state;
    }
    Ok((disk, migrating))
}

fn migration_time() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as f64
}

fn backup_copy(source: &Path, target: &Path) -> Result<(), String> {
    let mut source = crate::native_fs::open_private_file(source).map_err(|_| "SESSION_WRITE_FAILED")?;
    let mut options = crate::native_fs::private_options();
    options.write(true).create_new(true);
    let mut file = options.open(target).map_err(|_| "SESSION_WRITE_FAILED")?;
    std::io::copy(&mut source, &mut file)
        .and_then(|_| file.sync_all())
        .map_err(|_| "SESSION_WRITE_FAILED")?;
    crate::native_fs::sync_directory(target.parent().ok_or("SESSION_WRITE_FAILED")?)
        .map_err(|_| "SESSION_WRITE_FAILED".into())
}

fn backup_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut options = crate::native_fs::private_options();
    options.write(true).create_new(true);
    let mut file = options.open(target).map_err(|_| "SESSION_WRITE_FAILED")?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|_| "SESSION_WRITE_FAILED")?;
    crate::native_fs::sync_directory(target.parent().ok_or("SESSION_WRITE_FAILED")?)
        .map_err(|_| "SESSION_WRITE_FAILED".into())
}

fn legacy_object<'a>(
    value: &'a mut serde_json::Value,
    keys: &[&str],
) -> Result<&'a mut serde_json::Map<String, serde_json::Value>, String> {
    let object = value.as_object_mut().ok_or("SESSION_CORRUPT")?;
    if object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err("SESSION_CORRUPT".into());
    }
    Ok(object)
}

fn migrate_v1(mut value: serde_json::Value, at: f64) -> Result<serde_json::Value, String> {
    use serde_json::json;
    if !finite_nonnegative(at) {
        return Err("SESSION_CORRUPT".into());
    }
    let root = legacy_object(
        &mut value,
        &[
            "schemaVersion",
            "revision",
            "activeDocumentId",
            "documents",
            "layout",
        ],
    )?;
    let docs = root
        .get_mut("documents")
        .and_then(serde_json::Value::as_array_mut)
        .ok_or("SESSION_CORRUPT")?;
    for doc in docs.iter_mut() {
        let doc = legacy_object(
            doc,
            &[
                "id",
                "path",
                "kind",
                "pinnedAt",
                "pinOrder",
                "lastActivatedAt",
                "lastActivatedOrder",
                "fingerprint",
                "viewState",
            ],
        )?;
        if !matches!(
            doc.get("kind").and_then(serde_json::Value::as_str),
            Some("pdf" | "markdown" | "html")
        ) {
            return Err("SESSION_CORRUPT".into());
        }
        let kind = doc["kind"].as_str().ok_or("SESSION_CORRUPT")?.to_owned();
        let pinned = !doc.get("pinnedAt").ok_or("SESSION_CORRUPT")?.is_null();
        if pinned && !doc["pinnedAt"].as_f64().is_some_and(finite_nonnegative) {
            return Err("SESSION_CORRUPT".into());
        }
        if let Some(order) = doc.get("pinOrder").filter(|order| !order.is_null()) {
            if !pinned
                || !order
                    .as_u64()
                    .is_some_and(|order| order > 0 && order <= MAX_SAFE)
            {
                return Err("SESSION_CORRUPT".into());
            }
        }
        if !doc
            .get("lastActivatedAt")
            .and_then(serde_json::Value::as_f64)
            .is_some_and(finite_nonnegative)
            || !doc
                .get("lastActivatedOrder")
                .and_then(serde_json::Value::as_u64)
                .is_some_and(|order| order <= MAX_SAFE)
            || !doc
                .get("id")
                .and_then(serde_json::Value::as_str)
                .is_some_and(valid_id)
        {
            return Err("SESSION_CORRUPT".into());
        }
        doc.entry("pinOrder").or_insert(serde_json::Value::Null);
        let view = doc.get_mut("viewState").ok_or("SESSION_CORRUPT")?;
        let keys: &[&str] = match kind.as_str() {
            "pdf" => &["kind", "page", "pageRatio", "zoom"],
            "html" => &["kind", "anchor"],
            _ => &[
                "kind",
                "sourceLine",
                "sourceLineRatio",
                "sourceX",
                "preview",
                "previewX",
                "driver",
                "syncEnabled",
                "splitRatio",
            ],
        };
        let view = legacy_object(view, keys)?;
        if kind != "pdf" {
            view.insert(
                "mode".into(),
                json!(if kind == "html" { "preview" } else { "split" }),
            );
            view.insert("wrap".into(), json!(true));
            view.insert("codePreviewFormatting".into(), json!(false));
            if kind == "html" {
                view.insert("splitRatio".into(), json!(0.5));
            }
        }
        doc.insert("language".into(), serde_json::Value::Null);
        doc.insert(
            "group".into(),
            json!(if pinned { "pinned" } else { "reading" }),
        );
        doc.insert("addedAt".into(), json!(at));
        doc.insert("groupJoinedAt".into(), json!(at));
    }
    let mut pinned: Vec<usize> = (0..docs.len())
        .filter(|i| !docs[*i]["pinnedAt"].is_null())
        .collect();
    let compare_id = |a: &usize, b: &usize| docs[*a]["id"].as_str().cmp(&docs[*b]["id"].as_str());
    if pinned.iter().any(|i| docs[*i]["pinOrder"].is_null()) {
        pinned.sort_by(|a, b| {
            docs[*a]["pinnedAt"]
                .as_f64()
                .unwrap()
                .total_cmp(&docs[*b]["pinnedAt"].as_f64().unwrap())
                .then(compare_id(a, b))
        });
        for (index, i) in pinned.iter().enumerate() {
            docs[*i]["pinOrder"] = json!(index + 1);
        }
    }
    pinned.sort_by(|a, b| {
        docs[*a]["pinOrder"]
            .as_u64()
            .cmp(&docs[*b]["pinOrder"].as_u64())
            .then_with(|| {
                docs[*a]["pinnedAt"]
                    .as_f64()
                    .unwrap()
                    .total_cmp(&docs[*b]["pinnedAt"].as_f64().unwrap())
            })
            .then_with(|| docs[*a]["id"].as_str().cmp(&docs[*b]["id"].as_str()))
    });
    let mut reading: Vec<usize> = (0..docs.len())
        .filter(|i| docs[*i]["pinnedAt"].is_null())
        .collect();
    reading.sort_by(|a, b| {
        docs[*b]["lastActivatedOrder"]
            .as_u64()
            .cmp(&docs[*a]["lastActivatedOrder"].as_u64())
            .then_with(|| {
                docs[*b]["lastActivatedAt"]
                    .as_f64()
                    .unwrap()
                    .total_cmp(&docs[*a]["lastActivatedAt"].as_f64().unwrap())
            })
            .then_with(|| docs[*a]["id"].as_str().cmp(&docs[*b]["id"].as_str()))
    });
    let order = json!({"pinnedIds": pinned.iter().map(|i| docs[*i]["id"].clone()).collect::<Vec<_>>(),
        "readingIds": reading.iter().map(|i| docs[*i]["id"].clone()).collect::<Vec<_>>()});
    for (sequence, i) in pinned.iter().chain(&reading).enumerate() {
        docs[*i]["addedSequence"] = json!(sequence + 1);
    }
    let layout = legacy_object(
        root.get_mut("layout").ok_or("SESSION_CORRUPT")?,
        &[
            "sidebarVisible",
            "outlineVisible",
            "windowWidth",
            "windowHeight",
        ],
    )?;
    layout.insert("sidebarWidth".into(), json!(228));
    layout.insert("outlineWidth".into(), json!(216));
    root.insert("order".into(), order);
    root.insert("schemaVersion".into(), json!(2));
    Ok(value)
}

pub(crate) fn atomic_write(target: &Path, content: &[u8]) -> Result<(), String> {
    let root = target.parent().ok_or("SESSION_WRITE_FAILED")?;
    fs::create_dir_all(root).map_err(|_| "SESSION_WRITE_FAILED")?;
    let temporary = root.join(format!(".session-{}.tmp", Uuid::new_v4()));
    let result = (|| {
        let mut options = crate::native_fs::private_options();
        options.write(true).create_new(true);
        let mut file = options.open(&temporary)?;
        file.write_all(content)?;
        file.sync_all()?;
        drop(file);
        crate::native_fs::replace_private_file(&temporary, target)?;
        crate::native_fs::sync_directory(root)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result.map_err(|_| "SESSION_WRITE_FAILED".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn pdf_fit_modes_round_trip() {
        for mode in ["fit-page", "fit-width"] {
            let raw = json!({"kind":"pdf","page":3,"pageRatio":0.0,"zoom":{"mode":mode}});
            let view: ViewState = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(serde_json::to_value(view).unwrap(), raw);
        }
    }

    fn root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("quickfile-session-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        root
    }
    fn document(root: &Path, broker: &Broker) -> SessionSnapshot {
        let path = root.join("sample.md");
        fs::write(&path, b"# document").unwrap();
        let binding = broker.register_document(&path).unwrap();
        serde_json::from_value(json!({
            "schemaVersion": 2, "revision": 1, "activeDocumentId": binding.id,
            "order": { "pinnedIds": [binding.id], "readingIds": [] },
            "documents": [{
                "id": binding.id, "fileRef": binding.file_ref, "kind": "markdown",
                "language": null, "group": "pinned", "addedAt": 1.0, "groupJoinedAt": 1.0, "addedSequence": 1,
                "pinnedAt": 10.0, "pinOrder": 1, "lastActivatedAt": 20.0, "lastActivatedOrder": 5,
                "viewState": { "kind": "markdown", "sourceLine": 12, "sourceLineRatio": 0.2, "sourceX": 7.0,
                    "preview": { "id": "heading", "ratio": 0.3, "fallbackRatio": 0.4 }, "previewX": 8.0,
                    "mode": "split", "wrap": true, "codePreviewFormatting": false, "driver": "preview", "syncEnabled": false, "splitRatio": 0.6 }
            }],
            "layout": { "sidebarWidth": 310.0, "outlineWidth": 270.0, "sidebarVisible": false, "outlineVisible": true, "windowWidth": 1180.0, "windowHeight": 800.0 }
        })).unwrap()
    }

    #[test]
    fn shared_legacy_fixture_preserves_old_visible_order_and_preferences() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../tests/fixtures/session/v1-order.json"))
                .unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let migrated = migrate_v1(
                case["source"].clone(),
                fixture["migrationAt"].as_f64().unwrap(),
            )
            .unwrap();
            assert_eq!(migrated["order"], case["expected"]);
            assert_eq!(migrated["activeDocumentId"], "c");
            assert_eq!(migrated["layout"]["sidebarWidth"], 228);
            assert_eq!(migrated["layout"]["outlineWidth"], 216);
            let docs = migrated["documents"].as_array().unwrap();
            let mut sequences = HashSet::new();
            for doc in docs {
                assert!(sequences.insert(doc["addedSequence"].as_u64().unwrap()));
                assert_eq!(doc["addedAt"].as_f64(), fixture["migrationAt"].as_f64());
                assert_eq!(doc["viewState"]["mode"], "split");
                assert_eq!(doc["viewState"]["sourceLine"], 12);
                assert_eq!(doc["viewState"]["splitRatio"], 0.63);
                assert_eq!(doc["viewState"]["syncEnabled"], false);
            }
        }
    }

    fn legacy_disk(root: &Path, broker: &Broker) -> Vec<u8> {
        let store = SessionStore::new(root.to_owned());
        store.restore(broker).unwrap();
        store.save(broker, document(root, broker)).unwrap();
        let mut raw: serde_json::Value =
            serde_json::from_slice(&fs::read(store.target()).unwrap()).unwrap();
        raw["schemaVersion"] = json!(1);
        raw.as_object_mut().unwrap().remove("order");
        for key in ["sidebarWidth", "outlineWidth"] {
            raw["layout"].as_object_mut().unwrap().remove(key);
        }
        for doc in raw["documents"].as_array_mut().unwrap() {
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
        fs::remove_file(store.target()).unwrap();
        let bytes = serde_json::to_vec(&raw).unwrap();
        fs::write(root.join("session-v1.json"), &bytes).unwrap();
        bytes
    }

    #[test]
    fn actual_v1_migration_is_atomic_idempotent_and_keeps_original_and_existing_backups() {
        let root = root();
        let salt = vec![2; 32];
        let broker = Broker::with_salt(salt.clone());
        let original = legacy_disk(&root, &broker);
        let previous_backup = root.join("session-v1.backup-previous.json");
        fs::write(&previous_backup, b"previous backup").unwrap();
        let migrated = SessionStore::new(root.clone())
            .restore(&Broker::with_salt(salt.clone()))
            .unwrap();
        assert!(migrated.warning.is_none());
        assert_eq!(migrated.snapshot.schema_version, 2);
        assert_eq!(
            migrated.snapshot.order.pinned_ids,
            vec![migrated.snapshot.documents[0].id.clone()]
        );
        assert_eq!(fs::read(root.join("session-v1.json")).unwrap(), original);
        assert_eq!(fs::read(previous_backup).unwrap(), b"previous backup");
        let migrated_bytes = fs::read(root.join("session-v2.json")).unwrap();
        assert!(fs::read_dir(&root).unwrap().flatten().any(|entry| entry
            .file_name()
            .to_string_lossy()
            .starts_with("session-v1.backup-")
            && fs::read(entry.path()).is_ok_and(|bytes| bytes == original)));
        let file_count = fs::read_dir(&root).unwrap().count();
        let again = SessionStore::new(root.clone())
            .restore(&Broker::with_salt(salt))
            .unwrap();
        assert_eq!(
            again.snapshot.documents[0].added_at,
            migrated.snapshot.documents[0].added_at
        );
        assert_eq!(again.snapshot.order, migrated.snapshot.order);
        assert_eq!(again.snapshot.layout.sidebar_width, 228.0);
        assert_eq!(
            fs::read(root.join("session-v2.json")).unwrap(),
            migrated_bytes
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), file_count);
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn text_views_roundtrip_zoom_language_preferences_and_widths() {
        let root = root();
        let salt = vec![5; 32];
        let broker = Broker::with_salt(salt.clone());
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let mut raw = serde_json::to_value(document(&root, &broker)).unwrap();
        assert!(raw["documents"][0]["viewState"].get("zoomPercent").is_none());
        raw["documents"][0]["viewState"]["zoomPercent"] = json!(125);
        raw["layout"]["sidebarAutoExpand"] = json!(false);
        raw["layout"]["outlineAuto"] = json!(true);
        let template = raw["documents"][0].clone();
        let mut reading = Vec::new();
        for (i, (name, kind, language, mode, zoom)) in [
            ("code.tsx", "code", Some("tsx"), "source", 200),
            ("notes.txt", "text", None, "preview", 90),
            ("page.html", "html", None, "split", 50),
        ]
        .into_iter()
        .enumerate()
        {
            let path = root.join(name);
            fs::write(&path, b"document").unwrap();
            let binding = broker.register_document(&path).unwrap();
            let mut doc = template.clone();
            doc["id"] = json!(binding.id);
            doc["fileRef"] = json!(binding.file_ref);
            doc["kind"] = json!(kind);
            doc["language"] = json!(language);
            doc["addedSequence"] = json!(i + 2);
            doc["group"] = json!("reading");
            doc["pinnedAt"] = serde_json::Value::Null;
            doc["pinOrder"] = serde_json::Value::Null;
            let mut view = doc["viewState"].clone();
            view["kind"] = json!(kind);
            view["mode"] = json!(mode);
            view["wrap"] = json!(false);
            view["splitRatio"] = json!(0.37);
            view["codePreviewFormatting"] = json!(kind == "code");
            if kind == "html" {
                let anchor = view["preview"].clone();
                view = json!({"kind":"html","anchor":anchor,"mode":mode,"wrap":false,"splitRatio":0.37,"codePreviewFormatting":false});
            }
            view["zoomPercent"] = json!(zoom);
            doc["viewState"] = view;
            reading.push(binding.id);
            raw["documents"].as_array_mut().unwrap().push(doc);
        }
        raw["order"]["readingIds"] = json!(reading);
        let expected: SessionSnapshot = serde_json::from_value(raw).unwrap();
        store.save(&broker, expected.clone()).unwrap();
        let restored = SessionStore::new(root.clone())
            .restore(&Broker::with_salt(salt))
            .unwrap()
            .snapshot;
        assert_eq!(restored.order, expected.order);
        assert_eq!(restored.layout, expected.layout);
        for (doc, original) in restored.documents.iter().zip(expected.documents) {
            assert_eq!(doc.language, original.language);
            assert_eq!(doc.view_state, original.view_state);
        }
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn future_v2_takes_precedence_over_legacy_and_locks_all_writes() {
        let root = root();
        let broker = Broker::with_salt(vec![3; 32]);
        let legacy = legacy_disk(&root, &broker);
        let bytes = br#"{"schemaVersion":99,"preserve":"future content"}"#;
        fs::write(root.join("session-v2.json"), bytes).unwrap();
        let store = SessionStore::new(root.clone());
        let restored = store.restore(&broker).unwrap();
        assert_eq!(restored.warning.unwrap().code, "SESSION_VERSION");
        let mut empty = SessionSnapshot::empty();
        empty.revision = 1;
        assert_eq!(
            store.save(&broker, empty).unwrap_err(),
            "SESSION_WRITE_FAILED"
        );
        assert_eq!(fs::read(root.join("session-v2.json")).unwrap(), bytes);
        assert_eq!(fs::read(root.join("session-v1.json")).unwrap(), legacy);
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn v2_rejects_array_language_metadata_and_preference_corruption_before_writing() {
        let root = root();
        let broker = Broker::with_salt(vec![4; 32]);
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let snapshot = document(&root, &broker);
        store.save(&broker, snapshot.clone()).unwrap();
        let committed = fs::read(store.target()).unwrap();
        for mutate in 0..11 {
            let mut invalid = snapshot.clone();
            invalid.revision = 2;
            match mutate {
                0 => invalid
                    .order
                    .pinned_ids
                    .push(invalid.documents[0].id.clone()),
                1 => invalid.order.pinned_ids.clear(),
                2 => invalid.order.pinned_ids[0] = "missing".into(),
                3 => invalid.documents[0].group = "reading".into(),
                4 => invalid.documents[0].language = Some("json".into()),
                5 => invalid.documents[0].added_sequence = 0,
                6 => invalid.documents[0].added_at = -1.0,
                7 => invalid.layout.sidebar_width = 0.0,
                8 => invalid.layout.outline_width = f64::INFINITY,
                9 => {
                    if let ViewState::Markdown { zoom_percent, .. } = &mut invalid.documents[0].view_state {
                        *zoom_percent = 101;
                    }
                }
                _ => {
                    if let ViewState::Markdown { mode, .. } = &mut invalid.documents[0].view_state {
                        *mode = "edit".into();
                    }
                }
            }
            assert_eq!(store.save(&broker, invalid).unwrap_err(), "SESSION_CORRUPT");
            assert_eq!(fs::read(store.target()).unwrap(), committed);
        }
        let mut raw = serde_json::to_value(snapshot).unwrap();
        raw["documents"][0]
            .as_object_mut()
            .unwrap()
            .remove("language");
        assert!(serde_json::from_value::<SessionSnapshot>(raw).is_err());
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn real_disk_round_trip_reissues_references_and_retains_missing_then_closes() {
        let root = root();
        let salt = identity_salt(&root).unwrap();
        assert_eq!(salt, identity_salt(&root).unwrap());
        let broker = Broker::with_salt(salt.clone());
        let store = SessionStore::new(root.clone());
        assert!(store
            .restore(&broker)
            .unwrap()
            .snapshot
            .documents
            .is_empty());
        let mut snapshot = document(&root, &broker);
        let original_ref = snapshot.documents[0].file_ref.clone();
        assert_eq!(store.save(&broker, snapshot.clone()).unwrap(), 1);
        let disk = fs::read_to_string(store.target()).unwrap();
        assert!(!disk.contains("fileRef") && !disk.contains("readToken"));
        // Finder can register a cold-open event before frontend session restore.
        // Restoring the same path must not revoke that queued event's owner.
        let cold_broker = Broker::with_salt(salt.clone());
        let queue = crate::open_events::OpenEventQueue::default();
        let event = queue.reserve("system", 1).unwrap();
        let cold = crate::open_events::OpenEventQueue::register_paths(
            &cold_broker,
            &[root.join("sample.md")],
        );
        let opened = cold.successes[0].document.clone();
        queue.complete(&event, cold).unwrap();
        let cold_restore = SessionStore::new(root.clone())
            .restore(&cold_broker)
            .unwrap();
        assert_eq!(
            cold_restore.references[0].registration_id.as_deref(),
            Some(opened.registration_id.as_str())
        );
        let current = &queue.list().unwrap().events[0].batch.successes[0].document;
        assert!(cold_broker
            .begin_text_read(&current.id, &current.registration_id, 1)
            .is_ok());
        queue.ack(&cold_broker, &event, true).unwrap();
        let next_broker = Broker::with_salt(salt.clone());
        let next_store = SessionStore::new(root.clone());
        let restored = next_store.restore(&next_broker).unwrap();
        assert_ne!(restored.snapshot.documents[0].file_ref, original_ref);
        assert_eq!(
            restored.snapshot.documents[0].view_state,
            snapshot.documents[0].view_state
        );
        assert_eq!(restored.snapshot.documents[0].pinned_at, Some(10.0));
        fs::remove_file(root.join("sample.md")).unwrap();
        let missing_broker = Broker::with_salt(salt);
        let missing_store = SessionStore::new(root.clone());
        let missing = missing_store.restore(&missing_broker).unwrap();
        assert!(missing.snapshot.documents[0].file_ref.is_none());
        assert_eq!(
            missing.references[0].error.as_ref().unwrap().code,
            "FILE_NOT_FOUND"
        );
        snapshot = missing.snapshot;
        snapshot.revision = 2;
        assert_eq!(
            missing_store
                .save(&missing_broker, snapshot.clone())
                .unwrap(),
            2
        );
        snapshot.documents.clear();
        snapshot.order.pinned_ids.clear();
        snapshot.order.reading_ids.clear();
        snapshot.active_document_id = None;
        snapshot.revision = 3;
        assert_eq!(missing_store.save(&missing_broker, snapshot).unwrap(), 3);
        assert!(!fs::read_to_string(missing_store.target())
            .unwrap()
            .contains("sample.md"));
        drop((broker, cold_broker, next_broker, missing_broker));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn low_revision_and_forged_reference_cannot_replace_committed_session() {
        let root = root();
        let broker = Broker::with_salt(vec![9; 32]);
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let mut snapshot = document(&root, &broker);
        snapshot.revision = 2;
        store.save(&broker, snapshot.clone()).unwrap();
        let committed = fs::read(store.target()).unwrap();
        snapshot.revision = 1;
        assert_eq!(
            store.save(&broker, snapshot.clone()).unwrap_err(),
            "SESSION_REVISION"
        );
        snapshot.revision = 3;
        snapshot.documents[0].file_ref = Some("forged-reference".into());
        assert_eq!(
            store.save(&broker, snapshot).unwrap_err(),
            "DOCUMENT_NOT_REGISTERED"
        );
        assert_eq!(committed, fs::read(store.target()).unwrap());
        assert!(serde_json::from_value::<SessionSnapshot>(
            json!({ "schemaVersion": 1, "path": "/etc/passwd" })
        )
        .is_err());
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn single_writer_concurrent_saves_never_regress_disk_revision() {
        let root = root();
        let broker = Arc::new(Broker::with_salt(vec![8; 32]));
        let store = Arc::new(SessionStore::new(root.clone()));
        store.restore(&broker).unwrap();
        let snapshot = document(&root, &broker);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let threads: Vec<_> = [1, 2]
            .into_iter()
            .map(|revision| {
                let (broker, store, barrier, mut snapshot) = (
                    broker.clone(),
                    store.clone(),
                    barrier.clone(),
                    snapshot.clone(),
                );
                std::thread::spawn(move || {
                    snapshot.revision = revision;
                    barrier.wait();
                    store.save(&broker, snapshot)
                })
            })
            .collect();
        for thread in threads {
            let _ = thread.join().unwrap();
        }
        let disk: DiskSnapshot =
            serde_json::from_slice(&fs::read(store.target()).unwrap()).unwrap();
        assert_eq!(disk.revision, 2);
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn corrupt_unknown_and_partial_sessions_are_backed_up_without_overwrite() {
        let root = root();
        for (index, bytes) in [b"{partial".as_slice(), br#"{"schemaVersion":99}"#, br#"{"schemaVersion":1,"revision":1,"documents":[],"activeDocumentId":null,"layout":{"sidebarVisible":true,"outlineVisible":false,"windowWidth":800,"windowHeight":600},"body":"injected"}"#].into_iter().enumerate() {
            let source = root.join("session-v1.json");
            fs::write(&source, bytes).unwrap();
            let store = SessionStore::new(root.clone());
            let broker = Broker::with_salt(vec![1; 32]);
            let restored = store.restore(&broker).unwrap();
            assert!(restored.snapshot.documents.is_empty() && restored.warning.is_some());
            assert_eq!(fs::read(source).unwrap(), bytes);
            let mut empty = SessionSnapshot::empty(); empty.revision = 1;
            assert_eq!(store.save(&broker, empty).unwrap_err(), "SESSION_WRITE_FAILED");
            assert!(!store.target().exists());
            assert_eq!(fs::read_dir(&root).unwrap().count(), index + 2);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_atomic_replace_is_not_acknowledged_and_can_retry() {
        let root = root();
        let broker = Broker::with_salt(vec![5; 32]);
        let store = SessionStore::new(root.clone());
        store.restore(&broker).unwrap();
        let snapshot = document(&root, &broker);
        fs::create_dir(store.target()).unwrap();
        assert_eq!(
            store.save(&broker, snapshot.clone()).unwrap_err(),
            "SESSION_WRITE_FAILED"
        );
        assert_eq!(store.inner.lock().unwrap().revision, 0);
        assert!(!fs::read_dir(&root)
            .unwrap()
            .flatten()
            .any(|entry| entry.file_name().to_string_lossy().ends_with(".tmp")));
        fs::remove_dir(store.target()).unwrap();
        assert_eq!(store.save(&broker, snapshot).unwrap(), 1);
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn m03_1_ten_thousand_metadata_memberships_are_validated_without_disk_reads() {
        let root = root();
        let broker = Broker::with_salt(vec![19; 32]);
        let mut snapshot = document(&root, &broker);
        let template = snapshot.documents[0].clone();
        snapshot.documents.clear();
        snapshot.order.pinned_ids.clear();
        snapshot.order.reading_ids.clear();
        for index in 0..10_000 {
            let mut entry = template.clone();
            entry.id = format!("{index:064x}");
            entry.added_sequence = index + 1;
            let pinned = index < 1_000;
            entry.group = if pinned { "pinned" } else { "reading" }.into();
            entry.pinned_at = pinned.then_some(1.0);
            entry.pin_order = pinned.then_some(index + 1);
            if pinned {
                snapshot.order.pinned_ids.push(entry.id.clone());
            } else {
                snapshot.order.reading_ids.push(entry.id.clone());
            }
            snapshot.documents.push(entry);
        }
        snapshot.active_document_id = Some(snapshot.documents[0].id.clone());
        let start = std::time::Instant::now();
        snapshot.validate().unwrap();
        println!(
            "M03-1 synthetic Rust 10000 metadata validate: {:?}",
            start.elapsed()
        );
        let mut invalid = snapshot.clone();
        invalid.order.reading_ids[0] = invalid.order.pinned_ids[0].clone();
        assert_eq!(invalid.validate().unwrap_err(), "SESSION_CORRUPT");
        let mut invalid = snapshot.clone();
        invalid.documents[9_999].id = invalid.documents[9_998].id.clone();
        assert_eq!(invalid.validate().unwrap_err(), "SESSION_CORRUPT");
        drop(broker);
        fs::remove_dir_all(root).unwrap();
    }
}
