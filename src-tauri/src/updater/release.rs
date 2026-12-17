use super::{
    transport::{self, Destination, Output},
    Result, ARCHIVE_LIMIT,
};
use crate::settings::update_preferences::UpdateConnectionMode;
use semver::Version;
use serde::Deserialize;
use serde_json::Value;
use std::{fs::OpenOptions, os::unix::fs::OpenOptionsExt, time::Duration};
use tauri_plugin_updater::{Update, Updater};
use tokio_util::sync::CancellationToken;
use url::Url;

const RELEASES: &str = "https://github.com/DavidLiRocks/quickfile/releases";
const ENDPOINT: &str =
    "https://github.com/DavidLiRocks/quickfile/releases/latest/download/latest.json";
const ASSET_PREFIX: &str = "/DavidLiRocks/quickfile/releases/download/";
pub const TARGET: &str = "darwin-aarch64";
pub const ARCHIVE: &str = "QuickFile_aarch64.app.tar.gz";
const MANIFEST_LIMIT: u64 = 128 * 1024;
const NOTES_LIMIT: usize = 8 * 1024;

#[derive(Clone)]
pub struct Source {
    endpoint: Url,
    #[cfg(any(test, feature = "updater-fixture"))]
    test_origin: Option<Url>,
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    minimum_system_version: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
}

pub fn release_page(version: Option<&str>) -> String {
    match version {
        Some(version) => format!("{RELEASES}/tag/v{version}"),
        None => RELEASES.into(),
    }
}

pub fn updater_endpoint() -> Url {
    ENDPOINT.parse().unwrap()
}

fn is_trusted_production_redirect(url: &Url) -> bool {
    clean_https(url)
        && match url.host_str() {
            Some("github.com") => url.path().starts_with(ASSET_PREFIX),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com") => true,
            _ => false,
        }
}

impl Source {
    #[cfg(not(feature = "updater-fixture"))]
    pub fn production() -> Result<Self> {
        Ok(Self {
            endpoint: updater_endpoint(),
            #[cfg(test)]
            test_origin: None,
        })
    }

    #[cfg(test)]
    pub fn endpoint(&self) -> Url {
        self.endpoint.clone()
    }

    fn effective_mode(&self, mode: UpdateConnectionMode) -> UpdateConnectionMode {
        #[cfg(any(test, feature = "updater-fixture"))]
        if self.test_origin.is_some() {
            return UpdateConnectionMode::Direct;
        }
        mode
    }

    fn redirect_policy(&self) -> Box<dyn Fn(&Url) -> bool + Send + Sync> {
        #[cfg(any(test, feature = "updater-fixture"))]
        if self.test_origin.is_some() {
            return Box::new(|_| false);
        }
        Box::new(is_trusted_production_redirect)
    }

    async fn fetch_bytes(
        &self,
        url: &Url,
        mode: UpdateConnectionMode,
        timeout: Duration,
        max_bytes: u64,
        limit_error: &'static str,
    ) -> Result<Vec<u8>> {
        let output = transport::fetch(
            url,
            self.effective_mode(mode),
            self.redirect_policy(),
            timeout,
            max_bytes,
            Destination::Memory {
                bytes: Vec::new(),
                limit_error,
            },
            &CancellationToken::new(),
        )
        .await?;
        match output {
            Output::Memory(bytes) => Ok(bytes),
            Output::File => Err("UPDATE_NETWORK"),
        }
    }

    pub async fn check(
        &self,
        updater: &Updater,
        current: &Version,
        system: &Version,
        mode: UpdateConnectionMode,
    ) -> Result<Option<(Update, String)>> {
        let bytes = self
            .fetch_bytes(
                &self.endpoint,
                mode,
                Duration::from_secs(25),
                MANIFEST_LIMIT,
                "UPDATE_MANIFEST_INVALID",
            )
            .await?;
        let manifest: Manifest =
            serde_json::from_slice(&bytes).map_err(|_| "UPDATE_MANIFEST_INVALID")?;
        let raw: Value = serde_json::from_slice(&bytes).map_err(|_| "UPDATE_MANIFEST_INVALID")?;
        let Some(version) = compatible(&manifest, current, system)? else {
            return Ok(None);
        };
        let Some(platform) = raw
            .get("platforms")
            .and_then(|platforms| platforms.get(TARGET))
        else {
            return Ok(None);
        };
        let url: Url = platform
            .get("url")
            .and_then(Value::as_str)
            .ok_or("UPDATE_MANIFEST_INVALID")?
            .parse()
            .map_err(|_| "UPDATE_MANIFEST_INVALID")?;
        if !self.asset_url(&url, &version)
            || platform
                .get("signature")
                .and_then(Value::as_str)
                .is_none_or(|sig| sig.is_empty() || sig.len() > 8192)
        {
            return Err("UPDATE_MANIFEST_INVALID");
        }
        let mut update = updater
            .restore_update(raw)
            .map_err(|_| "UPDATE_MANIFEST_INVALID")?
            .ok_or("UPDATE_MANIFEST_INVALID")?;
        if update.download_url != url || update.version != version.to_string() {
            return Err("UPDATE_MANIFEST_INVALID");
        }
        // Webview inserts this as text. Strip control characters and cap its UTF-8 length.
        if let Some(notes) = &mut update.body {
            notes.retain(|character| !character.is_control() || matches!(character, '\n' | '\t'));
            notes.truncate(notes.floor_char_boundary(NOTES_LIMIT));
        }
        Ok(Some((update, manifest.minimum_system_version)))
    }

    fn asset_url(&self, url: &Url, version: &Version) -> bool {
        let path = format!("{ASSET_PREFIX}v{version}/{ARCHIVE}");
        #[cfg(any(test, feature = "updater-fixture"))]
        if let Some(origin) = &self.test_origin {
            return origin.origin() == url.origin()
                && url.path() == path
                && url.query().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none();
        }
        clean_https(url)
            && url.host_str() == Some("github.com")
            && url.path() == path
            && url.query().is_none()
    }

    pub async fn download(
        &self,
        candidate: &Update,
        file: &std::path::Path,
        mode: UpdateConnectionMode,
        cancel: &CancellationToken,
        progress: impl FnMut(u64, Option<u64>) + Send + 'static,
    ) -> Result<()> {
        if cancel.is_cancelled() {
            return Err("UPDATE_CANCELLED");
        }
        let output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(file)
            .map_err(|_| "UPDATE_STAGING_FAILED")?;
        let result = transport::fetch(
            &candidate.download_url,
            self.effective_mode(mode),
            self.redirect_policy(),
            Duration::from_secs(150),
            ARCHIVE_LIMIT,
            Destination::File {
                file: output,
                received: 0,
                total: None,
                limit_error: "UPDATE_ARCHIVE_TOO_LARGE",
                on_progress: Box::new(progress),
            },
            cancel,
        )
        .await;
        if result.is_err() {
            let _ = std::fs::remove_file(file);
        }
        result.map(|_| ())
    }

    #[cfg(any(test, feature = "updater-fixture"))]
    pub fn loopback(origin: Url) -> Result<Self> {
        if origin.scheme() != "http"
            || origin.host_str() != Some("127.0.0.1")
            || origin.port().is_none()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
            || !origin.username().is_empty()
            || origin.password().is_some()
        {
            return Err("UPDATE_UNAVAILABLE");
        }
        Ok(Self {
            endpoint: origin
                .join("latest.json")
                .map_err(|_| "UPDATE_UNAVAILABLE")?,
            test_origin: Some(origin),
        })
    }
}

fn clean_https(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

fn compatible(manifest: &Manifest, current: &Version, system: &Version) -> Result<Option<Version>> {
    let version = Version::parse(
        manifest
            .version
            .strip_prefix('v')
            .unwrap_or(&manifest.version),
    )
    .map_err(|_| "UPDATE_MANIFEST_INVALID")?;
    if manifest.draft || manifest.prerelease || !version.pre.is_empty() || version <= *current {
        return Ok(None);
    }
    if !version.build.is_empty() {
        return Err("UPDATE_MANIFEST_INVALID");
    }
    Ok((system_version(&manifest.minimum_system_version)? <= *system).then_some(version))
}

pub fn system_version(value: &str) -> Result<Version> {
    let components = value.split('.').count();
    if !(1..=3).contains(&components)
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
    {
        return Err("UPDATE_MANIFEST_INVALID");
    }
    Version::parse(&format!("{value}{}", ".0".repeat(3 - components)))
        .map_err(|_| "UPDATE_MANIFEST_INVALID")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_maps_network_status_without_leaking_response() {
        for (status, error) in [
            (403, "UPDATE_RATE_LIMIT"),
            (429, "UPDATE_RATE_LIMIT"),
            (404, "UPDATE_ASSET_MISSING"),
            (503, "UPDATE_NETWORK"),
        ] {
            use std::io::{Read, Write};
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}/", listener.local_addr().unwrap())
                .parse()
                .unwrap();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let _ = socket.read(&mut [0; 1024]).unwrap();
                write!(
                    socket,
                    "HTTP/1.1 {status} Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                )
                .unwrap();
            });
            let source = Source::loopback(origin).unwrap();
            assert!(matches!(
                tauri::async_runtime::block_on(source.fetch_bytes(
                    &source.endpoint(),
                    UpdateConnectionMode::System,
                    Duration::from_secs(3),
                    MANIFEST_LIMIT,
                    "UPDATE_MANIFEST_INVALID",
                )),
                Err(code) if code == error
            ));
            server.join().unwrap();
        }
    }

    #[test]
    fn production_redirect_policy_enforces_trusted_hosts_and_https() {
        assert!(is_trusted_production_redirect(
            &"https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.1/latest.json"
                .parse()
                .unwrap()
        ));
        assert!(is_trusted_production_redirect(
            &"https://release-assets.githubusercontent.com/some/path?token=abc"
                .parse()
                .unwrap()
        ));
        assert!(is_trusted_production_redirect(
            &"https://objects.githubusercontent.com/github-production-release-asset-123"
                .parse()
                .unwrap()
        ));
        assert!(!is_trusted_production_redirect(
            &"http://release-assets.githubusercontent.com/some/path"
                .parse()
                .unwrap()
        ));
        assert!(!is_trusted_production_redirect(
            &"https://github.com/other/repo/releases/download/v1.0.0/file"
                .parse()
                .unwrap()
        ));
        assert!(!is_trusted_production_redirect(
            &"https://evil.example.com/latest.json".parse().unwrap()
        ));
    }

    #[test]
    fn loopback_rejects_redirects_and_invalid_body_bounds() {
        use std::io::{Read, Write};
        for response in [
            "HTTP/1.1 302 Found\r\nLocation: https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.1/latest.json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 131073\r\nConnection: close\r\n\r\n",
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}/", listener.local_addr().unwrap())
                .parse()
                .unwrap();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let _ = socket.read(&mut [0; 1024]).unwrap();
                let _ = write!(socket, "{response}");
            });
            let source = Source::loopback(origin).unwrap();
            let result = tauri::async_runtime::block_on(source.fetch_bytes(
                &source.endpoint(),
                UpdateConnectionMode::Direct,
                Duration::from_secs(3),
                MANIFEST_LIMIT,
                "UPDATE_MANIFEST_INVALID",
            ));
            assert!(result.is_err(), "{response}");
            server.join().unwrap();
        }
    }

    #[test]
    fn limits_stable_version_and_system() {
        let mut row = Manifest {
            version: "v0.4.10".into(),
            minimum_system_version: "13.0".into(),
            draft: false,
            prerelease: false,
        };
        let current = Version::parse("0.4.9").unwrap();
        let system = system_version("13.1").unwrap();
        assert_eq!(
            compatible(&row, &current, &system).unwrap().unwrap(),
            Version::parse("0.4.10").unwrap()
        );
        row.draft = true;
        assert!(compatible(&row, &current, &system).unwrap().is_none());
        row.draft = false;
        row.minimum_system_version = "14".into();
        assert!(compatible(&row, &current, &system).unwrap().is_none());
        row.minimum_system_version = "13".into();
        for version in ["v0.4.8", "0.4.9", "0.4.10-beta.1"] {
            row.version = version.into();
            assert!(compatible(&row, &current, &system).unwrap().is_none());
        }
    }
}
