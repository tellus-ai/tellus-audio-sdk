use std::path::{Path, PathBuf};

/// The folder of an installed engine, with `bin`, `models` and `onnxruntime` in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineKit {
    folder: PathBuf,
}

impl EngineKit {
    pub fn new(folder: impl Into<PathBuf>) -> EngineKit {
        EngineKit {
            folder: folder.into(),
        }
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    /// Whether the programs this crate starts are in the folder. It does not run them.
    pub fn is_installed(&self) -> bool {
        self.audio_host().is_file() && self.screen_capture().is_file()
    }

    pub(crate) fn audio_host(&self) -> PathBuf {
        self.program("audio-host")
    }

    pub(crate) fn screen_capture(&self) -> PathBuf {
        self.program("screen-capture")
    }

    fn program(&self, name: &str) -> PathBuf {
        let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
        self.folder.join("bin").join(file)
    }
}
