//! Runs an installed engine on this computer's screen. It needs the screen recording permission:
//! `TELLUS_ENGINE_KIT=<folder> cargo test --test real_engine -- --ignored --nocapture`

use std::time::{Duration, Instant};

use tellus_audio_sdk::{
    AudioCapture, AudioCaptureConfig, DeviceSource, EngineKit, ImageStream, ScreenImagesConfig,
    ScreenRecorder, ScreenRecordingConfig, Source,
};

fn kit() -> EngineKit {
    EngineKit::new(std::env::var_os("TELLUS_ENGINE_KIT").expect("TELLUS_ENGINE_KIT is not set"))
}

#[tokio::test]
#[ignore = "needs an installed engine newer than 0.5.4 that starts without a permit"]
async fn devices_are_listed_and_sound_starts_without_a_permit() {
    for source in [DeviceSource::Microphone, DeviceSource::SystemAudio] {
        let devices = AudioCapture::devices(&kit(), source).await.unwrap();
        println!("{source:?}: {} devices", devices.len());
    }
    let config = AudioCaptureConfig::default();
    let capture = AudioCapture::create(&kit(), &config, |_| {}).await.unwrap();
    // Engine 0.5.4 refuses with `engine_authorization_required`. This needs a release that lifts the requirement.
    capture.start().await.unwrap();
    capture.stop().await.unwrap();
}

/// Creating a capture opens no device, so it needs no permission and no permit.
#[tokio::test]
#[ignore = "needs an installed engine"]
async fn the_engine_version_comes_from_the_running_engine() {
    let config = AudioCaptureConfig::default();
    let capture = AudioCapture::create(&kit(), &config, |_| {}).await.unwrap();
    let identity = capture.device_identity();
    println!("engine {}", identity.engine_version);
    let release: serde_json::Value =
        serde_json::from_str(include_str!("../../../release-assets.json")).unwrap();
    assert!(release["nativeEngineVersion"] == identity.engine_version.as_str());
    assert_eq!(identity.engine_features, ["denoise"]);
}

#[tokio::test]
#[ignore = "needs an installed engine and the screen recording permission"]
async fn the_screen_is_recorded_without_its_pause() {
    let folder = tempfile::tempdir().unwrap();
    let config = ScreenRecordingConfig {
        capture_id: "real".into(),
        source: Source::display_at(1.0, 1.0),
        label: "video".into(),
        capture_cursor: true,
        audio: None,
    };
    let recorder = ScreenRecorder::start(&kit(), folder.path(), &config, |_| {})
        .await
        .unwrap();
    recorder.open().await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    recorder.close().await.unwrap();
    tokio::time::sleep(Duration::from_secs(2)).await;
    recorder.open().await.unwrap();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let output = recorder.stop().await.unwrap();
    println!("{output:?}");
    assert!(output.file.unwrap().metadata().unwrap().len() > 0);
    assert!((1_500_000..3_000_000).contains(&output.media_duration_us));
}

#[tokio::test]
#[ignore = "needs an installed engine newer than 0.5.3 and the screen recording permission"]
async fn the_screen_arrives_as_jpeg() {
    let config = ScreenImagesConfig {
        source: Source::display_at(1.0, 1.0),
        max_long_edge: Some(1280),
        frame_rate: 30,
        jpeg_quality: 80,
        capture_cursor: true,
    };
    let launched = Instant::now();
    let mut screen = ImageStream::start(&kit(), &config).await.unwrap();
    let image = screen.next().await.unwrap();
    println!(
        "{:?} from engine {}, {} bytes after {:?}",
        screen.size(),
        screen.engine_version(),
        image.jpeg.len(),
        launched.elapsed()
    );
    assert!(image.jpeg.starts_with(&[0xff, 0xd8]) && image.jpeg.ends_with(&[0xff, 0xd9]));
    assert_eq!(screen.size().width.max(screen.size().height), 1280);
}
