import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { attachEngineAuthorization, identifyClient } from '../../../platforms/web/runtime/platforms/web/index.js';

const { nativeEngineVersion } = JSON.parse(fs.readFileSync(new URL('../../../release-assets.json', import.meta.url), 'utf8'));

function browser(value) {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { maxTouchPoints: 0, ...value } });
}

function socket(readyState) {
  const target = new EventTarget();
  return {
    readyState, sent: [],
    send(data) { this.sent.push(JSON.parse(data)); },
    close() {},
    addEventListener: (...args) => target.addEventListener(...args),
    removeEventListener: (...args) => target.removeEventListener(...args),
    open() { this.readyState = 1; target.dispatchEvent(new Event('open')); },
  };
}

test('an open socket gets the full message at once, without authorization', () => {
  browser({ userAgentData: { platform: 'macOS' } });
  const connection = socket(1);
  identifyClient(connection, {
    appName: 'Notes', appVersion: '1.0.0', deviceId: 'device-1',
    endUser: { subject: 'user-1', displayName: 'Kim' },
    capture: { getEngineFeatures: () => ['denoise', 'vad'] },
  });
  assert.deepEqual(connection.sent, [{
    type: 'client.identify',
    version: 1,
    device: { device_id: 'device-1', os: 'macos', app_name: 'Notes', app_version: '1.0.0' },
    end_user: { subject: 'user-1', display_name: 'Kim' },
    engine: { version: nativeEngineVersion, features: ['denoise', 'vad'] },
  }]);
});

test('a connecting socket gets the message once when it opens, with the features on at that moment', () => {
  browser({ userAgentData: { platform: 'Windows' } });
  const connection = socket(0);
  let features = ['denoise'];
  identifyClient(connection, { capture: { getEngineFeatures: () => features } });
  assert.deepEqual(connection.sent, []);
  features = [];
  connection.open();
  connection.open();
  assert.deepEqual(connection.sent, [{
    type: 'client.identify', version: 1, device: { os: 'windows' }, engine: { version: nativeEngineVersion, features: [] },
  }]);
});

test('an app that passes nothing sends only what the browser tells', () => {
  for (const [value, device] of [
    [{ userAgentData: { platform: 'Android' } }, { os: 'android' }],
    [{ userAgentData: { platform: 'Chrome OS' } }, {}],
    [{ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }, { os: 'ios' }],
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }, { os: 'macos' }],
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }, { os: 'ios' }],
    [{ userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:140.0)' }, { os: 'android' }],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, { os: 'windows' }],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0)' }, { os: 'linux' }],
  ]) {
    browser(value);
    const connection = socket(1);
    identifyClient(connection);
    assert.deepEqual(connection.sent, [{ type: 'client.identify', version: 1, device }]);
  }
});

test('the authorization request holds no identity', async () => {
  const connection = socket(1);
  const capture = {
    createAuthorizationRequest: async () => ({ nativeInstanceId: 'instance', nonce: 'nonce', sequence: 1 }),
    applyAuthorization: async () => ({ state: 'authorized', remainingMs: 1000 }),
    getAuthorizationStatus: async () => ({ state: 'unapproved', remainingMs: 0 }),
    invalidateAuthorization: async () => {},
  };
  const authorization = attachEngineAuthorization(connection, capture, { conversationId: 'talk', getAccessToken: () => 'access' });
  authorization.ready.catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  authorization.dispose();
  assert.deepEqual(connection.sent, [{
    type: 'audio.authenticate', version: 1, access_token: 'access',
    engine: { native_instance_id: 'instance', nonce: 'nonce', sequence: 1 },
  }]);
});
