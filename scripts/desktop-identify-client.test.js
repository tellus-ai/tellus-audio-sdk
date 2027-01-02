const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const { nativeEngineVersion } = require('../release-assets.json');
const wrapperPath = path.resolve(__dirname, '../platforms/desktop/runtime/platforms/desktop/electron/index.js');
function wrapper(system = { platform: 'darwin', arch: 'arm64' }) {
  const exports = {};
  class NativeAudioCapture {
    constructor(config) { this.denoiseActive = config.denoiseEnabled ?? true; }
    getStatus() { return { denoiseActive: this.denoiseActive }; }
    async setDenoiseEnabled(enabled) { this.denoiseActive = enabled; }
    setVadEnabled() {}
  }
  vm.runInNewContext(fs.readFileSync(wrapperPath, 'utf8'), { exports, require(specifier) {
    if (specifier === './runtime/engine-runtime.js') return { prepareEngineRuntime: () => ({ nativeBinding: { AudioCapture: NativeAudioCapture } }) };
    if (specifier === 'node:os') return { ...require('node:os'), platform: () => system.platform, arch: () => system.arch };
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

test('desktop identifies itself once when the socket opens, without authorization', () => {
  const { AudioCapture, identifyClient } = wrapper();
  const connection = socket(0);
  identifyClient(connection, {
    appName: 'Notes', appVersion: '1.0.0', deviceId: 'device-1',
    endUser: { subject: 'user-1', displayName: 'Kim' },
    capture: new AudioCapture({ speakerEnabled: true, vadEnabled: true }),
  });
  assert.deepEqual(connection.sent, []);
  connection.open();
  connection.open();
  assert.deepEqual(connection.sent, [{
    type: 'client.identify',
    version: 1,
    device: { device_id: 'device-1', os: 'macos', arch: 'aarch64', app_name: 'Notes', app_version: '1.0.0' },
    end_user: { subject: 'user-1', display_name: 'Kim' },
    engine: { version: nativeEngineVersion, features: ['denoise', 'vad', 'aec'] },
  }]);
});

test('a desktop app without the engine sends the OS and the architecture at once', () => {
  for (const [platform, arch, device] of [
    ['win32', 'x64', { os: 'windows', arch: 'x86_64' }],
    ['linux', 'x64', { os: 'linux', arch: 'x86_64' }],
  ]) {
    const connection = socket(1);
    wrapper({ platform, arch }).identifyClient(connection);
    assert.deepEqual(connection.sent, [{ type: 'client.identify', version: 1, device }]);
  }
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
