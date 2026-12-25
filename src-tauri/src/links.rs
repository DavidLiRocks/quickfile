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
    #[serde(skip_serializing_if = "Option::is_none")]
    line_number: Option<usize>,
}

fn local_document_path(reference: &str) -> Result<(PathBuf, Option<usize>), String> {
    #[cfg(unix)]
    if let Some(tail) = reference.strip_prefix('/') {
        // A literal :N in the path is a one-based source location. Never
        // interpret a colon in a query, fragment or encoded filename as one.
        let path = tail.split(['?', '#']).next().unwrap_or_default();
        let (path, line_number) = match path.rsplit_once(':') {
            Some((path, digits)) if digits.bytes().all(|b| b.is_ascii_digit()) => {
                let line = digits
                    .parse::<usize>()
                    .ok()
                    .filter(|line| (1..=text_read::MAX_LINES).contains(line))
                    .ok_or("LINK_REJECTED")?;
                (path, Some(line))
            }
            _ => (path, None),
        };
        // Decode once after removing exactly one slash. The relative parser
        // still rejects a second slash (including %2F) and network paths.
        let relative = resources::relative_path(path)?;
        if relative.to_string_lossy().chars().any(char::is_control) {
            return Err("LINK_REJECTED".into());
        }
        // Check the name only. Filesystem access waits for the click.
        let kind = registry::kind(&relative)?;
        if line_number.is_some() && !matches!(kind, "code" | "text" | "markdown") {
            return Err("LINK_REJECTED".into());
        }
        return Ok((Path::new("/").join(relative), line_number));
    }
    resources::relative_path(reference).map(|path| (path, None))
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
        let (target, line_number) = if let Ok(url) = url::Url::parse(reference) {
            if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
                return Err("LINK_REJECTED".into());
            }
            (LinkTarget::External(url.into()), None)
        } else {
            let (path, line) = local_document_path(reference).map_err(|_| "LINK_REJECTED")?;
            (LinkTarget::Local(path), line)
        };
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        // A leading slash in HTML is a site-relative URL, not a local document.
        if matches!(&target, LinkTarget::Local(path) if path.is_absolute()) {
            let id = inner.scope_mut(read_token)?.document_id.clone();
            if inner
                .documents
                .get(&id)
                .is_none_or(|doc| doc.kind != "markdown")
            {
                return Err("LINK_REJECTED".into());
            }
        }
        let lease = inner.scope_mut(read_token)?;
        let link_id = Uuid::new_v4().to_string();
        let kind = match target {
            LinkTarget::Local(_) => "local",
            LinkTarget::External(_) => "external",
        };
        lease.links.insert(link_id.clone(), target);
        Ok(LinkDescriptor {
            link_id,
            kind,
            line_number,
        })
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
        let LinkTarget::Local(target) = self.consume_link(read_token, link_id, gesture)? else {
            return Err("LINK_REJECTED".into());
        };
        let path = {
            let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            let lease = inner.scope_mut(read_token)?;
            // Path::join preserves an absolute target and bases relative links at the source.
            lease.root_path.join(target)
        };
        // An explicit, single-use navigation opens a new document with its own
        // authority. Passive resources still resolve beneath the original Dir.
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn markdown_source_locations_are_per_link_and_never_part_of_the_path() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source.md");
        let target = root.path().join("示例 model.py");
        std::fs::write(&source, "# Source").unwrap();
        std::fs::write(&target, "one\ntwo\nthree").unwrap();
        let broker = Broker::default();
        let original = broker.register_document(&source).unwrap();
        let scope = broker
            .open_document_resources(&original.id, &original.registration_id, 1)
            .unwrap();
        let token = &scope.resource_scope_token;
        let url = url::Url::from_file_path(&target).unwrap();
        for (suffix, expected) in [
            (":1", Some(1)),
            (":3?view=1#part:2", Some(3)),
            ("?v=:2", None),
        ] {
            let reference = format!("{}{suffix}", url.path());
            let link = broker.register_link(token, &reference).unwrap();
            assert_eq!(link.line_number, expected);
            let wire = serde_json::to_value(&link).unwrap();
            assert_eq!(
                wire.get("lineNumber").and_then(|v| v.as_u64()),
                expected.map(|n| n as u64)
            );
            assert!(broker.resolve_resource(token, None, &reference).is_err());
            let gesture = broker.link_gesture(token, &link.link_id).unwrap();
            let opened = broker
                .resolve_document_link(token, &link.link_id, &gesture)
                .unwrap();
            assert_eq!(opened.id, broker.identity(&target.canonicalize().unwrap()));
        }
        assert_eq!(
            local_document_path("/docs/评审.md:22").unwrap(),
            (PathBuf::from("/docs/评审.md"), Some(22))
        );
        for invalid in [
            "/x.py:0",
            "/x.py:-1",
            "/x.py:+1",
            "/x.py:50001",
            "/x.py:3:2",
            "/x.py%3A12",
            "/x.pdf:2",
            "//example.org/x.py:2",
            "/%2Fshare/x.md:2",
        ] {
            assert!(broker.register_link(token, invalid).is_err(), "{invalid}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn absolute_markdown_links_open_only_on_activation_and_leave_resources_scoped() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source.md");
        let target = root.path().join("架构 评审.md");
        std::fs::write(&source, "# Source").unwrap();
        let broker = Broker::default();
        let original = broker.register_document(&source).unwrap();
        let scope = broker
            .open_document_resources(&original.id, &original.registration_id, 1)
            .unwrap();
        let token = &scope.resource_scope_token;
        let encoded = url::Url::from_file_path(&target).unwrap();
        let reference = format!("{}?view=1#details", encoded.path());

        // Registration must work without looking up or reading the target.
        let link = broker.register_link(token, &reference).unwrap();
        assert_eq!(link.kind, "local");
        assert_eq!(
            broker
                .resolve_document_link_path(token, &link.link_id, "fake")
                .unwrap_err(),
            "GESTURE_REQUIRED"
        );
        std::fs::write(&target, "# Review").unwrap();
        let gesture = broker.link_gesture(token, &link.link_id).unwrap();
        let opened = broker
            .resolve_document_link(token, &link.link_id, &gesture)
            .unwrap();
        assert_eq!(opened.id, broker.identity(&target.canonicalize().unwrap()));
        assert_eq!(
            broker
                .resolve_document_link_path(token, &link.link_id, &gesture)
                .unwrap_err(),
            "GESTURE_REQUIRED"
        );
        assert_eq!(
            broker
                .resolve_resource(token, None, &reference)
                .unwrap_err(),
            "RESOURCE_OUTSIDE_ROOT"
        );
        broker.close_document_resources(token);

        let lease = broker.begin(&original.id, 2).unwrap();
        let raw = broker
            .register_link(&lease.read_token, target.to_str().unwrap())
            .unwrap();
        let gesture = broker
            .link_gesture(&lease.read_token, &raw.link_id)
            .unwrap();
        assert_eq!(
            broker
                .resolve_document_link_path(&lease.read_token, &raw.link_id, &gesture)
                .unwrap(),
            target
        );
    }

    #[test]
    fn html_root_relative_links_do_not_become_filesystem_paths() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source.html");
        std::fs::write(&source, "<p>Source</p>").unwrap();
        let broker = Broker::default();
        let original = broker.register(&source).unwrap();
        let lease = broker.begin(&original, 1).unwrap();
        assert!(broker
            .register_link(&lease.read_token, "/index.md")
            .is_err());
    }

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
            "file:///tmp/target.md",
            "//example.org/x",
            "//example.org/x.md",
            "/%2Fexample.org/x.md",
            "/%5Cexample.org/x.md",
            "/tmp/%2500.md",
            "/tmp/%0A.md",
            "/tmp/script.sh",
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
