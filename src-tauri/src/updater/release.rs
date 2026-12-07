use super::{Result, ARCHIVE_LIMIT};
use reqwest::{Client, Response};
use semver::Version;
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;
use tauri_plugin_updater::{Update, Updater};
use tokio::io::AsyncWriteExt;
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
    client: Client,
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

impl Source {
    #[cfg(not(feature = "updater-fixture"))]
    pub fn production() -> Result<Self> {
        let client = Self::client();
        let client = client
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 {
                    return attempt.error("redirect limit");
                }
                let url = attempt.url();
                if clean_https(url)
                    && match url.host_str() {
                        Some("github.com") => url.path().starts_with(ASSET_PREFIX),
                        Some(
                            "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com",
                        ) => true,
                        _ => false,
                    }
                {
                    attempt.follow()
                } else {
                    attempt.error("untrusted release redirect")
                }
            }))
            .build()
            .map_err(|_| "UPDATE_NETWORK")?;
        Ok(Self {
            client,
            endpoint: updater_endpoint(),
            #[cfg(test)]
            test_origin: None,
        })
    }

    #[cfg(test)]
    pub fn endpoint(&self) -> Url {
        self.endpoint.clone()
    }

    fn client() -> reqwest::ClientBuilder {
        Client::builder()
            .user_agent(concat!("QuickFile/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(150))
            .read_timeout(Duration::from_secs(20))
    }

    async fn response(&self, url: Url, timeout: Duration) -> Result<Response> {
        let reply = self
            .client
            .get(url)
            .timeout(timeout)
            .send()
            .await
            .map_err(|_| "UPDATE_NETWORK")?;
        match reply.status().as_u16() {
            200 => Ok(reply),
            404 => Err("UPDATE_ASSET_MISSING"),
            429 | 403 => Err("UPDATE_RATE_LIMIT"),
            _ => Err("UPDATE_NETWORK"),
        }
    }

    pub async fn check(
        &self,
        updater: &Updater,
        current: &Version,
        system: &Version,
    ) -> Result<Option<(Update, String)>> {
        let mut response = self
            .response(self.endpoint.clone(), Duration::from_secs(25))
            .await?;
        if response
            .content_length()
            .is_some_and(|size| size > MANIFEST_LIMIT)
        {
            return Err("UPDATE_MANIFEST_INVALID");
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "UPDATE_NETWORK")? {
            if bytes.len() as u64 + chunk.len() as u64 > MANIFEST_LIMIT {
                return Err("UPDATE_MANIFEST_INVALID");
            }
            bytes.extend_from_slice(&chunk);
        }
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
        cancel: &CancellationToken,
        mut progress: impl FnMut(u64, Option<u64>),
    ) -> Result<()> {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err("UPDATE_CANCELLED"),
            result = async {
                let mut response = self.response(candidate.download_url.clone(), Duration::from_secs(150)).await?;
                let total = response.content_length();
                if total.is_some_and(|length| length > ARCHIVE_LIMIT) { return Err("UPDATE_ARCHIVE_TOO_LARGE"); }
                let mut output = tokio::fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
                    .open(file).await.map_err(|_| "UPDATE_STAGING_FAILED")?;
                let mut received = 0;
                while let Some(chunk) = response.chunk().await.map_err(|_| "UPDATE_DOWNLOAD_INTERRUPTED")? {
                    received += chunk.len() as u64;
                    if received > ARCHIVE_LIMIT { return Err("UPDATE_ARCHIVE_TOO_LARGE"); }
                    output.write_all(&chunk).await.map_err(|_| "UPDATE_STAGING_FAILED")?;
                    progress(received, total);
                }
                if received == 0 || total.is_some_and(|length| length != received) {
                    return Err("UPDATE_DOWNLOAD_INTERRUPTED");
                }
                output.flush().await.map_err(|_| "UPDATE_STAGING_FAILED")
            } => result,
        }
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
            client: Self::client()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "UPDATE_NETWORK")?,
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
                tauri::async_runtime::block_on(source.response(source.endpoint(), Duration::from_secs(3))),
                Err(code) if code == error
            ));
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
