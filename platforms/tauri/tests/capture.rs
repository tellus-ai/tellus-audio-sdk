//! Runs the SDK against `examples/fake_engine.rs`, so no device opens. `cargo test` builds the example first.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tellus_audio_sdk::{
    AudioCapture, AudioCaptureConfig, AudioDevice, AudioEvent, AuthorizationRequest,
    DeviceIdentity, DeviceSource, EngineKit, Error, ImageStream, PauseMode, Permit, PermitIssuer,
    PixelSize, Result, ScreenEvent, ScreenImagesConfig, ScreenRecorder, ScreenRecordingConfig,
    SessionState, Source,
};
use tempfile::TempDir;
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

struct Kit {
    folder: TempDir,
    engine: EngineKit,
}

impl Kit {
    fn new() -> Kit {
        let folder = tempfile::tempdir().unwrap();
        let file = format!("examples/fake_engine{}", std::env::consts::EXE_SUFFIX);
        let test = std::env::current_exe().unwrap();
        // How deep Cargo puts a test program differs between its versions.
        let fake = test
            .ancestors()
            .map(|folder| folder.join(&file))
            .find(|path| path.is_file())
            .expect("`cargo test` without a target filter builds the example");
        std::fs::create_dir(folder.path().join("bin")).unwrap();
        for name in ["audio-host", "screen-capture"] {
            let program = format!("bin/{name}{}", std::env::consts::EXE_SUFFIX);
            std::fs::copy(&fake, folder.path().join(program)).unwrap();
        }
        let engine = EngineKit::new(folder.path());
        assert!(engine.is_installed());
        Kit { folder, engine }
    }

    fn commands(&self) -> Vec<Value> {
        let log = std::fs::read_to_string(self.folder.path().join("bin/commands.jsonl"));
        log.unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    async fn closed(&self) {
        while !self.commands().contains(&json!({ "type": "closed" })) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

async fn soon<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(20), future)
        .await
        .expect("it took too long")
}

/// Renews every 50 ms, and refuses every request after the first `limit`.
struct Permits {
    asked: Arc<Mutex<Vec<(String, AuthorizationRequest)>>>,
    limit: u64,
    count: AtomicU64,
}

impl Permits {
    fn new(limit: u64) -> Permits {
        Permits {
            asked: Arc::default(),
            limit,
            count: AtomicU64::new(0),
        }
    }
}

impl PermitIssuer for Permits {
    async fn issue(&self, conversation: &str, request: &AuthorizationRequest) -> Result<Permit> {
        self.asked
            .lock()
            .unwrap()
            .push((conversation.to_owned(), request.clone()));
        if self.count.fetch_add(1, Ordering::SeqCst) >= self.limit {
            return Err(Error::new("refused", "no more permits"));
        }
        Ok(Permit {
            token: format!("permit-{}", request.sequence),
            renew_after: Duration::from_millis(50),
        })
    }
}

async fn capture(
    kit: &Kit,
    config: AudioCaptureConfig,
) -> (AudioCapture, UnboundedReceiver<AudioEvent>) {
    let (events, received) = unbounded_channel();
    let capture = AudioCapture::create(&kit.engine, &config, move |event| {
        let _ = events.send(event);
    });
    (capture.await.unwrap(), received)
}

#[tokio::test]
async fn devices_are_listed_without_a_permit() {
    let kit = Kit::new();
    let devices = AudioCapture::devices(&kit.engine, DeviceSource::SystemAudio);
    let expected = AudioDevice {
        id: "system_audio-1".into(),
        label: "Built-in".into(),
    };
    assert_eq!(devices.await.unwrap(), [expected]);
}

#[tokio::test]
async fn capture_starts_without_a_permit() {
    let kit = Kit::new();
    let config = AudioCaptureConfig {
        mic_enabled: Some(true),
        ..Default::default()
    };
    let (capture, _events) = capture(&kit, config).await;
    // Authorization is optional: capture starts with no permit and no issuer.
    capture.start().await.unwrap();
    capture.stop().await.unwrap();
}

/// Issues one permit and records what it was asked, and it wants the engine device identity.
struct IdentityIssuer {
    asked: Arc<Mutex<Vec<AuthorizationRequest>>>,
}

impl PermitIssuer for IdentityIssuer {
    fn wants_device_identity(&self) -> bool {
        true
    }

    async fn issue(&self, _conversation: &str, request: &AuthorizationRequest) -> Result<Permit> {
        self.asked.lock().unwrap().push(request.clone());
        Ok(Permit {
            token: "permit".into(),
            renew_after: Duration::from_secs(3600),
        })
    }
}

#[tokio::test]
async fn the_sdk_attaches_the_engine_device_identity_when_the_issuer_asks() {
    let kit = Kit::new();
    let config = AudioCaptureConfig {
        mic_enabled: Some(true),
        ..Default::default()
    };
    let (capture, _events) = capture(&kit, config).await;
    let asked = Arc::new(Mutex::new(Vec::new()));
    capture
        .authorize(
            "talk",
            IdentityIssuer {
                asked: asked.clone(),
            },
        )
        .await
        .unwrap();
    let request = asked.lock().unwrap().first().cloned().unwrap();
    assert_eq!(
        request.device,
        Some(DeviceIdentity {
            os: "macos".into(),
            arch: "arm64".into(),
            engine_version: "0.4.4".into(),
            device_id: "device-1".into(),
        }),
    );
}

#[tokio::test]
async fn mixed_sound_arrives_while_permits_are_renewed() {
    let kit = Kit::new();
    let config = AudioCaptureConfig {
        mic_enabled: Some(true),
        speaker_enabled: Some(true),
        ..Default::default()
    };
    let (capture, mut events) = capture(&kit, config).await;
    let permits = Permits::new(3);
    let asked = permits.asked.clone();
    capture.authorize("talk", permits).await.unwrap();
    capture.start().await.unwrap();
    let source = capture.create_recording_source(PauseMode::Keepalive);
    let source = source.await.unwrap();
    assert_eq!((source.port, source.token.as_str()), (4321, "link"));

    let mut heard = 0;
    let error = soon(async {
        loop {
            match events.recv().await.unwrap() {
                AudioEvent::Chunk(chunk) => {
                    assert_eq!(chunk.payload(), Some(&[0xe8, 0x03][..]));
                    heard += 1;
                }
                AudioEvent::RenewalFailed(error) => return error,
                other => panic!("{other:?}"),
            }
        }
    });
    assert_eq!(error.await.code, "refused");
    assert!(heard > 0);
    let asked = asked.lock().unwrap().clone();
    let sequences: Vec<u64> = asked.iter().map(|(_, request)| request.sequence).collect();
    assert_eq!(sequences, [1, 2, 3, 4]);
    assert_eq!(asked[0].0, "talk");

    capture.stop().await.unwrap();
    drop(capture);
    soon(kit.closed()).await;
    let created = &kit.commands()[0];
    assert_eq!(
        *created,
        json!({ "type": "create_capture", "config": { "micEnabled": true, "speakerEnabled": true } })
    );
}

#[tokio::test]
async fn a_lost_device_and_the_end_of_the_engine_are_reported() {
    let kit = Kit::new();
    let config = AudioCaptureConfig {
        mic_enabled: Some(true),
        mic_device_id: Some("unplug".into()),
        ..Default::default()
    };
    let (capture, mut events) = capture(&kit, config).await;
    capture.authorize("talk", Permits::new(100)).await.unwrap();
    capture.start().await.unwrap();
    soon(async {
        assert!(matches!(events.recv().await, Some(AudioEvent::Chunk(_))));
        let Some(AudioEvent::Failure(failure)) = events.recv().await else {
            panic!("the lost device was not reported");
        };
        assert_eq!(failure.code.as_deref(), Some("device_lost"));
        assert!(!failure.recoverable);
        drop(capture);
        assert!(matches!(events.recv().await, Some(AudioEvent::Ended(_))));
        assert!(events.recv().await.is_none());
    })
    .await;
}

#[tokio::test]
async fn a_recording_is_written_with_sound_and_reports_why_it_ended() {
    let kit = Kit::new();
    let (events, mut received) = unbounded_channel();
    let folder: &Path = kit.folder.path();
    let config = ScreenRecordingConfig {
        capture_id: "c1".into(),
        source: Source::display_at(-400.0, 300.0),
        label: "video".into(),
        capture_cursor: true,
        audio: Some(serde_json::from_value(json!({ "port": 4321, "token": "link" })).unwrap()),
    };
    let recorder = ScreenRecorder::start(&kit.engine, folder, &config, move |event| {
        let _ = events.send(event);
    });
    let recorder = recorder.await.unwrap();
    recorder.open().await.unwrap();
    recorder.close().await.unwrap();
    let output = recorder.stop().await.unwrap();
    let file: PathBuf = folder.join("video.mp4");
    assert_eq!(output.file.as_deref(), Some(file.as_path()));
    assert_eq!(output.interruption, None);
    drop(recorder);

    let mut states = Vec::new();
    soon(async {
        while let Some(event) = received.recv().await {
            if let ScreenEvent::State(state) = event {
                states.push(state);
            }
        }
    })
    .await;
    assert_eq!(states[..2], [SessionState::Armed, SessionState::Recording]);
    let SessionState::Finished { output } = &states[2] else {
        panic!("{states:?}");
    };
    let gone = Error::new("source_ended", "display removed");
    assert_eq!(output.interruption, Some(gone));

    soon(kit.closed()).await;
    let start = json!({ "type": "start", "config": {
        "captureId": "c1",
        "source": { "type": "display_at", "point": { "x": -400.0, "y": 300.0 } },
        "output": { "type": "file", "label": "video" },
        "captureCursor": true,
        "includeAudio": true,
        "audioInput": { "port": 4321, "token": "link" },
    }});
    assert_eq!(kit.commands()[0], start);
}

fn images(frame_rate: u32) -> ScreenImagesConfig {
    ScreenImagesConfig {
        source: Source::display_at(1.0, 1.0),
        max_long_edge: Some(1920),
        frame_rate,
        jpeg_quality: 80,
        capture_cursor: true,
    }
}

#[tokio::test]
async fn the_newest_image_is_returned_once() {
    let kit = Kit::new();
    let mut stream = ImageStream::start(&kit.engine, &images(30)).await.unwrap();
    let size = PixelSize {
        width: 1920,
        height: 1243,
    };
    assert_eq!(stream.size(), size);
    let newest = soon(async {
        loop {
            let image = stream.next().await.unwrap();
            if image.sequence == 2 {
                return image;
            }
        }
    });
    let newest = newest.await;
    assert_eq!(newest.jpeg, [0xff, 0xd8, 0xff, 0xd9]);
    assert_eq!(newest.captured_at, 299_283_378_182_291);
    let again = tokio::time::timeout(Duration::from_millis(100), stream.next());
    assert!(again.await.is_err(), "the same image came twice");
    drop(stream);
    soon(kit.closed()).await;
}

#[tokio::test]
async fn an_image_stream_ends_with_the_engine_reason() {
    let kit = Kit::new();
    let refused = ImageStream::start(&kit.engine, &images(1)).await;
    assert_eq!(refused.err().unwrap().code, "permission_denied");

    let mut stream = ImageStream::start(&kit.engine, &images(2)).await.unwrap();
    let error = soon(async {
        loop {
            if let Err(error) = stream.next().await {
                return error;
            }
        }
    });
    assert_eq!(error.await.code, "source_ended");
    assert_eq!(stream.next().await.unwrap_err().code, "source_ended");
}

#[tokio::test]
async fn a_kit_without_programs_is_explained() {
    let kit = EngineKit::new("not-installed");
    assert!(!kit.is_installed());
    let error = AudioCapture::devices(&kit, DeviceSource::Microphone).await;
    assert_eq!(error.unwrap_err().code, "process_unavailable");
}
