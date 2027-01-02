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
// Authorization is optional: capture.start() works without this line.
capture.authorize("conversation-1", SpeechServer::new(server_url, user_token)).await?;
capture.start().await?;
```

- Authorization is optional. `start` opens the microphone and speaker without a permit. `authorize` is only needed when connecting to a server; it gets a permit and renews it until the capture is dropped. Implement `PermitIssuer` to get permits through your own server. Never put a company API key in an app.
- To send device and user identity to the server, build the issuer with an identity: `SpeechServer::new(url, token).with_identity(Identity { app_name: Some("MuON".into()), app_version: Some(version), end_user: Some(EndUser { subject, display_name }), server_context: Some(ServerContext { deployment: Deployment::Onprem, server_id }) })`. The SDK fills `device.{os,arch,engine_version,device_id}` from the engine; the app supplies the rest. Identity is optional and only sent when set.
- `AudioCapture::devices` lists devices without a permit.
- `AudioCapture::command` sends the other commands of the audio host protocol, such as `get_status` and the `close_talk` settings.
- The engine turns the microphone's OS input volume up to the maximum while the microphone is open and restores it afterwards. This crate cannot turn that off yet.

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
