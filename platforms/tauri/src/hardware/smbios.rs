//! Reads the System Information structure (type 1) of the SMBIOS table. It calls no OS function, so its tests run on
//! every platform.

use super::Hardware;

/// `raw` is the `RawSMBIOSData` that Windows returns: 8 bytes of header and then the structures. Each structure has its
/// type, its length, its fields and then its strings. Every string ends with a NUL, and another NUL ends the strings.
pub(super) fn system_information(raw: &[u8]) -> Option<Hardware> {
    let mut table = raw.get(8..)?;
    loop {
        let (kind, length) = (*table.first()?, *table.get(1)?);
        let (fields, rest) = table.split_at_checked(length.into())?;
        let end = rest.windows(2).position(|pair| pair == [0, 0])?;
        if kind == 1 {
            // A field holds the number of its string. 0 means that there is none.
            let text = |offset: usize| {
                let index = usize::from(*fields.get(offset)?).checked_sub(1)?;
                let text = rest[..end].split(|byte| *byte == 0).nth(index)?;
                Some(String::from_utf8_lossy(text).into_owned())
            };
            return Some(Hardware {
                manufacturer: text(4),
                model: text(5),
                serial_number: text(7),
                hardware_uuid: fields.get(8..24).and_then(uuid),
            });
        }
        table = &rest[end + 2..];
    }
}

/// The first three parts are little-endian since SMBIOS 2.6. Windows shows every UUID this way.
fn uuid(bytes: &[u8]) -> Option<String> {
    let [a0, a1, a2, a3, b0, b1, c0, c1, d0, d1, node @ ..] = <[u8; 16]>::try_from(bytes).ok()?;
    let a = u32::from_le_bytes([a0, a1, a2, a3]);
    let b = u16::from_le_bytes([b0, b1]);
    let c = u16::from_le_bytes([c0, c1]);
    let d = u16::from_be_bytes([d0, d1]);
    let [e0, e1, e2, e3, e4, e5] = node;
    let e = u64::from_be_bytes([0, 0, e0, e1, e2, e3, e4, e5]);
    Some(format!("{a:08X}-{b:04X}-{c:04X}-{d:04X}-{e:012X}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const UUID: [u8; 16] = [
        0x33, 0x22, 0x11, 0x00, 0x55, 0x44, 0x77, 0x66, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee,
        0x0f,
    ];

    fn structure(kind: u8, fields: &[u8], strings: &[u8]) -> Vec<u8> {
        let length = u8::try_from(4 + fields.len()).unwrap();
        [&[kind, length, 0, 0][..], fields, strings].concat()
    }

    fn raw(structures: &[Vec<u8>]) -> Vec<u8> {
        let table = structures.concat();
        let length = u32::try_from(table.len()).unwrap().to_le_bytes();
        [&[0, 3, 2, 0][..], &length, &table].concat()
    }

    #[test]
    fn the_system_information_is_read_after_other_structures() {
        // Manufacturer 1, product 2, version 3, serial number 4, then the UUID, the wake-up type, the SKU and the family.
        let fields = [&[1, 2, 3, 4][..], &UUID, &[6, 0, 0]].concat();
        let table = raw(&[
            structure(0, &[1, 2], b"BIOS vendor\0BIOS version\0\0"),
            structure(32, &[0; 7], b"\0\0"),
            structure(1, &fields, b"LENOVO\x0021CB000000\0ThinkPad\0TEST-0001\0\0"),
            structure(127, &[], b"\0\0"),
        ]);
        let hardware = system_information(&table).unwrap();
        assert_eq!(hardware.manufacturer.as_deref(), Some("LENOVO"));
        assert_eq!(hardware.model.as_deref(), Some("21CB000000"));
        assert_eq!(hardware.serial_number.as_deref(), Some("TEST-0001"));
        assert_eq!(
            hardware.hardware_uuid.as_deref(),
            Some("00112233-4455-6677-8899-AABBCCDDEE0F")
        );
    }

    #[test]
    fn a_placeholder_stays_and_a_missing_value_is_left_out() {
        // An SMBIOS 2.0 structure ends before the UUID.
        let table = raw(&[structure(1, &[0, 0, 0, 1], b"To be filled by O.E.M.\0\0")]);
        let hardware = system_information(&table).unwrap();
        assert_eq!(
            hardware.serial_number.as_deref(),
            Some("To be filled by O.E.M.")
        );
        assert_eq!(hardware.manufacturer, None);
        assert_eq!(hardware.model, None);
        assert_eq!(hardware.hardware_uuid, None);
    }

    #[test]
    fn a_table_without_system_information_gives_nothing() {
        assert!(system_information(&[]).is_none());
        assert!(system_information(&raw(&[structure(127, &[], b"\0\0")])).is_none());
    }
}
