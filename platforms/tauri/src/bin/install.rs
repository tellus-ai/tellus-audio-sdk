use std::path::PathBuf;
use std::process::ExitCode;

use tellus_audio_sdk::installer::{self, Archive, DOWNLOAD_SERVICE, DownloadService, Platform};

const USAGE: &str = "Usage: tellus-audio-install <folder> [--from <folder with the archive>] \
[--platform darwin-universal|win32-x64-msvc]
Without --from it downloads with TELLUS_AUDIO_ENGINE_TOKEN, from TELLUS_AUDIO_DOWNLOAD_BASE_URL when that is set.";

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(message) => {
            println!("[tellus-audio-sdk] {message}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("[tellus-audio-sdk] {message}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<String, String> {
    let (mut folder, mut from, mut platform) = (None, None, Platform::current());
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--from" => from = Some(PathBuf::from(arguments.next().ok_or(USAGE)?)),
            "--platform" => {
                let name = arguments.next().ok_or(USAGE)?;
                platform = Some(Platform::parse(&name).ok_or(USAGE)?);
            }
            _ if folder.is_none() && !argument.starts_with('-') => {
                folder = Some(PathBuf::from(argument));
            }
            _ => return Err(USAGE.to_owned()),
        }
    }
    let folder = folder.ok_or(USAGE)?;
    let platform =
        platform.ok_or("There is no engine for this computer. Choose one with --platform.")?;
    let archive = match from {
        Some(from) => Archive::Folder(from),
        None => {
            let token = std::env::var("TELLUS_AUDIO_ENGINE_TOKEN")
                .map_err(|_| format!("TELLUS_AUDIO_ENGINE_TOKEN is not set.\n{USAGE}"))?;
            let url = std::env::var("TELLUS_AUDIO_DOWNLOAD_BASE_URL");
            let url = url.as_deref().unwrap_or(DOWNLOAD_SERVICE);
            Archive::Service(DownloadService::new(url, token).map_err(|error| error.to_string())?)
        }
    };
    let kit = installer::install(&folder, platform, &archive)
        .await
        .map_err(|error| error.to_string())?;
    Ok(format!(
        "engine {} ({}) is installed in {}",
        installer::engine_version(),
        platform.name(),
        kit.folder().display()
    ))
}
