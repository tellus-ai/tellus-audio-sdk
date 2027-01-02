//! What the app tells the server about the computer, the app, the user and the engine.

use std::env::consts;

use serde::Serialize;
use serde_json::{Value, json};

use crate::{AudioCapture, hardware};

/// The computer this capture runs on and the engine it uses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceIdentity {
    /// `macos` or `windows`.
    pub os: String,
    /// `aarch64` or `x86_64`.
    pub arch: String,
    /// The version the running `audio-host` reported.
    pub engine_version: String,
    /// The features that are on: `denoise`, `vad` and `aec`.
    pub engine_features: Vec<String>,
    /// The serial number of the computer. `None` when the OS does not give it. Keep it out of logs.
    pub serial_number: Option<String>,
    /// The hardware UUID of the computer, as the OS shows it. `None` when the OS does not give it. Keep it out of logs.
    pub hardware_uuid: Option<String>,
    /// `Apple` on macOS.
    pub manufacturer: Option<String>,
    /// For example `Mac15,6`.
    pub model: Option<String>,
}

/// What the app adds to [`client_identify_message`]. Every field is optional.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ClientIdentity {
    pub app_name: Option<String>,
    pub app_version: Option<String>,
    /// The app's own ID for this computer. The SDK neither creates nor stores one.
    pub device_id: Option<String>,
    pub end_user: Option<EndUser>,
}

/// The user the app is acting for.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct EndUser {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

/// Builds the `client.identify` message. Send it as one text frame on your own `/v1/audio` WebSocket when it has
/// opened, once for each connection. It needs no permit, and the server does not answer it.
///
/// The message holds the serial number and the hardware UUID of this computer, so keep it out of logs.
///
/// `capture` is the capture whose sound goes to this connection. Pass `None` when the app does not use the engine.
pub fn client_identify_message(client: &ClientIdentity, capture: Option<&AudioCapture>) -> Value {
    let mut device = json!({ "os": consts::OS, "arch": consts::ARCH });
    let hardware = hardware::read();
    for (name, value) in [
        ("device_id", &client.device_id),
        ("app_name", &client.app_name),
        ("app_version", &client.app_version),
        ("serial_number", &hardware.serial_number),
        ("hardware_uuid", &hardware.hardware_uuid),
        ("manufacturer", &hardware.manufacturer),
        ("model", &hardware.model),
    ] {
        if let Some(value) = value {
            device[name] = json!(value);
        }
    }
    let mut message = json!({ "type": "client.identify", "version": 1, "device": device });
    if let Some(end_user) = &client.end_user {
        message["end_user"] = json!(end_user);
    }
    if let Some(capture) = capture {
        let identity = capture.device_identity();
        message["engine"] = json!({
            "version": identity.engine_version,
            "features": identity.engine_features,
        });
    }
    message
}
