//! Installs the engine that this SDK version pins, without Node.js.
//!
//! It does what the other platforms' installers do (`src/installer` and the Flutter plugin): the same token service,
//! checksum and archive checks.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::process::Command;

use crate::{EngineKit, Error, Result};

const RELEASE: &str = include_str!("../../../release-assets.json");
const STATE_FILE: &str = ".install-state.json";
/// The public Tellus download service.
pub const DOWNLOAD_SERVICE: &str = "https://public.speech.tellus.ai.kr";

/// The engines this crate can run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacUniversal,
    WindowsX64,
}

impl Platform {
    /// The platform this program runs on, if there is an engine for it.
    pub fn current() -> Option<Platform> {
        if cfg!(target_os = "macos") {
            Some(Platform::MacUniversal)
        } else if cfg!(all(windows, target_arch = "x86_64")) {
            Some(Platform::WindowsX64)
        } else {
            None
        }
    }

    /// Reads `darwin-universal` or `win32-x64-msvc`.
    pub fn parse(name: &str) -> Option<Platform> {
        [Platform::MacUniversal, Platform::WindowsX64]
            .into_iter()
            .find(|platform| platform.name() == name)
    }

    pub fn name(self) -> &'static str {
        match self {
            Platform::MacUniversal => "darwin-universal",
            Platform::WindowsX64 => "win32-x64-msvc",
        }
    }

    fn programs(self) -> [&'static str; 2] {
        match self {
            Platform::MacUniversal => ["bin/audio-host", "bin/screen-capture"],
            Platform::WindowsX64 => ["bin/audio-host.exe", "bin/screen-capture.exe"],
        }
    }
}

/// Where the archive and its `.sha256` file come from.
pub enum Archive {
    /// The Tellus download service.
    Service(DownloadService),
    /// A folder that already has both files.
    Folder(PathBuf),
}

pub struct DownloadService {
    http: reqwest::Client,
    url: String,
    token: String,
    /// The only place the service may send a download to.
    cdn: String,
}

impl DownloadService {
    /// `token` is the installation token (`TELLUS_AUDIO_ENGINE_TOKEN`) and `url` usually [`DOWNLOAD_SERVICE`].
    pub fn new(url: &str, token: impl Into<String>) -> Result<DownloadService> {
        if !url.starts_with("https://") {
            return Err(failed("the download service must be an https:// address"));
        }
        Ok(DownloadService {
            http: client()?,
            url: url.trim_end_matches('/').to_owned(),
            token: token.into(),
            cdn: "https://download.tellus.ai.kr".to_owned(),
        })
    }

    async fn fetch(&self, version: &str, file: &str) -> Result<Vec<u8>> {
        #[derive(Deserialize)]
        struct Grant {
            url: String,
            token: String,
            expires_at: u64,
        }
        let url = format!(
            "{}/v1/audio-artifacts/engine/{version}/{file}/token",
            self.url
        );
        let grant: Grant = async {
            self.http
                .post(&url)
                .bearer_auth(&self.token)
                .header("content-length", "0")
                .send()
                .await?
                .error_for_status()?
                .json()
                .await
        }
        .await
        .map_err(|error: reqwest::Error| {
            let hint = match error.status().map(|status| status.as_u16()) {
                Some(401 | 403) => {
                    ". The installation token is expired or belongs to another service"
                }
                Some(404) => ". This engine version is not published there",
                _ => "",
            };
            failed(format!("no download grant for {file}: {error}{hint}"))
        })?;
        let expected = ["dev", "stg", "prod"]
            .map(|stage| format!("{}/{stage}/audio/engine/v{version}/{file}", self.cdn));
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        if !expected.contains(&grant.url) || grant.expires_at <= now.as_secs() {
            return Err(failed(format!("the download grant for {file} is invalid")));
        }
        let bytes = async {
            let response = self.http.get(&grant.url).bearer_auth(&grant.token).send();
            response.await?.error_for_status()?.bytes().await
        };
        let bytes = bytes
            .await
            .map_err(|error| failed(format!("cannot download {file}: {error}")))?;
        Ok(bytes.into())
    }
}

/// A redirect would carry the token to another address, so it is not followed; it then fails as an empty file.
fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(30))
        .user_agent("tellus-audio-sdk-installer")
        .build()
        .map_err(|error| failed(error.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    native_engine_version: String,
}

fn release() -> Release {
    serde_json::from_str(RELEASE).expect("release-assets.json is part of the SDK")
}

/// The engine version this SDK version installs.
pub fn engine_version() -> String {
    release().native_engine_version
}

/// Installs the engine into `folder` and returns it. An earlier installation there is replaced; when it is already
/// this version, nothing changes.
pub async fn install(folder: &Path, platform: Platform, archive: &Archive) -> Result<EngineKit> {
    let version = engine_version();
    let name = format!("tellus-audio-engine-v{version}-{}.tar.gz", platform.name());
    let checksum = fetch(archive, &version, &format!("{name}.sha256")).await?;
    let checksum = String::from_utf8_lossy(&checksum);
    let expected = checksum
        .split_whitespace()
        .next()
        .filter(|sum| sum.len() == 64)
        .ok_or_else(|| failed(format!("{name}.sha256 is not a checksum")))?
        .to_lowercase();

    let kit = EngineKit::new(folder);
    let state = folder.join(STATE_FILE);
    let installed = std::fs::read_to_string(&state).ok();
    if installed.is_some_and(|state| state.contains(&expected)) {
        return Ok(kit);
    }
    let in_use = std::fs::read_dir(folder).is_ok_and(|mut files| files.next().is_some());
    if in_use && !state.is_file() {
        return Err(failed(format!(
            "{} has files that this installer did not put there. Empty it or choose another folder",
            folder.display()
        )));
    }

    let bytes = fetch(archive, &version, &name).await?;
    let actual: String = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    if actual != expected {
        return Err(failed(format!(
            "{name} has the sha256 {actual}, not {expected}"
        )));
    }

    // Unpacked next to the folder, so that the last step is a rename.
    let mut work = folder.as_os_str().to_owned();
    work.push(".installing");
    let work = PathBuf::from(work);
    remove(&work)?;
    let result = async {
        let unpacked = work.join("engine");
        std::fs::create_dir_all(&unpacked).map_err(io(&unpacked))?;
        let file = work.join("engine.tar.gz");
        std::fs::write(&file, &bytes).map_err(io(&file))?;
        unpack(&unpacked).await?;
        for program in platform.programs() {
            if !unpacked.join(program).is_file() {
                return Err(failed(format!("{name} has no {program}")));
            }
        }
        let content = serde_json::json!({ "engineVersion": version, "sha256": expected });
        let written = unpacked.join(STATE_FILE);
        std::fs::write(&written, content.to_string()).map_err(io(&written))?;
        remove(folder)?;
        std::fs::rename(&unpacked, folder).map_err(io(folder))
    }
    .await;
    remove(&work)?;
    result.map(|()| kit)
}

async fn fetch(archive: &Archive, version: &str, file: &str) -> Result<Vec<u8>> {
    match archive {
        Archive::Service(service) => service.fetch(version, file).await,
        Archive::Folder(folder) => {
            let path = folder.join(file);
            std::fs::read(&path).map_err(io(&path))
        }
    }
}

/// The system tar keeps the file modes. macOS and Windows 10 or later ship it. Relative paths, because GNU tar on
/// Windows reads a drive letter as a remote host.
async fn unpack(folder: &Path) -> Result<()> {
    let list = tar(folder, "-tzf").await?;
    let outside = list.lines().find(|entry| {
        entry.starts_with(['/', '\\']) || entry.contains(':') || entry.contains("..")
    });
    if let Some(entry) = outside {
        return Err(failed(format!("the archive has an unsafe path: {entry}")));
    }
    tar(folder, "-xzf").await.map(drop)
}

async fn tar(folder: &Path, action: &str) -> Result<String> {
    let output = Command::new("tar")
        .args([action, "../engine.tar.gz"])
        .current_dir(folder)
        .output()
        .await
        .map_err(|error| failed(format!("cannot run tar: {error}")))?;
    if !output.status.success() {
        let reason = String::from_utf8_lossy(&output.stderr);
        return Err(failed(format!("tar failed: {}", reason.trim())));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn remove(folder: &Path) -> Result<()> {
    match std::fs::remove_dir_all(folder) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(io(folder)(error)),
        _ => Ok(()),
    }
}

fn failed(detail: impl Into<String>) -> Error {
    Error::new("install_failed", detail)
}

fn io(path: &Path) -> impl Fn(std::io::Error) -> Error {
    move |error| failed(format!("{}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    /// A folder with an engine archive and its checksum, named like a release.
    fn published(folder: &Path, sum: Option<&str>) -> String {
        let engine = folder.join("engine/bin");
        std::fs::create_dir_all(&engine).unwrap();
        for program in ["audio-host", "screen-capture"] {
            std::fs::write(engine.join(program), program).unwrap();
        }
        let name = format!(
            "tellus-audio-engine-v{}-darwin-universal.tar.gz",
            engine_version()
        );
        let packed = std::process::Command::new("tar")
            .args(["-czf", &name, "-C", "engine", "."])
            .current_dir(folder)
            .status();
        assert!(packed.unwrap().success());
        let digest = Sha256::digest(std::fs::read(folder.join(&name)).unwrap());
        let digest: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        let line = format!("{}  {name}\n", sum.unwrap_or(&digest));
        std::fs::write(folder.join(format!("{name}.sha256")), line).unwrap();
        name
    }

    /// Serves the token service and the CDN from one address, and returns the request heads it saw.
    async fn serve(folder: PathBuf, grant_host: Option<&str>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let host = grant_host.unwrap_or(&url).to_owned();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    head.push(socket.read_u8().await.unwrap());
                }
                let head = String::from_utf8(head).unwrap().to_lowercase();
                let path = head.split(' ').nth(1).unwrap().to_owned();
                let file = path.trim_end_matches("/token").rsplit('/').next().unwrap();
                let body = if path.ends_with("/token") {
                    let version = engine_version();
                    let url = format!("{host}/dev/audio/engine/v{version}/{file}");
                    serde_json::json!({ "url": url, "token": "cdn", "expires_at": u32::MAX })
                        .to_string()
                        .into_bytes()
                } else {
                    std::fs::read(folder.join(file)).unwrap()
                };
                log.lock().unwrap().push(head);
                let reply = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: {}\r\n\r\n",
                    body.len()
                );
                socket.write_all(reply.as_bytes()).await.unwrap();
                socket.write_all(&body).await.unwrap();
            }
        });
        (url, seen)
    }

    fn service(url: String) -> Archive {
        Archive::Service(DownloadService {
            http: client().unwrap(),
            cdn: url.clone(),
            url,
            token: "install".to_owned(),
        })
    }

    #[test]
    fn the_crate_and_the_manifest_have_the_same_version() {
        let manifest: serde_json::Value = serde_json::from_str(RELEASE).unwrap();
        assert_eq!(manifest["sdkVersion"], env!("CARGO_PKG_VERSION"));
    }

    #[tokio::test]
    async fn an_engine_is_downloaded_once_with_a_token_for_each_file() {
        let folder = tempfile::tempdir().unwrap();
        published(folder.path(), None);
        let (url, seen) = serve(folder.path().to_path_buf(), None).await;
        let archive = service(url);
        let target = folder.path().join("installed");
        for _ in 0..2 {
            install(&target, Platform::MacUniversal, &archive)
                .await
                .unwrap();
            assert!(target.join("bin/audio-host").is_file());
        }
        let left: Vec<_> = std::fs::read_dir(folder.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.contains("installing"))
            .collect();
        assert_eq!(left, [""; 0]);

        // The checksum and the archive, then only the checksum. Each takes a grant and a download.
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 6);
        for (index, head) in seen.iter().enumerate() {
            let (method, token) = [("post", "install"), ("get", "cdn")][index % 2];
            assert!(head.starts_with(method), "{head}");
            assert!(
                head.contains(&format!("authorization: bearer {token}\r\n")),
                "{head}"
            );
        }
    }

    #[tokio::test]
    async fn a_grant_for_another_address_is_not_followed() {
        let folder = tempfile::tempdir().unwrap();
        published(folder.path(), None);
        let (url, seen) = serve(folder.path().to_path_buf(), Some("https://example.com")).await;
        let target = folder.path().join("installed");
        let error = install(&target, Platform::MacUniversal, &service(url))
            .await
            .unwrap_err();
        assert!(error.detail.contains("grant"), "{error}");
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_wrong_checksum_keeps_the_installed_engine() {
        let folder = tempfile::tempdir().unwrap();
        let archive = Archive::Folder(folder.path().to_path_buf());
        let target = folder.path().join("installed");
        published(folder.path(), None);
        install(&target, Platform::MacUniversal, &archive)
            .await
            .unwrap();
        published(folder.path(), Some(&"0".repeat(64)));
        let error = install(&target, Platform::MacUniversal, &archive)
            .await
            .unwrap_err();
        assert!(error.detail.contains("sha256"), "{error}");
        assert!(target.join("bin/audio-host").is_file());
    }

    #[tokio::test]
    async fn a_folder_with_other_files_is_left_alone() {
        let folder = tempfile::tempdir().unwrap();
        published(folder.path(), None);
        let target = folder.path().join("documents");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("mine.txt"), "mine").unwrap();
        let archive = Archive::Folder(folder.path().to_path_buf());
        install(&target, Platform::MacUniversal, &archive)
            .await
            .unwrap_err();
        assert!(target.join("mine.txt").is_file());
    }

    #[test]
    fn a_download_service_without_tls_is_refused() {
        assert!(DownloadService::new("http://public.speech.tellus.ai.kr", "token").is_err());
    }
}
