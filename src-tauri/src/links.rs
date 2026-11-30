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
        let lease = inner.leases.get_mut(read_token).ok_or("TOKEN_EXPIRED")?;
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
        let lease = inner.leases.get_mut(read_token).ok_or("TOKEN_EXPIRED")?;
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
        let lease = inner.leases.get_mut(read_token).ok_or("TOKEN_EXPIRED")?;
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
        let LinkTarget::Local(relative) = self.consume_link(read_token, link_id, gesture)? else {
            return Err("LINK_REJECTED".into());
        };
        let document = {
            let inner = self.inner.lock().map_err(|_| "INTERNAL")?;
            let lease = inner.leases.get(read_token).ok_or("TOKEN_EXPIRED")?;
            let path = lease
                .root
                .canonicalize(relative)
                .map_err(|_| "LINK_REJECTED")?;
            let parent = lease
                .root
                .open_dir(
                    path.parent()
                        .filter(|parent| !parent.as_os_str().is_empty())
                        .unwrap_or(Path::new(".")),
                )
                .map_err(|_| "LINK_REJECTED")?;
            RegisteredDocument {
                kind: registry::kind(&path)?,
                name: path.file_name().ok_or("FORMAT_INVALID")?.to_owned(),
                path: lease.root_path.join(&path),
                parent,
                file_ref: Uuid::new_v4().to_string(),
                registration_id: Uuid::new_v4().to_string(),
            }
        };
        self.finish_registration(document)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registered_links_require_single_use_gesture_and_local_root() {
        let dir = std::env::temp_dir().join(format!("fast-file-links-{}", Uuid::new_v4()));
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
        std::fs::remove_dir_all(dir).unwrap();
    }
}
