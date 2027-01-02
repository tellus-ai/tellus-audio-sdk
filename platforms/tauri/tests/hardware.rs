//! Compares the hardware values of this computer with what its OS tools print. It needs no engine. A failure names only
//! the field, because the values identify this computer.
#![cfg(any(target_os = "macos", windows))]

use std::process::Command;

use tellus_audio_sdk::{ClientIdentity, client_identify_message};

fn output(program: &str, arguments: &[&str]) -> String {
    let output = Command::new(program).args(arguments).output().unwrap();
    String::from_utf8(output.stdout).unwrap()
}

fn compare(expected: [(&str, &str); 4]) {
    let message = client_identify_message(&ClientIdentity::default(), None);
    for (field, value) in expected {
        assert!(message["device"][field] == value, "{field} differs");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn the_hardware_values_match_ioreg_and_sysctl() {
    let registry = output("ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"]);
    let property = |name: &str| {
        registry
            .lines()
            .find_map(|line| line.trim().strip_prefix(&format!("\"{name}\" = \"")))
            .and_then(|value| value.strip_suffix('"'))
            .unwrap_or_else(|| panic!("ioreg has no {name}"))
    };
    compare([
        ("serial_number", property("IOPlatformSerialNumber")),
        ("hardware_uuid", property("IOPlatformUUID")),
        ("manufacturer", "Apple"),
        ("model", output("sysctl", &["-n", "hw.model"]).trim()),
    ]);
}

#[cfg(windows)]
#[test]
fn the_hardware_values_match_cim() {
    let script = "Get-CimInstance Win32_ComputerSystemProduct \
        | Select-Object Vendor, Name, IdentifyingNumber, UUID | ConvertTo-Json -Compress";
    let arguments = ["-NoProfile", "-NonInteractive", "-Command", script];
    let product: serde_json::Value =
        serde_json::from_str(&output("powershell.exe", &arguments)).unwrap();
    let property = |name: &str| {
        product[name]
            .as_str()
            .unwrap_or_else(|| panic!("CIM has no {name}"))
    };
    compare([
        ("serial_number", property("IdentifyingNumber")),
        ("hardware_uuid", property("UUID")),
        ("manufacturer", property("Vendor")),
        ("model", property("Name")),
    ]);
}
