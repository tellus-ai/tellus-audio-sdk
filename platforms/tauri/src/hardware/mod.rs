//! What tells this computer apart from others. The values are what the OS gives, unchanged, and need no administrator
//! rights.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(windows, test))]
mod smbios;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
pub(crate) use macos::read;
#[cfg(windows)]
pub(crate) use windows::read;

/// A value that could not be read is `None`. It has no `Debug`, so that the values do not reach a log.
#[derive(Default)]
pub(crate) struct Hardware {
    pub(crate) serial_number: Option<String>,
    pub(crate) hardware_uuid: Option<String>,
    pub(crate) manufacturer: Option<String>,
    pub(crate) model: Option<String>,
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn read() -> Hardware {
    Hardware::default()
}
