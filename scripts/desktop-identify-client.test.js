const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const { nativeEngineVersion } = require('../release-assets.json');
const hardwarePath = path.resolve(__dirname, '../platforms/desktop/runtime/platforms/desktop/electron/hardware.js');
const wrapperPath = path.resolve(__dirname, '../platforms/desktop/runtime/platforms/desktop/electron/index.js');
const HARDWARE = { serial_number: 'TEST-0001', hardware_uuid: '00112233-4455-6677-8899-AABBCCDDEE0F', manufacturer: 'Apple', model: 'Mac15,6' };

function wrapper({ platform = 'darwin', arch = 'arm64', hardware = Promise.resolve(HARDWARE), engineVersion = nativeEngineVersion } = {}) {
  const exports = {};
  class NativeAudioCapture {
    constructor(config) { this.denoiseActive = config.denoiseEnabled ?? true; }
    getStatus() { return { engineVersion, denoiseActive: this.denoiseActive }; }
    async setDenoiseEnabled(enabled) { this.denoiseActive = enabled; }
    setVadEnabled() {}
  }
  vm.runInNewContext(fs.readFileSync(wrapperPath, 'utf8'), { exports, require(specifier) {
    if (specifier === './runtime/engine-runtime.js') return { prepareEngineRuntime: () => ({ nativeBinding: { AudioCapture: NativeAudioCapture } }) };
    if (specifier === 'node:os') return { ...require('node:os'), platform: () => platform, arch: () => arch };
    if (specifier === './hardware.js') return { readHardware: () => hardware };
    return specifier.startsWith('.') ? require(path.resolve(path.dirname(wrapperPath), specifier)) : require(specifier);
  } }, { filename: wrapperPath });
  return exports;
}

function socket(readyState) {
  const target = new EventTarget();
  return {
    readyState, sent: [],
    send(data) { this.sent.push(JSON.parse(data)); },
    addEventListener: (...args) => target.addEventListener(...args),
    removeEventListener: (...args) => target.removeEventListener(...args),
    open() { this.readyState = 1; target.dispatchEvent(new Event('open')); },
  };
}

const settled = () => new Promise(resolve => setImmediate(resolve));

test('desktop identifies itself once when the socket opens, without authorization', async () => {
  const { AudioCapture, identifyClient } = wrapper();
  const connection = socket(0);
  identifyClient(connection, {
    appName: 'Notes', appVersion: '1.0.0', deviceId: 'device-1',
    endUser: { subject: 'user-1', displayName: 'Kim' },
    capture: new AudioCapture({ speakerEnabled: true, vadEnabled: true }),
  });
  await settled();
  assert.deepEqual(connection.sent, []);
  connection.open();
  connection.open();
  assert.deepEqual(connection.sent, [{
    type: 'client.identify',
    version: 1,
    device: { device_id: 'device-1', os: 'macos', arch: 'aarch64', app_name: 'Notes', app_version: '1.0.0', ...HARDWARE },
    end_user: { subject: 'user-1', display_name: 'Kim' },
    engine: { version: nativeEngineVersion, features: ['denoise', 'vad', 'aec'] },
  }]);
});

test('desktop sends the version the running engine reports, not the pinned one', async () => {
  const { AudioCapture, identifyClient } = wrapper({ engineVersion: '9.8.7' });
  const connection = socket(1);
  identifyClient(connection, { capture: new AudioCapture() });
  await settled();
  assert.deepEqual(connection.sent[0].engine, { version: '9.8.7', features: ['denoise'] });
});

test('a desktop app without the engine still sends the OS and the architecture when no hardware value was read', async () => {
  for (const [platform, arch, device] of [
    ['win32', 'x64', { os: 'windows', arch: 'x86_64' }],
    ['linux', 'x64', { os: 'linux', arch: 'x86_64' }],
  ]) {
    const connection = socket(1);
    wrapper({ platform, arch, hardware: Promise.resolve({ serial_number: undefined }) }).identifyClient(connection);
    await settled();
    assert.deepEqual(connection.sent, [{ type: 'client.identify', version: 1, device }]);
  }
});

test('desktop waits for the hardware values on a socket that is already open', async () => {
  let finish;
  const { identifyClient } = wrapper({ hardware: new Promise(resolve => { finish = resolve; }) });
  const connection = socket(0);
  identifyClient(connection);
  connection.open();
  await settled();
  assert.deepEqual(connection.sent, []);
  finish(HARDWARE);
  await settled();
  assert.deepEqual(connection.sent, [{ type: 'client.identify', version: 1, device: { os: 'macos', arch: 'aarch64', ...HARDWARE } }]);
});

test('desktop sends nothing when the socket has closed before the hardware values are read', async () => {
  let finish;
  const { identifyClient } = wrapper({ hardware: new Promise(resolve => { finish = resolve; }) });
  const connection = socket(1);
  identifyClient(connection);
  connection.readyState = 3;
  finish(HARDWARE);
  await settled();
  assert.deepEqual(connection.sent, []);
});

/** Reads the hardware with programs that print `outputs`. A program without an output fails. */
async function readHardware(platform, outputs) {
  const exports = {};
  const calls = [];
  vm.runInNewContext(fs.readFileSync(hardwarePath, 'utf8'), { exports, require: () => ({
    execFile(program, args, options, done) {
      const name = path.posix.basename(program);
      calls.push({ name, args: [...args], windowsHide: options.windowsHide });
      if (name in outputs) done(null, outputs[name], '');
      else done(new Error('failed'), '', '');
    },
  }) }, { filename: hardwarePath });
  // JSON leaves out what was not read, as the message does.
  return { hardware: JSON.parse(JSON.stringify(await exports.readHardware(platform))), calls };
}

test('macOS hardware comes from ioreg and sysctl, and a failed program drops only its values', async () => {
  const ioreg = '+-o J000 <class IOPlatformExpertDevice>\n    {\n      "IOPlatformUUID" = "00112233-4455-6677-8899-AABBCCDDEE0F"\n'
    + '      "IOPlatformSerialNumber" = "TEST-0001"\n    }\n';
  const { model, ...withoutModel } = HARDWARE;
  assert.deepEqual((await readHardware('darwin', { ioreg, sysctl: 'Mac15,6\n' })).hardware, HARDWARE);
  assert.deepEqual((await readHardware('darwin', { ioreg })).hardware, withoutModel);
  assert.deepEqual((await readHardware('darwin', { sysctl: 'Mac15,6\n' })).hardware, { manufacturer: 'Apple', model });
});

test('Windows hardware comes from a hidden, non-interactive CIM query', async () => {
  const product = { Vendor: 'LENOVO', Name: '21CB000000', IdentifyingNumber: 'To be filled by O.E.M.', UUID: null };
  const { hardware, calls } = await readHardware('win32', { 'powershell.exe': `${JSON.stringify(product)}\r\n` });
  assert.deepEqual(hardware, { serial_number: 'To be filled by O.E.M.', manufacturer: 'LENOVO', model: '21CB000000' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].windowsHide, true);
  assert.ok(calls[0].args.includes('-NonInteractive'));
  assert.deepEqual((await readHardware('win32', {})).hardware, {});
});

// A failure names only the field, because the values identify this computer.
test('the real macOS hardware values match ioreg and sysctl', { skip: process.platform !== 'darwin' }, async () => {
  const print = (program, args) => execFileSync(program, args, { encoding: 'utf8' });
  const registry = print('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']).split('\n').map(line => line.trim());
  const hardware = await require(hardwarePath).readHardware('darwin');
  for (const [field, name] of [['serial_number', 'IOPlatformSerialNumber'], ['hardware_uuid', 'IOPlatformUUID']]) {
    assert.ok(hardware[field] && registry.includes(`"${name}" = "${hardware[field]}"`), `${field} differs`);
  }
  assert.ok(hardware.manufacturer === 'Apple', 'manufacturer differs');
  assert.ok(hardware.model === print('sysctl', ['-n', 'hw.model']).trim(), 'model differs');
});

test('desktop engine features follow the native defaults and later changes', async () => {
  const { AudioCapture } = wrapper();
  const features = capture => [...capture.getEngineFeatures()];
  const capture = new AudioCapture();
  assert.deepEqual(features(capture), ['denoise']);
  await capture.setDenoiseEnabled(false);
  capture.setVadEnabled(true);
  assert.deepEqual(features(capture), ['vad']);
  assert.deepEqual(features(new AudioCapture({ micEnabled: false, speakerEnabled: true, denoiseEnabled: false })), []);
});
