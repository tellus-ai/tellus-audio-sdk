//! The live screen as PNG or JPEG images through `screen-capture --images`.

use std::ffi::OsStr;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncBufReadExt;
use tokio::process::ChildStdin;
use tokio::sync::watch;
use tokio::time::timeout;

use crate::process::{TIMEOUT, ended, spawn};
use crate::{EngineKit, Error, PixelSize, Result, Source};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenImagesConfig {
    /// Only [`Source::DisplayAt`].
    pub source: Source,
    /// The longest side in pixels, 16 or more. Larger screens are scaled down. `None` keeps the screen's size.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_long_edge: Option<u32>,
    /// The most images per second, 1 to 60.
    pub frame_rate: u32,
    /// `None`, the default choice, gives PNG and needs an engine newer than 0.5.4. 1 to 100 gives JPEG of that quality.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jpeg_quality: Option<u32>,
    pub capture_cursor: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageFormat {
    Png,
    Jpeg,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScreenImage {
    /// Counts the images the engine sent.
    pub sequence: u64,
    /// Nanoseconds on the engine's monotonic clock.
    pub captured_at: u64,
    pub format: ImageFormat,
    pub data: Vec<u8>,
}

#[derive(Default)]
struct Latest {
    image: Option<ScreenImage>,
    end: Option<Error>,
}

/// The screen's newest image. The engine sends one only when the screen changes.
///
/// Dropping it ends the capture. It needs an engine newer than 0.5.3; an older one ends at once and
/// [`start`](ImageStream::start) fails.
pub struct ImageStream {
    size: PixelSize,
    engine_version: String,
    latest: watch::Receiver<Latest>,
    returned: Option<u64>,
    _stdin: ChildStdin,
}

impl ImageStream {
    pub async fn start(kit: &EngineKit, config: &ScreenImagesConfig) -> Result<ImageStream> {
        let config = serde_json::to_string(config).expect("the config has only plain values");
        let args = [OsStr::new("--images"), OsStr::new(&config)];
        let (mut child, stdin, stdout) = spawn(&kit.screen_capture(), &args)?;
        let mut lines = stdout.lines();
        let first = timeout(TIMEOUT, lines.next_line())
            .await
            .map_err(|_| Error::process("the screen images did not start in time"))?;
        let Ok(Some(first)) = first else {
            let mut error = ended(&mut child).await;
            error.detail.push_str(
                " before it sent an image. Screen images need an engine newer than 0.5.3",
            );
            return Err(error);
        };
        let started = match read(&first)? {
            Event::Started(started) => started,
            Event::Failed(error) => return Err(error),
            Event::Image(_) => {
                return Err(Error::process("the engine sent an image before `started`"));
            }
        };

        let (newest, latest) = watch::channel(Latest::default());
        tokio::spawn(async move {
            let mut failed = None;
            // A program that is killed can leave half a line behind.
            while let Ok(Some(line)) = lines.next_line().await {
                match read(&line) {
                    Ok(Event::Image(image)) => {
                        newest.send_modify(|latest| latest.image = Some(image));
                    }
                    Ok(Event::Failed(error)) => failed = Some(error),
                    Ok(Event::Started(_)) | Err(_) => {}
                }
            }
            let exit = ended(&mut child).await;
            newest.send_modify(|latest| latest.end = Some(failed.unwrap_or(exit)));
        });
        Ok(ImageStream {
            size: started.size,
            engine_version: started.engine_version,
            latest,
            returned: None,
            _stdin: stdin,
        })
    }

    pub fn size(&self) -> PixelSize {
        self.size
    }

    pub fn engine_version(&self) -> &str {
        &self.engine_version
    }

    /// Waits for an image newer than the last one it returned, and skips those in between.
    ///
    /// It fails when the capture has ended, for example with `source_ended` when the display went away, the resolution
    /// changed, or Windows showed its lock screen. Start a new stream then; it does not restart by itself.
    pub async fn next(&mut self) -> Result<ScreenImage> {
        let returned = self.returned;
        let is_new = |image: &ScreenImage| returned != Some(image.sequence);
        let latest = self
            .latest
            .wait_for(|latest| latest.image.as_ref().is_some_and(is_new) || latest.end.is_some())
            .await
            .map_err(|_| Error::process("the screen images ended"))?;
        if let Some(image) = latest.image.as_ref().filter(|image| is_new(image)) {
            self.returned = Some(image.sequence);
            return Ok(image.clone());
        }
        Err(latest.end.clone().expect("one of the two is there"))
    }
}

enum Event {
    Started(Started),
    Image(ScreenImage),
    Failed(Error),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Started {
    engine_version: String,
    size: PixelSize,
}

fn read(line: &str) -> Result<Event> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Image {
        sequence: u64,
        captured_at: String,
        #[serde(flatten)]
        data: Data,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    enum Data {
        Png(String),
        Jpeg(String),
    }
    let message: Value = serde_json::from_str(line).map_err(Error::protocol)?;
    let event = &message["event"];
    match event["type"].as_str() {
        Some("started") => Started::deserialize(event)
            .map(Event::Started)
            .map_err(Error::protocol),
        Some("image") => {
            let image = Image::deserialize(event).map_err(Error::protocol)?;
            let (format, data) = match image.data {
                Data::Png(data) => (ImageFormat::Png, data),
                Data::Jpeg(data) => (ImageFormat::Jpeg, data),
            };
            let broken =
                |error: &dyn std::fmt::Display| Error::process(format!("broken image: {error}"));
            Ok(Event::Image(ScreenImage {
                sequence: image.sequence,
                captured_at: image.captured_at.parse().map_err(|error| broken(&error))?,
                format,
                data: STANDARD.decode(data).map_err(|error| broken(&error))?,
            }))
        }
        Some("failed") => Ok(Event::Failed(Error::from_engine(&event["error"]))),
        _ => Err(Error::process("the engine sent an unknown event")),
    }
}
