//! Share authorization uses the current registration and its pinned directory.
use super::*;
use crate::{
    immutable_snapshot::{AuthorizedSnapshotSource, FileStamp, SnapshotKind, MAX_PDF, MAX_TEXT},
    share::{
        adapter::{MessageAttachment, ShareResource},
        agent_task::AgentTask,
        contracts::{ShareAction, ShareErrorCode, ShareFailure},
    },
};
use std::sync::{atomic::AtomicBool, Arc};

impl Broker {
    pub(crate) fn check_share_file(&self, id: &str, owner: &str) -> Result<(), ShareFailure> {
        self.with_share_file(id, owner, |_, _, _| Ok(()))
    }

    /// Keep the document gate through transaction admission to dispatch. The
    /// adapter runs after the gate is released so saving and closing can continue.
    pub(crate) fn prepare_share_file<T>(
        &self,
        id: &str,
        owner: &str,
        action: ShareAction,
        source_base_version: Option<&str>,
        prepare: impl FnOnce(ShareResource) -> Result<T, ShareFailure>,
        admit: impl FnOnce() -> Result<(), ShareFailure>,
    ) -> Result<T, ShareFailure> {
        self.with_share_file(id, owner, |name, source, stamp| {
            let snapshot = self
                .snapshot_storage()
                .map_err(|code| ShareFailure::file(&code))?
                .capture(&source, &AtomicBool::new(false))
                .map_err(|e| ShareFailure::file(e.0))?;
            if snapshot.version().file != stamp {
                return Err(ShareErrorCode::FileChanged.into());
            }
            if let Some(token) = source_base_version {
                let inner = self.inner.lock().map_err(|_| ShareErrorCode::Internal)?;
                let actual = super::active_document::disk_version(snapshot.version());
                let matches_baseline = inner.text.bases.get(token).is_some_and(|baseline| {
                    baseline.document_id == id && baseline.owner == owner
                        && baseline.retained && baseline.version == actual
                });
                if !matches_baseline {
                    return Err(ShareErrorCode::FileChanged.into());
                }
            }
            let resource = match action {
                ShareAction::MessageCompose => {
                    ShareResource::Message(Arc::new(MessageAttachment::new(name, snapshot)))
                }
                ShareAction::AgentDraft | ShareAction::AgentRun => {
                    ShareResource::Agent(Arc::new(AgentTask::stage(&name, &snapshot)?))
                }
            };
            let encoded = prepare(resource)?;
            source
                .verify_current(&stamp)
                .map_err(|e| ShareFailure::file(e.0))?;
            admit()?;
            Ok(encoded)
        })
    }

    fn with_share_file<T>(
        &self,
        id: &str,
        owner: &str,
        run: impl FnOnce(
            std::ffi::OsString,
            AuthorizedSnapshotSource,
            FileStamp,
        ) -> Result<T, ShareFailure>,
    ) -> Result<T, ShareFailure> {
        let gate = self
            .document_gate(id)
            .map_err(|code| ShareFailure::file(&code))?;
        let _guard = gate.lock().map_err(|_| ShareErrorCode::Internal)?;
        let (path, parent, name, kind, identity) = {
            let inner = self.inner.lock().map_err(|_| ShareErrorCode::Internal)?;
            Self::check_text_owner(&inner, id, owner).map_err(|code| ShareFailure::file(&code))?;
            let document = &inner.documents[id];
            (
                document.path.clone(),
                document
                    .parent
                    .try_clone()
                    .map_err(|_| ShareErrorCode::FileForbidden)?,
                document.name.clone(),
                SnapshotKind::Attachment {
                    limit: if document.kind == "pdf" {
                        MAX_PDF
                    } else {
                        MAX_TEXT
                    },
                },
                document.identity,
            )
        };
        let parent_path = path
            .parent()
            .ok_or(ShareErrorCode::FileForbidden)?
            .to_path_buf();
        let source = AuthorizedSnapshotSource::from_authorized_parent(
            parent,
            parent_path,
            name.clone(),
            kind,
        )
        .map_err(|error| ShareFailure::file(error.0))?;
        let stamp = source
            .current_stamp()
            .map_err(|error| ShareFailure::file(error.0))?;
        if stamp.identity != identity {
            return Err(ShareErrorCode::FileReplaced.into());
        }
        run(name, source, stamp)
    }
}
