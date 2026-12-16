const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const directory = path.resolve(__dirname, '../platforms/desktop/runtime/platforms/desktop/electron');
const wrapper = path.join(directory, 'index.js');
const source = fs.readFileSync(wrapper, 'utf8');

function loadWrapper(nativeBinding) {
  const exports = {};
  vm.runInNewContext(source, {
    exports, Error, Promise, Float32Array,
    require: name => name === './runtime/engine-runtime.js'
      ? { prepareEngineRuntime: () => ({ nativeBinding }) }
      : name.startsWith('.') ? require(path.resolve(directory, name)) : require(name),
  }, { filename: wrapper });
  return exports;
}

function createCapture(config = { enableMicrophoneFallback: true }) {
  let native;
  class NativeCapture {
    state = 'idle';
    generation = 1;
    backend = 'native';
    constructor(config) { this.config = config; native = this; }
    onError(callback) { this.errorCallback = callback; }
    start(callback) { this.chunkCallback = callback; this.state = 'running'; }
    pause() { this.state = 'paused'; this.generation++; }
    resume() { this.state = 'running'; this.generation++; }
    stop() { this.state = 'idle'; this.generation++; }
    getState() { return this.state; }
    getStatus() { return { microphoneBackend: this.backend, microphoneInputGeneration: this.generation,
      microphoneFallbackReason: 'device_unavailable' }; }
    prepareBrowserMicrophone() { return { generation: this.generation }; }
    pushBrowserMicrophonePcm(samples, rate, timestamp, generation) {
      if (this.state !== 'running' || generation !== this.generation) return false;
      this.backend = 'browser'; this.lastPcm = { samples, rate, timestamp, generation }; return true;
    }
    createAuthorizationRequest() { return {}; }
    applyAuthorization() { return { state: 'authorized' }; }
    getAuthorizationStatus() { return { state: 'authorized' }; }
    invalidateAuthorization() { this.state = 'idle'; this.generation++; }
    setMicMuted(muted) { this.micMuted = muted; }
    setSpeakerMuted(muted) { this.speakerMuted = muted; }
    emit(error) { this.errorCallback(null, error); }
    fallback() {
      this.backend = 'browser_pending'; this.generation++;
      this.emit({ source: 'mic', code: 'microphone_fallback_required', stage: 'capture',
        inputGeneration: this.generation, recoverable: true, message: 'device unavailable' });
    }
  }
  const { AudioCapture } = loadWrapper({ AudioCapture: NativeCapture });
  return { capture: new AudioCapture(config), get native() { return native; } };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('raw speaker callbacks preserve unavailable frames, silent PCM and the device sample rate', () => {
  const fixture = createCapture({ enableRawAudio: true });
  const received = [];
  fixture.capture.start((error, chunk) => {
    assert.ifError(error);
    received.push(chunk.rawAudio.speaker);
  });
  const silence = { data: Buffer.alloc(882), sampleRate: 44100, sample: 0, timestamp: 0, rms: 0 };
  for (const rawAudio of [{ speaker: null }, { speaker: silence }, {}]) {
    fixture.native.chunkCallback(null, { sampleRate: 48000, rawAudio });
  }
  assert.deepEqual(received, [null, { ...silence, data: Buffer.alloc(882), sampleRate: 44100 }, undefined]);
});

test('fallback eligibility follows generated microphone-only Opus configurations', () => {
  let seed = 12345;
  for (let i = 0; i < 300; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const choose = values => values[(seed >>> (values.length + i % 8)) % values.length];
    const config = { enableMicrophoneFallback: choose([undefined, false, true]),
      micEnabled: choose([undefined, false, true]), speakerEnabled: choose([undefined, false, true]),
      transport: { codec: choose([undefined, 'opus', 'pcm_f32le', 'pcm_s16le']) } };
    const allowed = config.enableMicrophoneFallback !== true ||
      ((config.micEnabled ?? true) && !(config.speakerEnabled ?? false) && (config.transport.codec ?? 'opus') === 'opus');
    if (allowed) assert.doesNotThrow(() => createCapture(config));
    else assert.throws(() => createCapture(config), /microphone_fallback_config_invalid/);
  }
});

test('native input failure starts browser input on the same capture and preserves PCM metadata', async () => {
  const fixture = createCapture();
  const requests = [];
  fixture.capture.setMicrophoneFallbackDriver({ start: async request => requests.push(request), stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.native.fallback();
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ inputGeneration: 2, reason: 'device_unavailable' }]);
  const samples = new Float32Array([0, 0.5, -0.5]);
  assert.equal(fixture.capture.pushBrowserMicrophonePcm(samples, 44100, 1000, 2), true);
  assert.equal(fixture.native.lastPcm.samples, samples);
  assert.equal(fixture.native.lastPcm.rate, 44100);
  assert.equal(fixture.native.lastPcm.timestamp, 1000);
  assert.equal(fixture.capture.getStatus().microphoneBackend, 'browser');
  fixture.capture.stop();
});

test('permission, model, processing and authorization failures never start browser capture', async () => {
  for (const [code, stage] of [['microphone_permission_denied', 'capture'], ['model_initialization_failed', 'model'],
    ['processing_failed', 'processing'], ['engine_authorization_expired', 'authorization']]) {
    const fixture = createCapture();
    let starts = 0;
    fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
    fixture.capture.start(() => {});
    fixture.native.emit({ code, stage, source: 'mic', message: code, recoverable: false });
    await settle();
    assert.equal(starts, 0, code);
    assert.equal(fixture.capture.getState(), 'idle', code);
  }
});

test('pause releases browser input and resume keeps browser backend with a fresh generation', async () => {
  const fixture = createCapture();
  const requests = [];
  let stopped = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async request => requests.push(request), stop: async () => { stopped++; } });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.pause(); await settle();
  assert.equal(stopped, 1);
  assert.equal(fixture.capture.pushBrowserMicrophonePcm(new Float32Array(128), 48000, 1000, 2), false);
  fixture.capture.resume(); await settle();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].inputGeneration, 4);
  assert.notEqual(fixture.capture.getStatus().microphoneBackend, 'native');
  fixture.capture.stop();
});

test('stop cancels pending browser setup and ignores a late rejection', async () => {
  const fixture = createCapture();
  let rejectStart;
  let stopped = 0;
  const errors = [];
  fixture.capture.onError((_err, error) => errors.push(error));
  fixture.capture.setMicrophoneFallbackDriver({ start: () => new Promise((_resolve, reject) => { rejectStart = reject; }),
    stop: async () => { stopped++; } });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.stop();
  rejectStart(new Error('late permission rejection')); await settle();
  assert.equal(stopped, 1);
  assert.equal(fixture.capture.getState(), 'idle');
  assert.equal(errors.filter(error => !error.recoverable).length, 0);
});

test('authorization invalidation releases browser input and rejects late PCM', async () => {
  const fixture = createCapture();
  let stopped = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: async () => { stopped++; } });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.invalidateAuthorization(); await settle();
  assert.equal(stopped, 1);
  assert.equal(fixture.capture.pushBrowserMicrophonePcm(new Float32Array(128), 48000, 1000, 2), false);
});

test('browser failure stops the session without attempting a second input transition', async () => {
  const fixture = createCapture();
  let starts = 0;
  const errors = [];
  fixture.capture.onError((_err, error) => errors.push(error));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.reportBrowserMicrophoneError({ code: 'browser_microphone_ended', message: 'device disconnected', inputGeneration: 2 });
  await settle();
  assert.equal(starts, 1);
  assert.equal(fixture.capture.getState(), 'idle');
  assert.equal(errors.at(-1).code, 'browser_microphone_ended');
  fixture.native.fallback(); await settle();
  assert.equal(starts, 1);
});

test('a delayed fallback event from a stopped native session cannot switch a newly started session', async () => {
  const fixture = createCapture();
  let starts = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.capture.stop();
  fixture.native.backend = 'native';
  fixture.capture.start(() => {});
  fixture.native.emit({ source: 'mic', code: 'microphone_fallback_required', stage: 'capture',
    inputGeneration: 1, recoverable: true, message: 'old session failed' });
  await settle();
  assert.equal(starts, 0);
  assert.equal(fixture.capture.getStatus().microphoneBackend, 'native');
  fixture.capture.stop();
});

test('browser errors from an older input generation cannot terminate resumed input', async () => {
  const fixture = createCapture();
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.pause(); fixture.capture.resume(); await settle();
  fixture.capture.reportBrowserMicrophoneError({ code: 'browser_microphone_track_ended', message: 'old track ended', inputGeneration: 2 });
  assert.equal(fixture.capture.getState(), 'running');
  assert.equal(fixture.capture.pushBrowserMicrophonePcm(new Float32Array(128), 48000, 1000, 4), true);
  fixture.capture.stop();
});

test('failed browser cleanup terminates capture and prevents reopening uncertain resources', async () => {
  const fixture = createCapture();
  let starts = 0;
  const errors = [];
  fixture.capture.onError((_error, failure) => errors.push(failure));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; },
    stop: async () => { throw new Error('Renderer cleanup failed'); } });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  fixture.capture.pause();
  fixture.capture.resume(); await settle();
  assert.equal(starts, 1);
  assert.equal(fixture.capture.getState(), 'idle');
  assert.equal(errors.at(-1).code, 'browser_microphone_cleanup_failed');
  assert.throws(() => fixture.capture.start(() => {}), /browser_microphone_cleanup_failed/);
});

test('a delayed fatal native error cannot stop a newly started capture generation', async () => {
  const fixture = createCapture();
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.capture.stop();
  fixture.capture.start(() => {});
  fixture.native.emit({ source: 'mic', code: 'processing_failed', stage: 'processing',
    inputGeneration: 1, recoverable: false, message: 'late processing failure' });
  await settle();
  assert.equal(fixture.capture.getState(), 'running');
  fixture.capture.stop();
});

test('structured synchronous native input failure switches the prepared native session', async () => {
  const fixture = createCapture();
  let starts = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
  fixture.native.start = () => {
    fixture.native.state = 'running'; fixture.native.backend = 'browser_pending'; fixture.native.generation++;
    throw Object.assign(new Error('device unavailable'), { code: 'microphone_fallback_required', stage: 'capture',
      source: 'mic', recoverable: true, inputGeneration: fixture.native.generation });
  };
  fixture.capture.start(() => {}); await settle();
  assert.equal(starts, 1);
  assert.equal(fixture.capture.getState(), 'running');
  fixture.capture.stop();
});

test('a synchronous error cannot claim fallback without a matching native transition generation', async () => {
  const fixture = createCapture();
  let starts = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
  fixture.native.start = () => {
    throw Object.assign(new Error('invalid native fallback event'), { code: 'microphone_fallback_required',
      stage: 'capture', inputGeneration: 1 });
  };
  assert.throws(() => fixture.capture.start(() => {}), /invalid native fallback event/);
  await settle(); assert.equal(starts, 0);
});

for (const pending of [false, true]) {
  test(`duplicate start preserves ${pending ? 'pending permission' : 'active browser'} input until explicit stop`, async () => {
    const fixture = createCapture();
    let starts = 0;
    let stopped = 0;
    fixture.capture.setMicrophoneFallbackDriver({ start: () => {
      starts++; return pending ? new Promise(() => {}) : Promise.resolve();
    }, stop: async () => { stopped++; } });
    fixture.capture.start(() => {});
    fixture.native.fallback(); await settle();
    assert.throws(() => fixture.capture.start(() => {}), /microphone_fallback_capture_busy/);
    assert.equal(starts, 1);
    assert.equal(stopped, 0);
    assert.equal(fixture.capture.pushBrowserMicrophonePcm(new Float32Array(128), 48000, 1000, 2), true);
    fixture.capture.stop(); await settle();
    assert.equal(stopped, 1);
  });
}

test('resume starts pending browser input when pause raced a queued native fallback event', async () => {
  const fixture = createCapture();
  const requests = [];
  fixture.capture.setMicrophoneFallbackDriver({ start: async request => requests.push(request), stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.native.backend = 'browser_pending'; fixture.native.generation++;
  const queuedError = { source: 'mic', code: 'microphone_fallback_required', stage: 'capture',
    inputGeneration: 2, recoverable: true, message: 'device unavailable' };
  fixture.capture.pause();
  fixture.native.emit(queuedError);
  fixture.capture.resume(); await settle();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].inputGeneration, 4);
  assert.equal(fixture.capture.pushBrowserMicrophonePcm(new Float32Array(128), 48000, 1000, 4), true);
  fixture.capture.stop();
});

test('restarting a stopped capture registers the native error callback again', async () => {
  const fixture = createCapture();
  const stop = fixture.native.stop.bind(fixture.native);
  fixture.native.stop = () => { stop(); fixture.native.errorCallback = undefined; };
  let starts = 0;
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => { starts++; }, stop: async () => {} });
  fixture.capture.start(() => {});
  fixture.capture.stop();
  fixture.native.backend = 'native';
  fixture.capture.start(() => {});
  assert.equal(typeof fixture.native.errorCallback, 'function');
  fixture.native.fallback(); await settle();
  assert.equal(starts, 1);
  fixture.capture.stop();
});

test('a fatal native error and shutdown timeout are both reported without throwing from the error callback', () => {
  const fixture = createCapture();
  const errors = [];
  const timeout = Object.assign(new Error('capture_shutdown_timeout'), { code: 'GenericFailure' });
  fixture.capture.onError((error, failure) => errors.push({ error, failure }));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: async () => {} });
  fixture.capture.start(() => {});
  const stop = fixture.native.stop.bind(fixture.native);
  fixture.native.stop = () => { stop(); throw timeout; };
  const original = { source: 'mic', code: 'processing_failed', stage: 'processing',
    message: 'processing failed', recoverable: false };

  assert.doesNotThrow(() => fixture.native.emit(original));

  assert.deepEqual(errors.map(({ failure }) => failure.code), ['capture_shutdown_timeout', 'processing_failed']);
  assert.equal(errors[0].error, timeout);
  assert.equal(errors[0].failure.recoverable, false);
  assert.equal(errors[1].failure, original);
  assert.equal(fixture.capture.getState(), 'idle');
});

test('a rejected browser start and shutdown timeout are both reported without an unhandled rejection', async () => {
  const fixture = createCapture();
  const errors = [];
  const timeout = Object.assign(new Error('capture_shutdown_timeout'), { code: 'GenericFailure' });
  fixture.capture.onError((error, failure) => errors.push({ error, failure }));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {
    throw { code: 'browser_microphone_permission_denied', message: 'Renderer permission denied' };
  }, stop: async () => {} });
  fixture.capture.start(() => {});
  const stop = fixture.native.stop.bind(fixture.native);
  fixture.native.stop = () => { stop(); throw timeout; };

  fixture.native.fallback();
  await settle();

  assert.deepEqual(errors.filter(({ failure }) => !failure.recoverable).map(({ failure }) => failure.code),
    ['capture_shutdown_timeout', 'browser_microphone_permission_denied']);
  assert.equal(errors[1].error, timeout);
  assert.equal(errors[2].failure.message, 'Renderer permission denied');
  assert.equal(fixture.capture.getState(), 'idle');
});

test('a rejected Renderer cleanup and shutdown timeout are both reported while blocking another capture', async () => {
  const fixture = createCapture();
  const errors = [];
  const timeout = Object.assign(new Error('capture_shutdown_timeout'), { code: 'GenericFailure' });
  fixture.capture.onError((error, failure) => errors.push({ error, failure }));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {},
    stop: async () => { throw new Error('Renderer cleanup failed'); } });
  fixture.capture.start(() => {});
  fixture.native.fallback(); await settle();
  const stop = fixture.native.stop.bind(fixture.native);
  fixture.native.stop = () => { stop(); throw timeout; };

  fixture.capture.pause();
  await settle();

  assert.deepEqual(errors.filter(({ failure }) => !failure.recoverable).map(({ failure }) => failure.code),
    ['capture_shutdown_timeout', 'browser_microphone_cleanup_failed']);
  assert.equal(errors[1].error, timeout);
  assert.match(errors[2].failure.message, /Renderer cleanup failed/);
  assert.equal(fixture.capture.getState(), 'idle');
  assert.throws(() => fixture.capture.start(() => {}), /browser_microphone_cleanup_failed/);
});

test('an explicit stop still throws the native shutdown timeout to its caller', () => {
  const fixture = createCapture();
  const errors = [];
  const timeout = Object.assign(new Error('capture_shutdown_timeout'), { code: 'GenericFailure' });
  fixture.capture.onError((_error, failure) => errors.push(failure));
  fixture.capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: async () => {} });
  fixture.capture.start(() => {});
  const stop = fixture.native.stop.bind(fixture.native);
  fixture.native.stop = () => { stop(); throw timeout; };

  assert.throws(() => fixture.capture.stop(), error => error === timeout);

  assert.equal(errors.length, 0);
  assert.equal(fixture.capture.getState(), 'idle');
});

test('fallback is opt-in and unavailable on addons without browser input', () => {
  const { capture } = createCapture({});
  assert.throws(() => capture.setMicrophoneFallbackDriver({}), /microphone_fallback_disabled/);
  assert.equal(capture.pushBrowserMicrophonePcm(new Float32Array(1), 48000, 0, 0), false);
  const { AudioCapture } = loadWrapper({ AudioCapture: class {} });
  assert.throws(() => new AudioCapture({ enableMicrophoneFallback: true }), /microphone_fallback_unsupported/);
});

test('explicit native microphone selection cannot be silently replaced by browser input', async () => {
  const { AudioCapture, AudioEngine } = loadWrapper({ AudioCapture: class {}, listAudioDevices() {} });
  const config = { enableMicrophoneFallback: true, micDeviceId: 'selected-input' };
  assert.throws(() => new AudioCapture(config), /microphone_fallback_config_invalid/);
  await assert.rejects(AudioEngine.init(config), /microphone_fallback_config_invalid/);
});

test('fallback requires an application driver and rejects native-only drain transitions', async () => {
  const { capture } = createCapture();
  assert.throws(() => capture.start(() => {}), /microphone_fallback_driver_missing/);
  await assert.rejects(capture.pauseAndDrain(), /capture_drain_requires_native_input/);
  await assert.rejects(capture.resumeWhenReady(), /capture_drain_requires_native_input/);
});

test('pause followed by stop releases a pending driver only once and rejects untagged PCM', async () => {
  const { capture, native } = createCapture();
  let stops = 0;
  capture.setMicrophoneFallbackDriver({ start: async () => {}, stop: () => { stops++; } });
  capture.start(() => {});
  native.fallback();
  await settle();
  capture.pause();
  native.pushBrowserMicrophonePcm = () => assert.fail('paused input reached native capture');
  assert.equal(capture.pushBrowserMicrophonePcm(new Float32Array(2), 48000, 0, undefined), false);
  capture.stop();
  assert.equal(stops, 1);
});

test('missing driver methods fail before the microphone opens', () => {
  const { capture, native } = createCapture();
  assert.throws(() => capture.setMicrophoneFallbackDriver({ start: async () => {} }), /driver_invalid/);
  assert.equal(native.state, 'idle');
});
