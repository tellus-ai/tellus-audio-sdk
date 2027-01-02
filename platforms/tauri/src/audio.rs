//! Microphone and speaker sound through `audio-host`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use tokio::task::AbortHandle;

use crate::process::{Message, Process};
use crate::{
    AuthorizationRequest, DeviceIdentity, EngineKit, Error, PermitIssuer, Result, hardware,
};

/// What to capture. A field that is `None` keeps the engine's default, which is written next to it.
///
/// The engine turns the OS input volume of the microphone up to the maximum while it is open and restores it when it
/// closes. `audio-host` has no setting for this yet.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioCaptureConfig {
    /// On.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mic_enabled: Option<bool>,
    /// The OS default input. An ID from [`AudioCapture::devices`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mic_device_id: Option<String>,
    /// Off. The sound the computer plays.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_enabled: Option<bool>,
    /// The OS default output. An ID from [`AudioCapture::devices`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_audio_device_id: Option<String>,
    /// 0 dB. −60 to 12.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mic_gain_db: Option<f64>,
    /// 0 dB. −60 to 12.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_gain_db: Option<f64>,
    /// On.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub denoise_enabled: Option<bool>,
    /// `close_talk`, which silences sound that is far from the microphone. The other mode is `general`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub denoise_mode: Option<String>,
    /// Off. Delivers only the parts with speech.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vad_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub processing: Option<AudioProcessingConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<AudioTransportConfig>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProcessingConfig {
    /// 16000 Hz.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chunk_duration_ms: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTransportConfig {
    /// `opus`. The others are `pcm_s16le` and `pcm_f32le`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_bps: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceSource {
    Microphone,
    SystemAudio,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AudioDevice {
    pub id: String,
    pub label: String,
}

/// The encoded sound of a chunk by source.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct AudioData {
    #[serde(deserialize_with = "base64_bytes")]
    pub microphone: Option<Vec<u8>>,
    #[serde(deserialize_with = "base64_bytes")]
    pub system_audio: Option<Vec<u8>>,
    /// The speaker sound when macOS delivers it through screen capture.
    #[serde(deserialize_with = "base64_bytes")]
    pub screen_share_audio: Option<Vec<u8>>,
    /// The speaker's part of a mixed chunk.
    #[serde(deserialize_with = "base64_bytes")]
    pub speaker: Option<Vec<u8>>,
    /// The microphone and the speaker mixed.
    #[serde(deserialize_with = "base64_bytes")]
    pub mixed: Option<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioChunk {
    pub data: AudioData,
    /// `microphone`, `system_audio`, `screen_share_audio` or `microphone_speaker_mix`.
    pub track_source: String,
    pub codec: String,
    pub sample_rate: u32,
    pub sample_count: u32,
    /// Smaller than `sample_count` in a last chunk that is padded with silence.
    pub valid_sample_count: Option<u32>,
    pub duration_ms: u32,
    /// The position of the first sample since the capture started.
    pub sample: u32,
    /// Unix time in milliseconds.
    pub timestamp: i64,
    /// 0.0 to 1.0.
    pub rms: f64,
    pub sequence: Option<u32>,
    /// The sound that is missing right before this chunk.
    pub discontinuity: Option<Discontinuity>,
}

impl AudioChunk {
    /// What the capture is for: the mix when both sources are on, otherwise the source that is on.
    pub fn payload(&self) -> Option<&[u8]> {
        let data = &self.data;
        [
            &data.mixed,
            &data.microphone,
            &data.system_audio,
            &data.screen_share_audio,
        ]
        .into_iter()
        .find_map(|payload| payload.as_deref())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Discontinuity {
    /// `consumer_lag`, `native_overrun`, `device_gap` or `input_held`.
    pub reason: String,
    pub dropped_samples: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct CaptureFailure {
    pub source: String,
    pub message: String,
    pub code: Option<String>,
    /// `true` when the engine goes on capturing.
    pub recoverable: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AudioEvent {
    Chunk(Box<AudioChunk>),
    Failure(CaptureFailure),
    /// The next permit did not arrive. The SDK keeps asking; the engine stops with a [`Failure`](AudioEvent::Failure)
    /// when the current permit runs out.
    RenewalFailed(Error),
    /// An event without a type here, such as `log` or `meeting_sync`, as the engine sent it.
    Other(Value),
    /// `audio-host` ended, also after the capture was dropped. Nothing follows.
    Ended(Error),
}

impl AudioEvent {
    fn read(event: Value) -> AudioEvent {
        let parsed = match event["type"].as_str() {
            Some("chunk") => {
                AudioChunk::deserialize(&event).map(|chunk| AudioEvent::Chunk(chunk.into()))
            }
            Some("capture_error") => CaptureFailure::deserialize(&event).map(AudioEvent::Failure),
            _ => return AudioEvent::Other(event),
        };
        parsed.unwrap_or_else(|error| {
            AudioEvent::Failure(CaptureFailure {
                source: "sdk".into(),
                message: Error::protocol(error).to_string(),
                code: None,
                recoverable: true,
            })
        })
    }
}

/// What a screen recording's sound does while the capture is paused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PauseMode {
    /// Pausing ends the sound of the recording.
    Abort,
    /// The recording waits for the sound to resume.
    Keepalive,
}

/// Where a [`ScreenRecorder`](crate::ScreenRecorder) picks up this capture's sound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordingAudioSource {
    pub port: u16,
    pub token: String,
}

type OnEvent = Arc<Mutex<dyn FnMut(AudioEvent) + Send>>;

/// One capture of the microphone, the speaker or both. Dropping it closes the devices.
pub struct AudioCapture {
    process: Arc<Process>,
    on_event: OnEvent,
    renewal: Mutex<Option<AbortHandle>>,
    denoise: AtomicBool,
    vad: AtomicBool,
    aec: bool,
}

impl Drop for AudioCapture {
    fn drop(&mut self) {
        self.stop_renewing();
    }
}

impl AudioCapture {
    /// Lists the devices without opening one. It needs no permit.
    pub async fn devices(kit: &EngineKit, source: DeviceSource) -> Result<Vec<AudioDevice>> {
        let process = Process::launch(&kit.audio_host(), &[], |_| {}).await?;
        let mut reply = process
            .call(json!({ "type": "list_audio_devices", "source": source }))
            .await?;
        serde_json::from_value(reply["value"]["devices"].take()).map_err(Error::protocol)
    }

    /// Prepares a capture. No device opens before [`start`](AudioCapture::start).
    ///
    /// `on_event` runs on the task that reads the engine, so return from it quickly.
    pub async fn create(
        kit: &EngineKit,
        config: &AudioCaptureConfig,
        on_event: impl FnMut(AudioEvent) + Send + 'static,
    ) -> Result<AudioCapture> {
        let on_event: OnEvent = Arc::new(Mutex::new(on_event));
        let process = Process::launch(&kit.audio_host(), &[], {
            let on_event = on_event.clone();
            move |message| {
                let event = match message {
                    Message::Event(event) => AudioEvent::read(event),
                    Message::Ended(error) => AudioEvent::Ended(error),
                };
                deliver(&on_event, event);
            }
        })
        .await?;
        process
            .call(json!({ "type": "create_capture", "config": config }))
            .await?;
        Ok(AudioCapture {
            process: Arc::new(process),
            on_event,
            renewal: Mutex::new(None),
            denoise: AtomicBool::new(config.denoise_enabled.unwrap_or(true)),
            vad: AtomicBool::new(config.vad_enabled.unwrap_or(false)),
            // The engine has no setting for it: it cancels echo when it captures both sources.
            aec: config.mic_enabled.unwrap_or(true) && config.speaker_enabled.unwrap_or(false),
        })
    }

    /// Gets a permit, applies it and keeps renewing it until the capture is dropped. Call it before
    /// [`start`](AudioCapture::start).
    pub async fn authorize(
        &self,
        conversation_id: impl Into<String>,
        issuer: impl PermitIssuer,
    ) -> Result<()> {
        let conversation_id = conversation_id.into();
        let mut wait = renew_permit(&self.process, &conversation_id, &issuer).await?;
        let process = self.process.clone();
        let on_event = self.on_event.clone();
        let renewal = tokio::spawn(async move {
            loop {
                tokio::time::sleep(wait).await;
                wait = renew_permit(&process, &conversation_id, &issuer)
                    .await
                    .unwrap_or_else(|error| {
                        deliver(&on_event, AudioEvent::RenewalFailed(error));
                        Duration::from_secs(5)
                    });
            }
        });
        self.stop_renewing();
        *self.renewal.lock().unwrap_or_else(PoisonError::into_inner) = Some(renewal.abort_handle());
        Ok(())
    }

    /// The computer and the engine behind this capture. It needs no permit and no server. It reads the hardware values
    /// from the OS each time, and a value the OS does not give is `None`.
    pub fn device_identity(&self) -> DeviceIdentity {
        let features = [
            ("denoise", self.denoise.load(Ordering::Relaxed)),
            ("vad", self.vad.load(Ordering::Relaxed)),
            ("aec", self.aec),
        ];
        let hardware = hardware::read();
        DeviceIdentity {
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
            engine_version: self.process.engine_version.clone(),
            engine_features: features
                .into_iter()
                .filter(|(_, on)| *on)
                .map(|(name, _)| name.into())
                .collect(),
            serial_number: hardware.serial_number,
            hardware_uuid: hardware.hardware_uuid,
            manufacturer: hardware.manufacturer,
            model: hardware.model,
        }
    }

    pub async fn start(&self) -> Result<()> {
        self.run("start").await
    }

    /// The last chunks can still arrive after it returns.
    pub async fn pause(&self) -> Result<()> {
        self.run("pause").await
    }

    pub async fn resume(&self) -> Result<()> {
        self.run("resume").await
    }

    /// No chunk arrives after it returns.
    pub async fn stop(&self) -> Result<()> {
        self.run("stop").await
    }

    pub async fn set_mic_muted(&self, muted: bool) -> Result<()> {
        self.command(json!({ "type": "set_mic_muted", "muted": muted }))
            .await
            .map(drop)
    }

    pub async fn set_speaker_muted(&self, muted: bool) -> Result<()> {
        self.command(json!({ "type": "set_speaker_muted", "muted": muted }))
            .await
            .map(drop)
    }

    pub async fn set_denoise_enabled(&self, enabled: bool) -> Result<()> {
        self.command(json!({ "type": "set_denoise_enabled", "enabled": enabled }))
            .await
            .map(drop)
    }

    /// Lets a screen recording take this capture's sound. The capture must have started.
    pub async fn create_recording_source(&self, mode: PauseMode) -> Result<RecordingAudioSource> {
        let reply = self
            .command(json!({
                "type": "create_recording_audio_source",
                "options": { "pauseMode": mode },
            }))
            .await?;
        serde_json::from_value(reply).map_err(Error::protocol)
    }

    /// Call it after the recording has stopped.
    pub async fn stop_recording_source(&self, source: &RecordingAudioSource) -> Result<()> {
        self.command(json!({ "type": "stop_recording_audio_source", "token": source.token }))
            .await
            .map(drop)
    }

    /// Sends a command of the audio host protocol that has no method here, for example
    /// `{"type": "get_status"}`, and returns the engine's result.
    pub async fn command(&self, command: Value) -> Result<Value> {
        let feature = match command["type"].as_str() {
            Some("set_denoise_enabled") => Some(&self.denoise),
            Some("set_vad_enabled") => Some(&self.vad),
            _ => None,
        };
        let enabled = command["enabled"] == true;
        let reply = self.process.call(command).await?;
        if let Some(feature) = feature {
            feature.store(enabled, Ordering::Relaxed);
        }
        Ok(reply)
    }

    async fn run(&self, name: &str) -> Result<()> {
        self.command(json!({ "type": name })).await.map(drop)
    }

    fn stop_renewing(&self) {
        let mut renewal = self.renewal.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(renewal) = renewal.take() {
            renewal.abort();
        }
    }
}

fn deliver(on_event: &OnEvent, event: AudioEvent) {
    let mut on_event = on_event.lock().unwrap_or_else(PoisonError::into_inner);
    (*on_event)(event);
}

/// Returns how long to wait before the next renewal.
async fn renew_permit(
    process: &Process,
    conversation_id: &str,
    issuer: &impl PermitIssuer,
) -> Result<Duration> {
    let request = process
        .call(json!({ "type": "create_authorization_request", "conversationId": conversation_id }))
        .await?;
    let request = AuthorizationRequest::deserialize(&request).map_err(Error::protocol)?;
    let permit = issuer.issue(conversation_id, &request).await?;
    process
        .call(json!({ "type": "apply_authorization", "token": permit.token }))
        .await?;
    Ok(permit.renew_after)
}

fn base64_bytes<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Vec<u8>>, D::Error> {
    Option::<String>::deserialize(deserializer)?
        .map(|text| STANDARD.decode(text).map_err(serde::de::Error::custom))
        .transpose()
}
