import { execFile } from 'node:child_process';
import type { ClientHardware } from '../../../bindings/typescript/client-identity.js';

/** What the program prints, or an empty string when it fails. */
function output(program: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(program, args, { windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

async function macHardware(): Promise<ClientHardware> {
  const [registry, model] = await Promise.all([
    output('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']),
    output('/usr/sbin/sysctl', ['-n', 'hw.model']),
  ]);
  return {
    serial_number: /"IOPlatformSerialNumber" = "(.*)"/.exec(registry)?.[1],
    hardware_uuid: /"IOPlatformUUID" = "(.*)"/.exec(registry)?.[1],
    manufacturer: 'Apple',
    model: model.trim() || undefined,
  };
}

/** Win32_ComputerSystemProduct holds the values of the SMBIOS System Information. */
async function windowsHardware(): Promise<ClientHardware> {
  const printed = await output('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_ComputerSystemProduct | Select-Object Vendor, Name, IdentifyingNumber, UUID | ConvertTo-Json -Compress']);
  const product: Record<string, string | null> = JSON.parse(printed || '{}');
  return {
    serial_number: product.IdentifyingNumber ?? undefined,
    hardware_uuid: product.UUID ?? undefined,
    manufacturer: product.Vendor ?? undefined,
    model: product.Name ?? undefined,
  };
}

/**
 * Reads the hardware values of this computer in the background, without administrator rights. A value that cannot be
 * read is undefined. The values identify the computer, so keep them out of logs.
 */
export async function readHardware(platform: string): Promise<ClientHardware> {
  if (platform === 'darwin') return macHardware();
  if (platform === 'win32') return windowsHardware();
  return {};
}
