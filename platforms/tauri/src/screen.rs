//! Screen and camera recordings through `screen-capture --root`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::process::{Message, Process};
use crate::{EngineKit, Error, RecordingAudioSource, Result};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Source {
    /// The display that contains this point of the global desktop coordinates.
    DisplayAt { point: Point },
    /// The default camera when `device_id` is `None`.
    Camera {
        #[serde(skip_serializing_if = "Option::is_none")]
        device_id: Option<String>,
    },
}

impl Source {
    pub fn display_at(x: f64, y: f64) -> Source {
        Source::DisplayAt {
            point: Point { x, y },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct PixelSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScreenRecordingConfig {
    /// Your ID for this recording.
    pub capture_id: String,
    pub source: Source,
    /// The engine puts it in the file name, after the time.
    pub label: String,
    pub capture_cursor: bool,
    /// Sound for the MP4, from a started [`AudioCapture`](crate::AudioCapture). Camera recordings have no sound.
    pub audio: Option<RecordingAudioSource>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingOutput {
    /// `None` when nothing was recorded.
    pub file: Option<PathBuf>,
    pub media_duration_us: u64,
    /// Why the recording ended by itself. `None` when the app stopped it.
    #[serde(default, deserialize_with = "engine_error")]
    pub interruption: Option<Error>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum SessionState {
    Arming,
    Armed,
    Recording,
    Paused,
    Sealed,
    Finished {
        output: RecordingOutput,
    },
    Failed {
        #[serde(deserialize_with = "failure")]
        error: Error,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum ScreenEvent {
    State(SessionState),
    /// `stats` and `issue` events, as the engine sent them.
    Other(Value),
    /// `screen-capture` ended, also after the recorder was dropped. Nothing follows.
    Ended(Error),
}

/// One recording written to an MP4 file. Dropping it ends the recording.
pub struct ScreenRecorder(Process);

impl ScreenRecorder {
    /// Opens the source and gets the encoder ready. Nothing is written before [`open`](ScreenRecorder::open).
    ///
    /// The engine writes only inside `folder`, which must exist. `on_event` runs on the task that reads the engine, so
    /// return from it quickly.
    pub async fn start(
        kit: &EngineKit,
        folder: &Path,
        config: &ScreenRecordingConfig,
        mut on_event: impl FnMut(ScreenEvent) + Send + 'static,
    ) -> Result<ScreenRecorder> {
        let args = [OsStr::new("--root"), folder.as_os_str()];
        let process = Process::launch(&kit.screen_capture(), &args, move |message| {
            on_event(match message {
                Message::Event(event) => {
                    match SessionState::deserialize(&event["snapshot"]["state"]) {
                        Ok(state) => ScreenEvent::State(state),
                        Err(_) => ScreenEvent::Other(event),
                    }
                }
                Message::Ended(error) => ScreenEvent::Ended(error),
            });
        })
        .await?;
        let mut wire = json!({
            "captureId": config.capture_id,
            "source": config.source,
            "output": { "type": "file", "label": config.label },
            "captureCursor": config.capture_cursor,
        });
        if let Some(audio) = &config.audio {
            wire["includeAudio"] = json!(true);
            wire["audioInput"] = json!(audio);
        }
        process
            .call(json!({ "type": "start", "config": wire }))
            .await?;
        Ok(ScreenRecorder(process))
    }

    /// Starts or resumes writing.
    pub async fn open(&self) -> Result<()> {
        self.gate("open_gate").await
    }

    /// Pauses writing. The time until the next [`open`](ScreenRecorder::open) is not in the video.
    pub async fn close(&self) -> Result<()> {
        self.gate("close_gate").await
    }

    /// Finishes the file. After a recording ended by itself, it returns what was written until then.
    pub async fn stop(&self) -> Result<RecordingOutput> {
        let mut reply = self.0.call(json!({ "type": "stop" })).await?;
        serde_json::from_value(reply["output"].take()).map_err(Error::protocol)
    }

    async fn gate(&self, command: &str) -> Result<()> {
        self.0
            .call(json!({ "type": command, "boundary": null }))
            .await
            .map(drop)
    }
}

fn failure<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Error, D::Error> {
    Value::deserialize(deserializer).map(|error| Error::from_engine(&error))
}

fn engine_error<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Error>, D::Error> {
    let error = Option::<Value>::deserialize(deserializer)?;
    Ok(error.map(|error| Error::from_engine(&error)))
}
