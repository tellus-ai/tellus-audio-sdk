use crate::Result;

/// Asks the user for the camera when macOS has not asked yet, and returns whether the app may use it.
///
/// The engine checks the permission but does not ask. The app needs `NSCameraUsageDescription` in its Info.plist.
#[cfg(target_os = "macos")]
pub async fn request_camera_permission() -> Result<bool> {
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeVideo};

    let ask = || {
        let (answer, answered) = mpsc::channel();
        let handler = RcBlock::new(move |granted: Bool| {
            let _ = answer.send(granted.as_bool());
        });
        // SAFETY: the constant exists since macOS 10.7, and the block owns only a sender, so any thread may call it.
        unsafe {
            let video = AVMediaTypeVideo.expect("a constant of AVFoundation");
            AVCaptureDevice::requestAccessForMediaType_completionHandler(video, &handler);
        }
        answered.recv().unwrap_or(false)
    };
    tokio::task::spawn_blocking(ask)
        .await
        .map_err(|error| crate::Error::process(error.to_string()))
}

/// Windows shows no dialog to desktop apps, so this is always `true`. When the camera is turned off in the settings,
/// the recording fails with `permission_denied`.
#[cfg(not(target_os = "macos"))]
pub async fn request_camera_permission() -> Result<bool> {
    Ok(true)
}
