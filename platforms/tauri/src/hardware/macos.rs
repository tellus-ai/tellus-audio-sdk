use std::ffi::CStr;
use std::ptr::null_mut;

use objc2_core_foundation::{CFDictionary, CFRetained, CFString};
use objc2_io_kit::{
    IO_OBJECT_NULL, IOObjectRelease, IORegistryEntryCreateCFProperty, IOServiceGetMatchingService,
    IOServiceMatching, io_service_t,
};

use super::Hardware;

pub(crate) fn read() -> Hardware {
    // SAFETY: the name is a C string. The matching dictionary is a CFDictionary whose ownership the lookup takes, and
    // port 0 is the default main port.
    let platform = unsafe {
        let matching = IOServiceMatching(c"IOPlatformExpertDevice".as_ptr());
        let matching = matching.map(|found| CFRetained::cast_unchecked::<CFDictionary>(found));
        IOServiceGetMatchingService(0, matching)
    };
    let mut hardware = Hardware {
        manufacturer: Some("Apple".into()),
        model: model(),
        ..Default::default()
    };
    if platform != IO_OBJECT_NULL {
        hardware.serial_number = property(platform, "IOPlatformSerialNumber");
        hardware.hardware_uuid = property(platform, "IOPlatformUUID");
        IOObjectRelease(platform);
    }
    hardware
}

fn property(platform: io_service_t, name: &str) -> Option<String> {
    let name = CFString::from_str(name);
    // SAFETY: `platform` is a registry entry that is still held. No allocator means the default one.
    let value = unsafe { IORegistryEntryCreateCFProperty(platform, Some(&name), None, 0) }?;
    Some(value.downcast::<CFString>().ok()?.to_string())
}

fn model() -> Option<String> {
    let mut text = [0_u8; 256];
    let mut length = text.len();
    // SAFETY: the name is a C string, and `length` is the size of the buffer.
    let status = unsafe {
        libc::sysctlbyname(
            c"hw.model".as_ptr(),
            text.as_mut_ptr().cast(),
            &mut length,
            null_mut(),
            0,
        )
    };
    if status != 0 {
        return None;
    }
    let model = CStr::from_bytes_until_nul(&text).ok()?;
    Some(model.to_string_lossy().into_owned())
}
