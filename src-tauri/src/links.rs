use super::*;
use serde::Serialize;
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(super) enum LinkTarget {
    Local(PathBuf),
    External(String),
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkDescriptor {
    link_id: String,
    kind: &'static str,
}

impl Broker {
    pub fn register_link(
        &self,
        read_token: &str,
        reference: &str,
    ) -> Result<LinkDescriptor, String> {
        if reference.len() > 16 * 1024 || reference.chars().any(char::is_control) {
            return Err("LINK_REJECTED".into());
        }
        let target = if let Ok(url) = url::Url::parse(reference) {
            if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
                return Err("LINK_REJECTED".into());
            }
            LinkTarget::External(url.into())
        } else {
            LinkTarget::Local(resources::relative_path(reference).map_err(|_| "LINK_REJECTED")?)
        };
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let lease = inner.scope_mut(read_token)?;
        let link_id = Uuid::new_v4().to_string();
        let kind = match target {
            LinkTarget::Local(_) => "local",
            LinkTarget::External(_) => "external",
        };
        lease.links.insert(link_id.clone(), target);
        Ok(LinkDescriptor { link_id, kind })
    }

    pub fn link_gesture(&self, read_token: &str, link_id: &str) -> Result<String, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let lease = inner.scope_mut(read_token)?;
        if !lease.links.contains_key(link_id) {
            return Err("LINK_REJECTED".into());
        }
        lease
            .gestures
            .retain(|_, (_, time)| time.elapsed() < Duration::from_secs(5));
        let gesture = Uuid::new_v4().to_string();
        lease
            .gestures
            .insert(gesture.clone(), (link_id.into(), Instant::now()));
        Ok(gesture)
    }

    fn consume_link(
        &self,
        read_token: &str,
        link_id: &str,
        gesture: &str,
    ) -> Result<LinkTarget, String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let lease = inner.scope_mut(read_token)?;
        let (target, time) = lease.gestures.remove(gesture).ok_or("GESTURE_REQUIRED")?;
        if target != link_id || time.elapsed() >= Duration::from_secs(5) {
            return Err("GESTURE_REQUIRED".into());
        }
        lease
            .links
            .get(link_id)
            .cloned()
            .ok_or("LINK_REJECTED".into())
    }

    pub fn external_link(
        &self,
        read_token: &str,
        link_id: &str,
        gesture: &str,
    ) -> Result<String, String> {
        match self.consume_link(read_token, link_id, gesture)? {
            LinkTarget::External(url) => Ok(url),
            _ => Err("LINK_REJECTED".into()),
        }
    }

    pub fn resolve_document_link(
        &self,
        read_token: &str,
        link_id: &str,
        gesture: &str,
    ) -> Result<RegisteredDto, String> {
        let path = self.resolve_document_link_path(read_token, link_id, gesture)?;
        self.register_document(&path)
    }

    /// Native-only consumed navigation authority. Bulk staging performs the
    /// filesystem checks, and ACK acquires ownership; passive scope is unchanged.
    pub fn resolve_document_link_path(
        &self,
        read_token: &str,
        link_id: &str,
        gesture: &str,
    ) -> Result<PathBuf, String> {
        let LinkTarget::Local(relative) = self.consume_link(read_token, link_id, gesture)? else {
            return Err("LINK_REJECTED".into());
        };
        let path = {
            let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            let lease = inner.scope_mut(read_token)?;
            lease.root_path.join(relative)
        };
        // An explicit, single-use navigation opens a new document with its own
        // authority. Passive resources still resolve beneath the original Dir.
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parent_document_navigation_registers_a_new_document_without_expanding_passive_resources() {
        let root = std::env::temp_dir().join(format!("quickfile-parent-links-{}", Uuid::new_v4()));
        let source = root.join("docs/specs/0.2/README.md");
        let target = root.join("docs/0.2/implementation/execution.md");
        std::fs::create_dir_all(source.parent().unwrap()).unwrap();
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::write(&source, "# Spec").unwrap();
        std::fs::write(&target, "# Execution").unwrap();
        let broker = Broker::default();
        let original = broker.register_document(&source).unwrap();
        let lease = broker.begin(&original.id, 1).unwrap();
        let reference = "../../0.2/implementation/execution.md";
        let link = broker.register_link(&lease.read_token, reference).unwrap();
        let expected_id = broker.identity(&target.canonicalize().unwrap());
        assert!(!broker.contains(&expected_id));
        assert!(broker
            .resolve_document_link(&lease.read_token, &link.link_id, "forged")
            .is_err());
        let gesture = broker
            .link_gesture(&lease.read_token, &link.link_id)
            .unwrap();
        let opened = broker
            .resolve_document_link(&lease.read_token, &link.link_id, &gesture)
            .unwrap();
        assert_eq!(opened.id, expected_id);
        assert_eq!(
            opened.display_path,
            native_fs::display_path(&target.canonicalize().unwrap())
        );
        let read = broker.begin(&opened.id, 2).unwrap();
        assert_eq!(
            broker.read(&read.read_token, 0, read.size_bytes).unwrap(),
            b"# Execution"
        );
        assert!(broker
            .resolve_document_link(&lease.read_token, &link.link_id, &gesture)
            .is_err());
        assert_eq!(
            broker
                .resolve_resource(&lease.read_token, None, reference)
                .unwrap_err(),
            "RESOURCE_OUTSIDE_ROOT"
        );
        broker.end(&read.read_token);
        broker.end(&lease.read_token);
        drop(broker);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn parent_document_navigation_rejects_missing_and_unsupported_files() {
        let root = std::env::temp_dir().join(format!("quickfile-parent-links-{}", Uuid::new_v4()));
        std::fs::create_dir_all(root.join("child")).unwrap();
        std::fs::write(root.join("child/source.md"), "source").unwrap();
        std::fs::write(root.join("script.sh"), "do not execute").unwrap();
        let broker = Broker::default();
        let id = broker.register(&root.join("child/source.md")).unwrap();
        let lease = broker.begin(&id, 1).unwrap();
        for (reference, expected) in [
            ("../missing.md", "FILE_NOT_FOUND"),
            ("../script.sh", "FORMAT_INVALID"),
        ] {
            let link = broker.register_link(&lease.read_token, reference).unwrap();
            let gesture = broker
                .link_gesture(&lease.read_token, &link.link_id)
                .unwrap();
            assert_eq!(
                broker
                    .resolve_document_link(&lease.read_token, &link.link_id, &gesture)
                    .unwrap_err(),
                expected
            );
        }
        broker.end(&lease.read_token);
        drop(broker);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn registered_links_require_single_use_gesture_and_supported_relative_paths() {
        let dir = std::env::temp_dir().join(format!("quickfile-links-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("a.md"), b"document").unwrap();
        std::fs::write(dir.join("b.md"), b"target").unwrap();
        let broker = Broker::default();
        let a = broker.register(&dir.join("a.md")).unwrap();
        let lease = broker.begin(&a, 1).unwrap();
        let local = broker.register_link(&lease.read_token, "b.md").unwrap();
        assert!(broker
            .resolve_document_link(&lease.read_token, &local.link_id, "fake")
            .is_err());
        let gesture = broker
            .link_gesture(&lease.read_token, &local.link_id)
            .unwrap();
        assert_eq!(
            broker
                .resolve_document_link(&lease.read_token, &local.link_id, &gesture)
                .unwrap()
                .id,
            broker.register(&dir.join("b.md")).unwrap()
        );
        assert!(broker
            .resolve_document_link(&lease.read_token, &local.link_id, &gesture)
            .is_err());
        for reference in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "//example.org/x",
            "/etc/passwd",
            "%252e%252e/x.md",
        ] {
            assert!(broker.register_link(&lease.read_token, reference).is_err());
        }
        let outside = broker
            .register_link(&lease.read_token, "../outside.md")
            .unwrap();
        let gesture = broker
            .link_gesture(&lease.read_token, &outside.link_id)
            .unwrap();
        assert!(broker
            .resolve_document_link(&lease.read_token, &outside.link_id, &gesture)
            .is_err());
        let external = broker
            .register_link(&lease.read_token, "https://example.org/document")
            .unwrap();
        let gesture = broker
            .link_gesture(&lease.read_token, &external.link_id)
            .unwrap();
        assert_eq!(
            broker
                .external_link(&lease.read_token, &external.link_id, &gesture)
                .unwrap(),
            "https://example.org/document"
        );
        broker.end(&lease.read_token);
        assert!(broker
            .link_gesture(&lease.read_token, &external.link_id)
            .is_err());
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
