use super::*;
use percent_encoding::percent_decode_str;
use serde::Serialize;

const MAX_RESOURCE: u64 = 20 * 1024 * 1024;
const MAX_TOTAL: u64 = 100 * 1024 * 1024;

pub(super) struct Resource {
    path: PathBuf,
    file: File,
    size: u64,
    stamp: native_fs::FileStamp,
    descriptor: ResourceDescriptor,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceDescriptor {
    pub resource_token: String,
    pub resource_id: String,
    pub mime: String,
    pub size_bytes: u64,
    pub role: String,
}

pub(super) fn relative_path(url: &str) -> Result<PathBuf, String> {
    if url.is_empty() || url.len() > 16 * 1024 {
        return Err("RESOURCE_URL".into());
    }
    let path = url.split(['?', '#']).next().unwrap_or("");
    let decoded = percent_decode_str(path)
        .decode_utf8()
        .map_err(|_| "RESOURCE_URL")?;
    if decoded.starts_with('/')
        || decoded.starts_with('\\')
        || decoded.contains(['\\', ':', '\0', '%'])
    {
        return Err("RESOURCE_OUTSIDE_ROOT".into());
    }
    if decoded.is_empty() {
        return Err("RESOURCE_URL".into());
    }
    Ok(PathBuf::from(decoded.as_ref()))
}

/// Resolve beneath the fixed directory without opening the final component for data.
/// cap-std's canonicalize uses a blocking read-open on macOS, including for FIFOs.
/// The eventual content open separately uses NONBLOCK + no-follow and fstat.
pub(super) fn passive_path(root: &Dir, relative: &Path) -> Result<PathBuf, String> {
    use std::{collections::VecDeque, path::Component};
    let mut pending: VecDeque<_> = relative
        .components()
        .map(|c| c.as_os_str().to_owned())
        .collect();
    let mut path = PathBuf::new();
    let mut symlinks = 0;
    while let Some(part) = pending.pop_front() {
        match Path::new(&part).components().next().ok_or("RESOURCE_URL")? {
            Component::CurDir => continue,
            Component::ParentDir => {
                if !path.pop() {
                    return Err("RESOURCE_OUTSIDE_ROOT".into());
                }
                continue;
            }
            Component::Normal(_) => path.push(&part),
            _ => return Err("RESOURCE_OUTSIDE_ROOT".into()),
        }
        let meta = root
            .symlink_metadata(&path)
            .map_err(|_| "RESOURCE_MISSING")?;
        #[cfg(windows)]
        {
            use cap_std::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 && !meta.file_type().is_symlink() {
                return Err("RESOURCE_OUTSIDE_ROOT".into());
            }
        }
        if meta.file_type().is_symlink() {
            symlinks += 1;
            if symlinks > 40 {
                return Err("RESOURCE_OUTSIDE_ROOT".into());
            }
            let target = root.read_link(&path).map_err(|_| "RESOURCE_OUTSIDE_ROOT")?;
            if target.is_absolute() {
                return Err("RESOURCE_OUTSIDE_ROOT".into());
            }
            path.pop();
            for component in target.components().rev() {
                pending.push_front(component.as_os_str().to_owned());
            }
        } else if !pending.is_empty() && !meta.is_dir() {
            return Err("RESOURCE_TYPE".into());
        }
    }
    Ok(path)
}

fn mime(path: &Path, file: &mut File) -> Result<(&'static str, &'static str), String> {
    let mut prefix = [0; 512];
    let count = file.read(&mut prefix).map_err(|_| "RESOURCE_MISSING")?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| "RESOURCE_MISSING")?;
    let bytes = &prefix[..count];
    let extension = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let candidate = match extension.as_str() {
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => ("image/png", "image"),
        "jpg" | "jpeg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => ("image/jpeg", "image"),
        "gif" if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") => {
            ("image/gif", "image")
        }
        "webp" if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => {
            ("image/webp", "image")
        }
        "woff" if bytes.starts_with(b"wOFF") => ("font/woff", "font"),
        "woff2" if bytes.starts_with(b"wOF2") => ("font/woff2", "font"),
        "ttf" if bytes.starts_with(&[0, 1, 0, 0]) || bytes.starts_with(b"true") => {
            ("font/ttf", "font")
        }
        "otf" if bytes.starts_with(b"OTTO") => ("font/otf", "font"),
        "svg"
            if {
                // A 512-byte sniff may end inside a valid UTF-8 sequence.
                let prefix = String::from_utf8_lossy(bytes);
                let text = prefix.as_ref();
                let text = text.trim_start_matches('\u{feff}').trim_start();
                text.starts_with("<svg") || text.starts_with("<?xml")
            } =>
        {
            // Full bounded UTF-8 validation precedes the application SVG cleaner.
            let mut text = String::new();
            file.read_to_string(&mut text).map_err(|_| "INVALID_UTF8")?;
            file.seek(SeekFrom::Start(0))
                .map_err(|_| "RESOURCE_MISSING")?;
            ("image/svg+xml", "image")
        }
        "css" | "js" | "mjs" | "cjs" if !bytes.contains(&0) => {
            let mut text = String::new();
            file.read_to_string(&mut text).map_err(|_| "INVALID_UTF8")?;
            file.seek(SeekFrom::Start(0))
                .map_err(|_| "RESOURCE_MISSING")?;
            if text
                .trim_start_matches('\u{feff}')
                .trim_start()
                .starts_with('<')
            {
                return Err("RESOURCE_TYPE".into());
            }
            if extension == "css" {
                ("text/css", "style")
            } else {
                ("text/javascript", "script")
            }
        }
        _ => return Err("RESOURCE_TYPE".into()),
    };
    Ok(candidate)
}

impl Broker {
    pub fn validate_html_scope(&self, token: &str) -> Result<(), String> {
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let id = inner.scope_mut(token)?.document_id.clone();
        if inner.documents.get(&id).is_some_and(|d| d.kind == "html") {
            Ok(())
        } else {
            Err("RESOURCE_TYPE".into())
        }
    }
    pub fn resolve_resource(
        &self,
        read_token: &str,
        base_resource_id: Option<&str>,
        url: &str,
    ) -> Result<ResourceDescriptor, String> {
        let relative = relative_path(url)?;
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let lease = inner.scope_mut(read_token)?;
        #[cfg(windows)]
        verify_root(lease)?;
        let base = match base_resource_id {
            None | Some("document") => PathBuf::new(),
            Some(id) => {
                let base = lease
                    .resources
                    .values()
                    .find(|resource| resource.descriptor.resource_id == id)
                    .ok_or("RESOURCE_BASE")?;
                if base.descriptor.mime != "text/css" {
                    return Err("RESOURCE_BASE".into());
                }
                base.path.parent().unwrap_or(Path::new("")).to_owned()
            }
        };
        // Resolve names without data-opening a special file; the capability-constrained
        // no-follow open below is authoritative even if a component changes.
        let path = passive_path(&lease.root, &base.join(relative))?;
        if let Some(resource) = lease
            .resources
            .values()
            .find(|resource| resource.path == path)
        {
            return Ok(resource.descriptor.clone());
        }
        let mut file = native_fs::open_relative_file(&lease.root, &path)
            .map_err(|_| "RESOURCE_MISSING")?;
        let metadata = file.metadata().map_err(|_| "RESOURCE_MISSING")?;
        if !native_fs::regular_file(&metadata) {
            return Err("RESOURCE_TYPE".into());
        }
        let stamp = native_fs::FileStamp::of(&file).map_err(|_| "RESOURCE_MISSING")?;
        if stamp.size > MAX_RESOURCE {
            return Err("RESOURCE_BUDGET".into());
        }
        let total = lease
            .resource_bytes
            .checked_add(stamp.size)
            .ok_or("RESOURCE_BUDGET")?;
        if total > MAX_TOTAL {
            return Err("RESOURCE_BUDGET".into());
        }
        let (mime, role) = mime(&path, &mut file)?;
        if native_fs::FileStamp::of(&file).map_err(|_| "RESOURCE_MISSING")? != stamp {
            return Err("FILE_CHANGED".into());
        }
        let descriptor = ResourceDescriptor {
            resource_token: Uuid::new_v4().to_string(),
            resource_id: Uuid::new_v4().to_string(),
            mime: mime.into(),
            role: role.into(),
            size_bytes: stamp.size,
        };
        lease.resources.insert(
            descriptor.resource_token.clone(),
            Resource {
                path,
                file,
                size: stamp.size,
                stamp,
                descriptor: descriptor.clone(),
            },
        );
        lease.resource_bytes = total;
        Ok(descriptor)
    }

    pub fn read_resource(&self, token: &str, offset: u64, length: u64) -> Result<Vec<u8>, String> {
        if length > MAX_RANGE {
            return Err("RANGE_LIMIT".into());
        }
        let mut inner = self.inner.lock().map_err(|_| "INTERNAL")?;
        let Inner { scopes, leases, .. } = &mut *inner;
        let lease = scopes
            .values_mut()
            .chain(leases.values_mut().map(|lease| &mut lease.scope))
            .find(|scope| scope.resources.contains_key(token))
            .ok_or("TOKEN_EXPIRED")?;
        #[cfg(windows)]
        verify_root(lease)?;
        let resource = lease.resources.get_mut(token).ok_or("TOKEN_EXPIRED")?;
        if offset.checked_add(length).ok_or("RANGE_INVALID")? > resource.size {
            return Err("RANGE_INVALID".into());
        }
        let unchanged = |file: &File| native_fs::FileStamp::of(file).is_ok_and(|stamp| stamp == resource.stamp);
        if !unchanged(&resource.file) {
            return Err("FILE_CHANGED".into());
        }
        resource
            .file
            .seek(SeekFrom::Start(offset))
            .map_err(|_| "FILE_CHANGED")?;
        let mut bytes = vec![0; length as usize];
        resource
            .file
            .read_exact(&mut bytes)
            .map_err(|_| "FILE_CHANGED")?;
        if !unchanged(&resource.file) {
            return Err("FILE_CHANGED".into());
        }
        Ok(bytes)
    }
}

#[cfg(windows)]
fn verify_root(lease: &ResourceScope) -> Result<(), String> {
    if native_fs::verify_directory(&lease.root, &lease.root_path).is_ok_and(|matches| matches) {
        Ok(())
    } else {
        Err("RESOURCE_OUTSIDE_ROOT".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_sniff_allows_multibyte_sequence_across_prefix_boundary_but_rejects_invalid_utf8() {
        let dir = std::env::temp_dir().join(format!("quickfile-svg-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("document.md"), b"document").unwrap();
        let start = "<svg xmlns=\"http://www.w3.org/2000/svg\">";
        let svg = format!("{start}{}中文</svg>", " ".repeat(511 - start.len()));
        assert!(std::str::from_utf8(&svg.as_bytes()[..512]).is_err());
        std::fs::write(dir.join("valid.svg"), svg.as_bytes()).unwrap();
        std::fs::write(dir.join("invalid.svg"), b"<svg>\xff</svg>").unwrap();
        let broker = Broker::default();
        let id = broker.register(&dir.join("document.md")).unwrap();
        let lease = broker.begin(&id, 1).unwrap();
        let descriptor = broker
            .resolve_resource(&lease.read_token, None, "valid.svg")
            .unwrap();
        assert_eq!(descriptor.mime, "image/svg+xml");
        assert_eq!(
            broker
                .read_resource(&descriptor.resource_token, 0, svg.len() as u64)
                .unwrap(),
            svg.as_bytes()
        );
        assert_eq!(
            broker
                .resolve_resource(&lease.read_token, None, "invalid.svg")
                .unwrap_err(),
            "INVALID_UTF8"
        );
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn real_resources_enforce_root_base_mime_ranges_and_cancellation() {
        let dir = std::env::temp_dir().join(format!("quickfile-resources-{}", Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("css")).unwrap();
        std::fs::write(dir.join("sample.md"), b"document").unwrap();
        std::fs::write(dir.join("image.png"), b"\x89PNG\r\n\x1a\npayload").unwrap();
        std::fs::write(dir.join("css/main.css"), b"body { color: black }").unwrap();
        std::fs::write(dir.join("wrong.png"), b"<script>no image</script>").unwrap();
        let broker = Broker::default();
        let id = broker.register(&dir.join("sample.md")).unwrap();
        let read = broker.begin(&id, 1).unwrap();
        let css = broker
            .resolve_resource(&read.read_token, None, "css/main.css")
            .unwrap();
        let image = broker
            .resolve_resource(
                &read.read_token,
                Some(&css.resource_id),
                "../image.png?x=1#fragment",
            )
            .unwrap();
        let repeated = broker
            .resolve_resource(&read.read_token, None, "css/../image.png")
            .unwrap();
        assert_eq!(image.resource_token, repeated.resource_token);
        assert_eq!(
            broker.read_resource(&image.resource_token, 8, 7).unwrap(),
            b"payload"
        );
        assert!(broker
            .read_resource(&image.resource_token, u64::MAX, 1)
            .is_err());
        assert!(broker
            .resolve_resource(&read.read_token, None, "wrong.png")
            .is_err());
        for url in [
            "../outside.png",
            "/etc/passwd",
            "https://example.org/x.png",
            "//server/x.png",
            "%2fetc/passwd",
            "%252e%252e/x.png",
            "x%00.png",
        ] {
            assert!(
                broker
                    .resolve_resource(&read.read_token, None, url)
                    .is_err(),
                "{url}"
            );
        }
        assert!(broker
            .resolve_resource(&read.read_token, Some("invented"), "image.png")
            .is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../image.png", dir.join("css/inside.png")).unwrap();
            assert!(broker
                .resolve_resource(&read.read_token, None, "css/inside.png")
                .is_ok());
            std::os::unix::fs::symlink("/etc/passwd", dir.join("escape.png")).unwrap();
            assert!(broker
                .resolve_resource(&read.read_token, None, "escape.png")
                .is_err());
        }
        broker.end(&read.read_token);
        assert_eq!(
            broker
                .read_resource(&image.resource_token, 0, 1)
                .unwrap_err(),
            "TOKEN_EXPIRED"
        );
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn resource_budget_is_inclusive_and_counts_same_resource_once() {
        let dir = std::env::temp_dir().join(format!("quickfile-budget-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("sample.md"), b"document").unwrap();
        let broker = Broker::default();
        let id = broker.register(&dir.join("sample.md")).unwrap();
        let read = broker.begin(&id, 1).unwrap();
        for index in 0..7 {
            let path = dir.join(format!("{index}.png"));
            std::fs::write(&path, b"\x89PNG\r\n\x1a\n").unwrap();
            File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_len(if index == 6 {
                    MAX_RESOURCE + 1
                } else {
                    MAX_RESOURCE
                })
                .unwrap();
            let result = broker.resolve_resource(&read.read_token, None, &format!("{index}.png"));
            if index < 5 {
                assert!(result.is_ok());
            } else {
                assert_eq!(result.unwrap_err(), "RESOURCE_BUDGET");
            }
        }
        assert!(broker
            .resolve_resource(&read.read_token, None, "0.png")
            .is_ok());
        drop(broker);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
