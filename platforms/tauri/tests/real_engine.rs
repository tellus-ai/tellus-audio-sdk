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
#[ignore = "needs an installed engine"]
async fn devices_are_listed_and_sound_needs_a_permit() {
    for source in [DeviceSource::Microphone, DeviceSource::SystemAudio] {
        let devices = AudioCapture::devices(&kit(), source).await.unwrap();
        println!("{source:?}: {} devices", devices.len());
    }
    let config = AudioCaptureConfig::default();
    let capture = AudioCapture::create(&kit(), &config, |_| {}).await.unwrap();
    let refused = capture.start().await.unwrap_err();
    assert_eq!(refused.code, "engine_authorization_required");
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
#[ignore = "needs an installed engine newer than 0.5.4 and the screen recording permission"]
async fn the_screen_arrives_as_png_or_jpeg() {
    for (jpeg_quality, start, end) in [
        (None, &b"\x89PNG\r\n\x1a\n"[..], &b"IEND\xaeB`\x82"[..]),
        (Some(80), &b"\xff\xd8"[..], &b"\xff\xd9"[..]),
    ] {
        let config = ScreenImagesConfig {
            source: Source::display_at(1.0, 1.0),
            max_long_edge: Some(1280),
            frame_rate: 30,
            jpeg_quality,
            capture_cursor: true,
        };
        let launched = Instant::now();
        let mut screen = ImageStream::start(&kit(), &config).await.unwrap();
        let image = screen.next().await.unwrap();
        println!(
            "{:?} from engine {}, {} bytes of {:?} after {:?}",
            screen.size(),
            screen.engine_version(),
            image.data.len(),
            image.format,
            launched.elapsed()
        );
        assert!(image.data.starts_with(start) && image.data.ends_with(end));
        assert_eq!(screen.size().width.max(screen.size().height), 1280);
    }
}
