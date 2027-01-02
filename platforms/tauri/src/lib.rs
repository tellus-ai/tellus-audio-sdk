//! Tellus Audio SDK for Tauri and other Rust desktop apps on macOS and Windows.
//!
//! The Tellus engine runs as separate programs (`audio-host`, `screen-capture`) from an installed [`EngineKit`]. This
//! crate starts them, speaks their protocol and hands the app typed values. It needs a Tokio runtime and no Node.js.
//!
//! - [`AudioCapture`]: microphone and speaker sound.
//! - [`ScreenRecorder`]: a screen or camera recording written to MP4.
//! - [`ImageStream`]: the live screen as JPEG images.

mod audio;
mod authorization;
mod camera;
mod error;
mod hardware;
mod identity;
mod images;
#[cfg(feature = "installer")]
pub mod installer;
mod kit;
mod process;
mod screen;

pub use audio::{
    AudioCapture, AudioCaptureConfig, AudioChunk, AudioData, AudioDevice, AudioEvent,
    AudioProcessingConfig, AudioTransportConfig, CaptureFailure, DeviceSource, Discontinuity,
    PauseMode, RecordingAudioSource,
};
#[cfg(feature = "speech-server")]
pub use authorization::SpeechServer;
pub use authorization::{AuthorizationRequest, Permit, PermitIssuer};
pub use camera::request_camera_permission;
pub use error::Error;
pub use identity::{ClientIdentity, DeviceIdentity, EndUser, client_identify_message};
pub use images::{ImageStream, ScreenImage, ScreenImagesConfig};
pub use kit::EngineKit;
pub use screen::{
    PixelSize, Point, RecordingOutput, ScreenEvent, ScreenRecorder, ScreenRecordingConfig,
    SessionState, Source,
};

pub type Result<T> = std::result::Result<T, Error>;
