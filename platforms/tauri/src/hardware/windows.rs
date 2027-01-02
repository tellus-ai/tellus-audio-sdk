use std::ptr::null_mut;

use windows_sys::Win32::System::SystemInformation::{GetSystemFirmwareTable, RSMB};

use super::{Hardware, smbios};

pub(crate) fn read() -> Hardware {
    // SAFETY: without a buffer it only returns the size of the table.
    let size = unsafe { GetSystemFirmwareTable(RSMB, 0, null_mut(), 0) };
    let mut table = vec![0; size as usize];
    // SAFETY: the buffer is `size` bytes long.
    unsafe { GetSystemFirmwareTable(RSMB, 0, table.as_mut_ptr(), size) };
    smbios::system_information(&table).unwrap_or_default()
}
