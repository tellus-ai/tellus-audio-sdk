# Tellus Audio SDK for Tauri

`tellus-audio-sdk` is a Rust crate for Tauri apps, and other Rust desktop apps, on macOS and Windows x64. It captures the microphone, the speaker, the screen and the camera with the Tellus engine. The engine runs as separate programs that the crate starts and controls, so the app needs no Node.js.

| What | Type | Engine |
|---|---|---|
| Microphone and speaker sound, live | `AudioCapture` | 0.5.3 |
| Screen or camera recording to MP4, with sound for the screen | `ScreenRecorder` | 0.5.3 |
| The live screen as JPEG images | `ImageStream` | 0.5.4 |

The crate is not on crates.io. Apps use it as a git dependency on this repository.

## Install

### 1. Add the crate

```toml
[dependencies]
tellus-audio-sdk = { git = "https://github.com/tellus-ai/tellus-audio-sdk", tag = "v<version>" }
```

`platforms/tauri` is in releases after v0.4.3. Cargo finds the crate in the repository by its name.

| Feature | Adds |
|---|---|
| `speech-server` | `SpeechServer`, which gets capture permits from the Tellus speech server over HTTP |
| `installer` | The `installer` module and the `tellus-audio-install` program. Use it in build tools, not in the app |

### 2. Install the engine

```sh
export TELLUS_AUDIO_ENGINE_TOKEN=<token>
cargo install --git https://github.com/tellus-ai/tellus-audio-sdk --tag v<version> --features installer tellus-audio-sdk
tellus-audio-install src-tauri/target/tellus-engine
```

See [Get an engine token](../flutter/README.md#2-get-an-engine-token). `TELLUS_AUDIO_DOWNLOAD_BASE_URL` selects another download service. `--from <folder>` installs from a downloaded archive and its `.sha256` file, without a token. `--platform` selects `darwin-universal` or `win32-x64-msvc`.

The program installs the engine that its own SDK version pins. To keep it on the version in the app's `Cargo.lock`, call `tellus_audio_sdk::installer::install` from an example or an xtask of the app instead.

### 3. Ship the engine

Put the whole folder in the app's bundle, for example with `bundle.resources` in `tauri.conf.json`, and give its path to `EngineKit::new`. On macOS, sign the programs in it with the app's certificate. The app's `Info.plist` needs `NSMicrophoneUsageDescription`, `NSAudioCaptureUsageDescription` for the speaker and `NSCameraUsageDescription` for the camera.

## Usage

All calls need a Tokio runtime. Dropping a value ends its capture and closes the devices.

### Sound

```rust,ignore
use tellus_audio_sdk::{AudioCapture, AudioCaptureConfig, AudioEvent, EngineKit, SpeechServer};

let kit = EngineKit::new(engine_folder);
let config = AudioCaptureConfig {
    mic_enabled: Some(true),
    speaker_enabled: Some(true),
    ..Default::default()
};
let capture = AudioCapture::create(&kit, &config, |event| match event {
    AudioEvent::Chunk(chunk) => send(chunk.payload()),
    AudioEvent::Failure(failure) if !failure.recoverable => stopped(failure.message),
    _ => {}
})
.await?;
// Engine 0.5.4 does not start without a permit.
capture.authorize("conversation-1", SpeechServer::new(server_url, user_token)).await?;
capture.start().await?;
```

- The pinned engine 0.5.4 opens no microphone or speaker without a permit: `start` fails with `engine_authorization_required`. Starting without a permit needs an engine release that lifts this requirement; the crate itself does not ask for one. `authorize` gets a permit and renews it until the capture is dropped. Implement `PermitIssuer` to get permits through your own server. Never put a company API key in an app.
- `AudioCapture::devices` lists devices without a permit.
- `AudioCapture::command` sends the other commands of the audio host protocol, such as `get_status` and the `close_talk` settings.
- The engine turns the microphone's OS input volume up to the maximum while the microphone is open and restores it afterwards. This crate cannot turn that off yet.

### Identify the connection

`client_identify_message` builds the `client.identify` message, which tells the server which app, computer and user a `/v1/audio` connection belongs to. This crate has no WebSocket, so send the message as one text frame on your own socket when it has opened, once for each connection. It needs no permit, and the server does not answer.

```rust,ignore
use tellus_audio_sdk::{ClientIdentity, EndUser, client_identify_message};

let client = ClientIdentity {
    app_name: Some("My App".into()),
    app_version: Some("1.0.0".into()),
    device_id: Some(device_id), // An ID your app made for this computer.
    end_user: Some(EndUser { subject: Some(user_id), display_name: Some(user_name) }),
};
let message = client_identify_message(&client, Some(&capture));
socket.send(message.to_string()).await?;
```

- Every field is optional. The crate fills the OS, the CPU architecture and the hardware values below.
- `device_id` is sent only when the app sets one. The crate neither creates nor stores a device ID.
- Pass `None` instead of the capture when the app does not use the engine. The message then has no `engine`.
- `AudioCapture::device_identity` returns the OS, the architecture, the hardware values, the version of the running engine and the features that are on. It needs no permit and no server. `denoise` and `vad` follow the configuration and later `set_denoise_enabled` and `set_vad_enabled` commands. The engine cancels echo when it captures the microphone and the speaker together, so `aec` is on only then.

The crate reads these hardware values, so that the server can tell computers apart. They go into `device` of the message as they are, without hashing, and to the server only when the app sends the message.

| Field | macOS | Windows |
|---|---|---|
| `serial_number` | `IOPlatformSerialNumber` | SMBIOS System Information, Serial Number |
| `hardware_uuid` | `IOPlatformUUID` | SMBIOS System Information, UUID |
| `manufacturer` | `Apple` | SMBIOS System Information, Manufacturer |
| `model` | `hw.model` | SMBIOS System Information, Product Name |

- Reading them needs no administrator rights. A value that cannot be read is left out, and the rest is still sent.
- On a self-built PC the serial number can be a placeholder such as `To be filled by O.E.M.`. It is sent unchanged; use `hardware_uuid` there.
- The crate logs none of these values. The message and `DeviceIdentity` hold the serial number and the UUID, so keep both out of the app's logs.

### Screen and camera recording

```rust,ignore
let audio = capture.create_recording_source(PauseMode::Keepalive).await?;
let config = ScreenRecordingConfig {
    capture_id: "conversation-1".into(),
    source: Source::display_at(0.0, 0.0),
    label: "video".into(),
    capture_cursor: true,
    audio: Some(audio),
};
let recorder = ScreenRecorder::start(&kit, folder, &config, |event| log(event)).await?;
recorder.open().await?; // Starts writing.
let output = recorder.stop().await?;
```

Recording the screen or the camera alone needs no permit. Before `Source::Camera`, call `request_camera_permission`: the engine checks the permission but does not ask the user.

### Live screen images

```rust,ignore
let config = ScreenImagesConfig {
    source: Source::display_at(0.0, 0.0),
    max_long_edge: Some(1920),
    frame_rate: 10,
    jpeg_quality: 80,
    capture_cursor: true,
};
let mut screen = ImageStream::start(&kit, &config).await?;
while let Ok(image) = screen.next().await {
    show(image.jpeg);
}
```

`next` waits for a change on the screen and returns only the newest image. The stream ends when the display goes away or its resolution changes, and on Windows also at the lock screen or a UAC prompt. Start a new one then.

## Checks

Run these in this folder. The tests use a fake engine and open no device.

```sh
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all-features
```
