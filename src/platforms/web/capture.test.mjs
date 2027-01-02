import assert from 'node:assert/strict';
import test from 'node:test';

test('microphone runtime gain validates and forwards through the capture owner while system gain is unsupported', async () => {
  const applied = [];
  const { capture } = environment({ micGainDb: command => { applied.push(command.db); } });
  await capture.setMicGainDb(-4);
  await capture.setMicGainDb(12);
  for (const db of [NaN, Infinity, -61, 13, null, '3']) await assert.rejects(capture.setMicGainDb(db), /gain.*invalid|invalid.*gain/);
  await assert.rejects(capture.setSpeakerGainDb(0), /speaker_gain_unsupported/);
  assert.deepEqual(applied, [-4, 12]);
  await capture.dispose();
  await assert.rejects(capture.setMicGainDb(0), /capture_disposed/);
  assert.deepEqual(applied, [-4, 12]);
});
import { BrowserCapture } from '../../../platforms/web/runtime/platforms/web/capture.js';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
const stream = (deviceId, settings = {}) => {
  const track = { readyState: 'live', stopped: false, getSettings: () => ({ deviceId, ...settings }),
    stop() { this.stopped = true; }, addEventListener(_type, listener) { this.onended = listener; }, removeEventListener() { this.onended = undefined; } };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
};

function environment(responses = {}, config = {}, worker) {
  const nodes = [];
  const sources = [];
  const requests = [];
  const permissions = [];
  const rejections = [];
  globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getUserMedia: (constraints) => {
      requests.push(constraints);
      return new Promise((resolve, reject) => { permissions.push(resolve); rejections.push(reject); });
    } },
  } });
  globalThis.AudioWorkletNode = class {
    constructor() { nodes.push(this); }
    controls = [];
    port = { postMessage: (message) => this.controls.push(message), close() {}, onmessage: null };
    connect() {} disconnect() {}
  };
  const context = { resume: responses.contextResume ?? (async () => {}), currentTime: 0, destination: {}, sampleRate: 48000,
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createBuffer: () => ({ copyToChannel() {} }),
    createBufferSource: () => {
      const source = { stopped: false, connect() {}, disconnect() {}, start() {}, stop() { this.stopped = true; } };
      sources.push(source);
      return source;
    },
    decodeAudioData: (bytes) => responses.decodeAudioData(bytes) };
  let lifecycle = 'stopped';
  const commands = [];
  const cancels = [];
  const epochs = [];
  const respond = (command) => {
    if (responses[command.operation]) return responses[command.operation](command);
    if (command.operation === 'create') return 1;
    if (command.operation === 'start' || command.operation === 'resume') lifecycle = 'running';
    if (command.operation === 'pause') lifecycle = 'paused';
    if (command.operation === 'stop') { lifecycle = 'stopped'; return []; }
    if (command.operation === 'denoise') return command.enabled;
    if (command.operation === 'applyAuthorization') return { state: 'authorized', remaining_ms: 100000 };
    if (command.operation === 'status') return { lifecycle, denoise_enabled: false, denoise_loaded: false, vad_loaded: false, loadedModels: [] };
  };
  // With a worker, requests go to the Worker model, which keeps using the default responses above (respond).
  const client = {
    onFailure: () => () => {},
    cancel(_id, epoch) { cancels.push(epoch); worker?.cancel(epoch); },
    request: async (_id, epoch, command) => {
      commands.push(command.operation);
      epochs.push([command.operation, epoch]);
      return worker ? worker.request(command, epoch, respond) : respond(command);
    },
  };
  return { capture: new BrowserCapture(client, context, config), permissions, rejections, requests, commands, nodes, cancels, epochs, sources };
}

test('an exact microphone selection is pending until the actual input is acquired', async () => {
  const { capture, permissions, requests } = environment({}, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  await flush();
  assert.deepEqual(requests[0].audio.deviceId, { exact: 'mic-b' });
  assert.deepEqual((await capture.getStatus()).deviceStatus, [{ source: 'microphone', code: 'pending', requestedDeviceId: 'mic-b' }]);
  permissions[0](stream('mic-b'));
  await starting;
  assert.deepEqual((await capture.getStatus()).deviceStatus, [{ source: 'microphone', code: 'ready', requestedDeviceId: 'mic-b', actualDeviceId: 'mic-b', nativeSampleRateHz: 48000 }]);
  await capture.dispose();
});

test('a ready microphone reports the track rate and the context rate when the track has none', async () => {
  for (const [settings, nativeSampleRateHz] of [[{ sampleRate: 44100 }, 44100], [{}, 48000]]) {
    const { capture, permissions } = environment();
    const starting = capture.start(() => {});
    await flush();
    assert.equal((await capture.getStatus()).deviceStatus[0].nativeSampleRateHz, undefined);
    permissions[0](stream('mic-a', settings));
    await starting;
    assert.deepEqual((await capture.getStatus()).deviceStatus, [{ source: 'microphone', code: 'ready', actualDeviceId: 'mic-a', nativeSampleRateHz }]);
    await capture.dispose();
  }
});

test('reopening the microphone replaces the reported rate', async () => {
  const { capture, permissions } = environment();
  const first = capture.start(() => {});
  await flush();
  permissions[0](stream('mic-a', { sampleRate: 48000 }));
  await first;
  await capture.stop();
  const second = capture.start(() => {});
  await flush();
  assert.equal((await capture.getStatus()).deviceStatus[0].nativeSampleRateHz, undefined);
  permissions[1](stream('mic-b', { sampleRate: 16000 }));
  await second;
  assert.equal((await capture.getStatus()).deviceStatus[0].nativeSampleRateHz, 16000);
  await capture.dispose();
});

test('an ended microphone no longer reports a rate', async () => {
  const { capture, permissions } = environment();
  const microphone = stream('mic-a', { sampleRate: 48000 });
  const starting = capture.start(() => {});
  await flush();
  permissions[0](microphone);
  await starting;
  microphone.track.onended();
  assert.equal((await capture.getStatus()).deviceStatus[0].code, 'unavailable');
  assert.equal((await capture.getStatus()).deviceStatus[0].nativeSampleRateHz, undefined);
  await capture.dispose();
});

test('an actual microphone mismatch closes the input and leaves a readable failure status', async () => {
  const { capture, permissions } = environment({}, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  const rejection = assert.rejects(starting, (error) => {
    assert.deepEqual(error.deviceStatus, { source: 'microphone', code: 'route_mismatch', requestedDeviceId: 'mic-b', actualDeviceId: 'mic-a' });
    return true;
  });
  await flush();
  const input = stream('mic-a');
  permissions[0](input);
  await rejection;
  assert.equal(input.track.stopped, true);
  assert.equal((await capture.getStatus()).state, 'stopped');
  assert.equal((await capture.getStatus()).deviceStatus[0].code, 'route_mismatch');
  await capture.dispose();
});

test('a denied microphone request reports permission state without poisoning core status', async () => {
  const { capture, rejections } = environment({}, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  const rejection = assert.rejects(starting, (error) => error.deviceStatus?.code === 'permission_denied');
  await flush();
  rejections[0](new DOMException('denied', 'NotAllowedError'));
  await rejection;
  assert.equal((await capture.getStatus()).deviceStatus[0].code, 'permission_denied');
  await capture.dispose();
});

test('an empty microphone ID never opens the default device', async () => {
  const { capture, requests } = environment({}, { micDeviceId: '' });
  await assert.rejects(capture.start(() => {}), (error) => error.deviceStatus?.code === 'unavailable');
  assert.deepEqual(requests, []);
  await capture.dispose();
});

test('a selected microphone ending reports unavailable through callback and status', async () => {
  const { capture, permissions } = environment({}, { micDeviceId: 'mic-b' });
  let failure;
  const starting = capture.start((error) => { failure = error; });
  await flush();
  const input = stream('mic-b');
  permissions[0](input);
  await starting;
  input.track.onended();
  await flush();
  assert.equal(failure.deviceStatus.code, 'unavailable');
  assert.equal((await capture.getStatus()).deviceStatus[0].code, 'unavailable');
  assert.equal(input.track.stopped, true);
  await capture.dispose();
});

test('stop while exact input permission is pending closes the late stream without marking it ready', async () => {
  const { capture, permissions } = environment({}, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  await flush();
  await capture.stop();
  const input = stream('mic-b');
  permissions[0](input);
  await starting;
  assert.equal(input.track.stopped, true);
  assert.notEqual((await capture.getStatus()).deviceStatus[0].code, 'ready');
  await capture.dispose();
});

test('a missing exact microphone reports unavailable without opening another input', async () => {
  const { capture, requests, rejections } = environment({}, { micDeviceId: 'missing-mic' });
  const starting = capture.start(() => {});
  const rejection = assert.rejects(starting, (error) => error.deviceStatus?.code === 'unavailable');
  await flush();
  rejections[0](new DOMException('missing device', 'NotFoundError'));
  await rejection;
  assert.equal(requests.length, 1);
  assert.equal((await capture.getStatus()).deviceStatus[0].requestedDeviceId, 'missing-mic');
  await capture.dispose();
});

test('a late rejected exact input cannot stop the replacement input after pause and resume', async () => {
  const { capture, permissions, rejections } = environment({}, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  await flush();
  await capture.pause();
  const resuming = capture.resume();
  await flush();
  permissions[1](stream('mic-b'));
  await resuming;
  rejections[0](new DOMException('stale permission denial', 'NotAllowedError'));
  await starting;
  assert.equal((await capture.getStatus()).state, 'running');
  assert.equal((await capture.getStatus()).deviceStatus[0].code, 'ready');
  await capture.dispose();
});

test('a failed context resume closes the acquired exact microphone', async () => {
  const { capture, permissions } = environment({ contextResume: async () => { throw new Error('context_resume_failed'); } }, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  const rejection = assert.rejects(starting, /context_resume_failed/);
  await new Promise(setImmediate);
  const input = stream('mic-b');
  permissions[0](input);
  await rejection;
  assert.equal(input.track.stopped, true);
  await capture.dispose();
});

test('pause while the context is resuming closes the acquired input and reacquires on resume', async () => {
  const resumes = [];
  const { capture, permissions, requests } = environment({ contextResume: () => new Promise((resolve) => resumes.push(resolve)) }, { micDeviceId: 'mic-b' });
  const starting = capture.start(() => {});
  await flush();
  const firstInput = stream('mic-b');
  permissions[0](firstInput);
  await flush();
  await capture.pause();
  const resuming = capture.resume();
  await flush();
  assert.equal(requests.length, 2);
  assert.equal(firstInput.track.stopped, true);
  resumes.forEach((resolve) => resolve());
  permissions[1](stream('mic-b'));
  await Promise.all([starting, resuming]);
  assert.equal((await capture.getStatus()).state, 'running');
  await capture.dispose();
});

test('pause while microphone permission is pending reacquires real input on resume', async () => {
  const { capture, permissions, requests, commands } = environment();
  await capture.applyAuthorization('permit');
  const starting = capture.start(() => {});
  await flush();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].audio, { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  await capture.pause();
  const resuming = capture.resume();
  await flush();
  assert.equal(requests.length, 2);
  permissions[0](stream());
  permissions[1](stream());
  await Promise.all([starting, resuming]);
  assert.equal((await capture.getStatus()).state, 'running');
  assert.equal(commands.filter((command) => command === 'start').length, 2);
  await capture.dispose();
});


test('a rejected denoise enable keeps the running OS input tap', async () => {
  const { capture, permissions, nodes, commands, cancels } = environment({ denoise: () => { throw new Error('model_required'); } });
  await capture.applyAuthorization('permit');
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream());
  await starting;
  const controls = nodes[0].controls.length;
  await assert.rejects(capture.setDenoiseEnabled(true), /model_required/);
  assert.equal(nodes[0].controls.length, controls, 'no control message after the rejection');
  assert.deepEqual(cancels, []);
  assert.equal((await capture.getStatus()).state, 'running');
  await capture.setDenoiseEnabled(false);
  assert.equal(commands.filter((command) => command === 'denoise').length, 1);
  await capture.dispose();
});

test('a denoise toggle keeps the capture epoch and in-flight captures', async () => {
  let allow;
  const validation = new Promise((resolve) => { allow = resolve; });
  const output = { epoch: '1', authorizationGeneration: '1', chunk: {
    data: { microphone: new Uint8Array([1]) }, sampleCount: 320, validSampleCount: 320,
  } };
  const { capture, permissions, nodes, cancels, epochs } = environment({ capture: () => [output], canDeliver: () => validation });
  await capture.applyAuthorization('permit');
  const received = [];
  const starting = capture.start((error, chunk) => received.push({ error, chunk }));
  await flush();
  permissions[0](stream());
  await starting;
  nodes[0].port.onmessage({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp: 1, epoch: 0, generation: 0 } });
  await flush();
  const controls = nodes[0].controls.length;
  await capture.setDenoiseEnabled(true);
  allow(true);
  await flush();
  assert.equal(received.length, 1, 'the capture sent before the toggle is still delivered');
  assert.equal(nodes[0].controls.length, controls, 'the toggle sends no tap control message');
  assert.deepEqual(cancels, []);
  assert.deepEqual(epochs.find(([operation]) => operation === 'denoise'), ['denoise', 0]);
  await capture.dispose();
});

test('capture delivers chunks without a server permit (authorization is optional)', async () => {
  const output = { epoch: '1', authorizationGeneration: '1', chunk: {
    data: { microphone: new Uint8Array([1]) }, sampleCount: 320, validSampleCount: 320,
  } };
  const { capture, permissions, nodes } = environment({ capture: () => [output], canDeliver: () => true });
  const received = [];
  const starting = capture.start((error, chunk) => received.push({ error, chunk }));
  await flush();
  permissions[0](stream());
  await starting;
  nodes[0].port.onmessage({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp: 1, epoch: 0, generation: 0 } });
  await flush();
  assert.equal(received.length, 1, 'a chunk is delivered even though applyAuthorization was never called');
  assert.equal(received[0].error, null);
  await capture.dispose();
});

test('the engine features follow the configuration, the denoise toggle and a failed denoise model', async () => {
  const defaults = environment().capture;
  assert.deepEqual(defaults.getEngineFeatures(), ['aec']);
  await defaults.dispose();
  const { capture } = environment({ modelKeys: () => true }, { denoiseEnabled: true, vadEnabled: true, echoCancellationEnabled: false });
  assert.deepEqual(capture.getEngineFeatures(), ['denoise', 'vad']);
  await capture.setDenoiseEnabled(false);
  assert.deepEqual(capture.getEngineFeatures(), ['vad']);
  await capture.setDenoiseEnabled(true);
  assert.deepEqual(capture.getEngineFeatures(), ['denoise', 'vad']);
  await capture.applyModelKeys([]);
  assert.deepEqual(capture.getEngineFeatures(), ['vad'], 'capture runs without a denoise model that failed to load');
  await capture.dispose();
});

// Mutation to catch: if the worker drops denoise from its stale-epoch exemption (worker.ts, mirrored by the Worker model below), the epoch the
// same-tick pause cut makes the worker drop the toggle and the requested state stays as it was, so this goes RED.
test('an unawaited denoise toggle followed by pause in the same tick is still applied in call order', async () => {
  let nativeDenoise = true;
  const responses = {
    denoise: (command) => { nativeDenoise = command.enabled; return command.enabled; },
    status: () => ({ lifecycle: 'paused', denoise_enabled: nativeDenoise, denoise_loaded: true, vad_loaded: false }),
  };
  const { capture, permissions, cancels, epochs } = environment(responses, { denoiseEnabled: true }, heldCoreWorker());
  await capture.applyAuthorization('permit');
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream());
  await starting;

  const toggling = capture.setDenoiseEnabled(false);
  const pausing = capture.pause();
  await Promise.all([toggling, pausing]);

  assert.deepEqual(cancels, [1], 'pause cut the epoch before the toggle reached the worker');
  assert.deepEqual(epochs.find(([operation]) => operation === 'denoise'), ['denoise', 0]);
  assert.equal(nativeDenoise, false, 'the worker applied the toggle');
  assert.equal((await capture.getStatus()).denoiseEnabled, false);
  await capture.dispose();
});

test('pause invalidates an output whose final native delivery check is still pending', async () => {
  let allow;
  const validation = new Promise((resolve) => { allow = resolve; });
  const output = { epoch: '1', authorizationGeneration: '1', chunk: {
    data: { microphone: new Uint8Array([1]) }, sampleCount: 320, validSampleCount: 320,
  } };
  const { capture, permissions, nodes, commands } = environment({
    capture: () => [output], canDeliver: () => validation,
  });
  await capture.applyAuthorization('permit');
  const received = [];
  const starting = capture.start((error, chunk) => received.push({ error, chunk }));
  await flush();
  permissions[0](stream());
  await starting;
  nodes[0].port.onmessage({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp: 1, epoch: 0, generation: 0 } });
  await flush();
  assert.ok(commands.includes('canDeliver'));
  await capture.pause();
  allow(true);
  await flush();
  assert.deepEqual(received, []);
  await capture.dispose();
});


test('cancel during OS decode never starts playback and keeps caller bytes intact', async () => {
  let decoded;
  let decoding;
  const completion = new Promise((resolve) => { decoded = resolve; });
  const { capture, permissions, nodes } = environment({ decodeAudioData: (bytes) => { decoding = bytes; return completion; } });
  await capture.applyAuthorization('permit');
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream());
  await starting;
  const data = new ArrayBuffer(44);
  const playback = capture.playbackEncoded(data);
  await flush();
  assert.notEqual(decoding, data);
  await capture.cancelPlayback();
  decoded({ numberOfChannels: 1, sampleRate: 48000, getChannelData: () => new Float32Array(480) });
  await playback;
  assert.equal(data.byteLength, 44);
  assert.equal(nodes.length, 1);
  await capture.dispose();
});

test('reset drops a pending delivery and reactivates the same microphone with a new epoch', async () => {
  let allow;
  let checks = 0;
  const validation = new Promise((resolve) => { allow = resolve; });
  const output = { epoch: '1', authorizationGeneration: '1', chunk: {
    data: { microphone: new Uint8Array([1]) }, sampleCount: 320, validSampleCount: 320,
  } };
  const { capture, permissions, nodes } = environment({
    capture: () => [output], canDeliver: () => ++checks === 1 ? validation : true,
  });
  await capture.applyAuthorization('permit');
  const received = [];
  const starting = capture.start((error, chunk) => received.push({ error, chunk }));
  await flush();
  permissions[0](stream());
  await starting;
  const frame = (epoch) => ({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp: 1, epoch, generation: 0 } });
  nodes[0].port.onmessage(frame(0));
  await flush();
  await capture.reset();
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 1 });
  allow(true);
  await flush();
  assert.deepEqual(received, []);
  nodes[0].port.onmessage(frame(1));
  await flush();
  assert.equal(received.length, 1);
  await capture.dispose();
});

test('encoded playback rejects byte and decoded sample limits before copying or mono allocation', async () => {
  let decodes = 0;
  let remixes = 0;
  globalThis.OfflineAudioContext = class { constructor() { remixes++; } };
  const { capture, permissions } = environment({ decodeAudioData: async () => {
    decodes++;
    return { numberOfChannels: 2, length: 4 * 1024 * 1024, sampleRate: 16000 };
  } });
  await capture.applyAuthorization('permit');
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream());
  await starting;
  await assert.rejects(capture.playbackEncoded(new ArrayBuffer(16 * 1024 * 1024 + 1)), /tellus_playback_encoded_too_large/);
  assert.equal(decodes, 0);
  await assert.rejects(capture.playbackEncoded(new ArrayBuffer(44)), /tellus_playback_decoded_too_large/);
  assert.equal(decodes, 1);
  assert.equal(remixes, 0);
  await capture.dispose();
});

test('setting the current denoise value preserves an output awaiting its final delivery check', async () => {
  let allow;
  const validation = new Promise((resolve) => { allow = resolve; });
  const output = { epoch: '1', authorizationGeneration: '1', chunk: {
    data: { microphone: new Uint8Array([1]) }, sampleCount: 320, validSampleCount: 320,
  } };
  const { capture, permissions, nodes, commands } = environment({ capture: () => [output], canDeliver: () => validation });
  await capture.applyAuthorization('permit');
  const received = [];
  const starting = capture.start((error, chunk) => received.push({ error, chunk }));
  await flush();
  permissions[0](stream());
  await starting;
  nodes[0].port.onmessage({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp: 1, epoch: 0, generation: 0 } });
  await flush();
  await capture.setDenoiseEnabled(false);
  allow(true);
  await flush();
  assert.equal(received.length, 1);
  assert.equal(commands.includes('denoise'), false);
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0 });
  await capture.dispose();
});


test('a denoise update back to the initial value keeps the latest pending caller intent', async () => {
  const updates = [];
  const { capture } = environment({ denoise: (command) => new Promise((resolve) => {
    updates.push({ enabled: command.enabled, resolve });
  }) });
  const enabling = capture.setDenoiseEnabled(true);
  await flush();
  const disabling = capture.setDenoiseEnabled(false);
  await flush();
  assert.deepEqual(updates.map((update) => update.enabled), [true, false]);
  updates[0].resolve(true);
  updates[1].resolve(false);
  await Promise.all([enabling, disabling]);
  await capture.setDenoiseEnabled(false);
  assert.equal(updates.length, 2);
  await capture.dispose();
});

test('status reports the loaded models the worker resolved', async () => {
  const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: true, denoise_loaded: true, vad_loaded: true, loadedModels: ['denoise', 'vad'] }) });
  assert.deepEqual((await capture.getStatus()).modelsLoaded, ['denoise', 'vad']);
  await capture.dispose();
});

test('status reports the applied denoise mode and a denoise model load failure as native reported them', async () => {
  const native = { lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, denoise_load_failed: true, denoise_mode: 'general', vad_loaded: false, loadedModels: [] };
  const { capture } = environment({ status: () => native }, { denoiseMode: 'general' });
  const status = await capture.getStatus();
  assert.deepEqual([status.denoiseEnabled, status.denoiseMode, status.denoiseLoadFailed, status.modelsLoaded], [false, 'general', true, []]);
  await capture.dispose();
});

test('queue loss is reported at the 16 kHz default output rate when processing.sampleRate is omitted', async () => {
  for (const [config, expected] of [[{}, 160], [{ processing: {} }, 160], [{ processing: { sampleRate: 48000 } }, 480]]) {
    const dropped = [];
    let release;
    const { capture, permissions, nodes } = environment({
      capture: (command) => {
        dropped.push(command.droppedSamples);
        return dropped.length === 1 ? new Promise((resolve) => { release = () => resolve([]); }) : [];
      },
    }, config);
    await capture.applyAuthorization('permit');
    const starting = capture.start(() => {});
    await flush();
    permissions[0](stream());
    await starting;
    // While the first frame waits for the Worker, 11 frames queue up, so a queue of capacity 10 drops one 10 ms frame (480 samples at 48 kHz).
    for (let frame = 0; frame < 12; frame++) {
      nodes[0].port.onmessage({ data: { samples: new Float32Array(480), nativeRate: 48000, timestamp: frame, epoch: 0, generation: 0 } });
    }
    await flush();
    release();
    await flush();
    assert.equal(dropped[1], expected, JSON.stringify(config));
    await capture.dispose();
  }
});

test('runtime close-talk threshold validates before reaching the worker', async () => {
  const values = [];
  const { capture, commands } = environment({ closeTalkThresholdDb: (command) => { values.push(command.db); } });
  for (const db of [61, -1, NaN, Infinity, null, '25']) await assert.rejects(capture.setCloseTalkThresholdDb(db), /tellus_close_talk_threshold_db_invalid/);
  assert.equal(commands.includes('closeTalkThresholdDb'), false);
  await capture.setCloseTalkThresholdDb(0);
  await capture.setCloseTalkThresholdDb(60);
  assert.deepEqual(values, [0, 60]);
  await capture.dispose();
});

test('a configured close-talk threshold is applied once after session creation and before start', async () => {
  const values = [];
  const { capture, permissions, commands } = environment({ closeTalkThresholdDb: (command) => { values.push(command.db); } }, { closeTalkThresholdDb: 25 });
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream('mic-a'));
  await starting;
  assert.deepEqual(commands.filter((command) => ['create', 'closeTalkThresholdDb', 'start'].includes(command)), ['create', 'closeTalkThresholdDb', 'start']);
  assert.deepEqual(values, [25]);
  await capture.setCloseTalkThresholdDb(20);
  await capture.stop();
  const restarting = capture.start(() => {});
  await flush();
  permissions[1](stream('mic-a'));
  await restarting;
  assert.deepEqual(values, [25, 20], 'a restart keeps the runtime value native already holds');
  await capture.dispose();
  const early = environment({ closeTalkThresholdDb: (command) => { values.push(command.db); } }, { closeTalkThresholdDb: 25 });
  await early.capture.setCloseTalkThresholdDb(18);
  const earlyStart = early.capture.start(() => {});
  await flush();
  early.permissions[0](stream('mic-a'));
  await earlyStart;
  assert.deepEqual(values, [25, 20, 18], 'the configured value never overwrites an earlier runtime change');
  await early.capture.dispose();
  const unsupported = environment({ closeTalkThresholdDb: () => { throw new Error('tellus_close_talk_threshold_unsupported'); } }, { closeTalkThresholdDb: 25 });
  await assert.rejects(unsupported.capture.start(() => {}), /tellus_close_talk_threshold_unsupported/);
  assert.equal(unsupported.commands.includes('start'), false);
  await unsupported.capture.dispose();
});

test('status reports the applied close-talk threshold from the worker', async () => {
  const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false, close_talk_threshold_db: 22, loadedModels: [] }) });
  assert.equal((await capture.getStatus()).closeTalkThresholdDb, 22);
  await capture.dispose();
});

test('runtime denoise attenuation limit validates before reaching the worker', async () => {
  const values = [];
  const { capture, commands } = environment({ denoiseAttenuationLimitDb: (command) => { values.push(command.db); } });
  for (const db of [61, -1, NaN, Infinity, null, '6']) await assert.rejects(capture.setDenoiseAttenuationLimitDb(db), /tellus_denoise_attenuation_limit_db_invalid/);
  assert.equal(commands.includes('denoiseAttenuationLimitDb'), false);
  await capture.setDenoiseAttenuationLimitDb(0);
  await capture.setDenoiseAttenuationLimitDb(60);
  assert.deepEqual(values, [0, 60]);
  await capture.dispose();
});

test('a configured denoise attenuation limit is applied once after the close-talk threshold and before start', async () => {
  const values = [];
  const settings = { closeTalkThresholdDb: () => {}, denoiseAttenuationLimitDb: (command) => { values.push(command.db); } };
  const { capture, permissions, commands } = environment(settings, { closeTalkThresholdDb: 25, denoiseAttenuationLimitDb: 6 });
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream('mic-a'));
  await starting;
  const order = ['create', 'closeTalkThresholdDb', 'denoiseAttenuationLimitDb', 'start'];
  assert.deepEqual(commands.filter((command) => order.includes(command)), order);
  assert.deepEqual(values, [6]);
  await capture.setDenoiseAttenuationLimitDb(9);
  await capture.stop();
  const restarting = capture.start(() => {});
  await flush();
  permissions[1](stream('mic-a'));
  await restarting;
  assert.deepEqual(values, [6, 9], 'a restart keeps the runtime value native already holds');
  await capture.dispose();
  const early = environment(settings, { denoiseAttenuationLimitDb: 6 });
  await early.capture.setDenoiseAttenuationLimitDb(4);
  const earlyStart = early.capture.start(() => {});
  await flush();
  early.permissions[0](stream('mic-a'));
  await earlyStart;
  assert.deepEqual(values, [6, 9, 4], 'the configured value never overwrites an earlier runtime change');
  await early.capture.dispose();
  const unsupported = environment({ denoiseAttenuationLimitDb: () => { throw new Error('tellus_denoise_attenuation_limit_unsupported'); } }, { denoiseAttenuationLimitDb: 6 });
  await assert.rejects(unsupported.capture.start(() => {}), /tellus_denoise_attenuation_limit_unsupported/);
  assert.equal(unsupported.commands.includes('start'), false);
  await unsupported.capture.dispose();
});

test('status reports the applied denoise attenuation limit, and engines without the settings leave both absent', async () => {
  const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false,
    close_talk_threshold_db: 22, denoise_attenuation_limit_db: 6, loadedModels: [] }) });
  const status = await capture.getStatus();
  assert.equal(status.closeTalkThresholdDb, 22);
  assert.equal(status.denoiseAttenuationLimitDb, 6);
  await capture.dispose();
  const old = environment();
  const oldStatus = await old.capture.getStatus();
  assert.equal(oldStatus.closeTalkThresholdDb, undefined);
  assert.equal(oldStatus.denoiseAttenuationLimitDb, undefined);
  await old.capture.dispose();
});

test('a runtime change that fails leaves the configured value for the next start unless a newer change replaced it', async () => {
  for (const [operation, setter, configured, failed, newer] of [
    ['closeTalkThresholdDb', 'setCloseTalkThresholdDb', 25, 20, 18],
    ['denoiseAttenuationLimitDb', 'setDenoiseAttenuationLimitDb', 6, 9, 4],
  ]) {
    const values = [];
    let rejectChange;
    const respond = (command) => {
      if (command.db !== failed) { values.push(command.db); return; }
      return new Promise((_resolve, reject) => { rejectChange = reject; });
    };
    const kept = environment({ [operation]: respond }, { [operation]: configured });
    const failing = kept.capture[setter](failed);
    await flush();
    rejectChange(new Error('tellus_capture_cancelled'));
    await assert.rejects(failing, /tellus_capture_cancelled/);
    const starting = kept.capture.start(() => {});
    await flush();
    kept.permissions[0](stream('mic-a'));
    await starting;
    assert.deepEqual(values, [configured], `${operation}: the failed change leaves the configured value`);
    await kept.capture.dispose();
    values.length = 0;
    const replaced = environment({ [operation]: respond }, { [operation]: configured });
    const superseded = replaced.capture[setter](failed);
    await flush();
    await replaced.capture[setter](newer);
    rejectChange(new Error('tellus_capture_cancelled'));
    await assert.rejects(superseded, /tellus_capture_cancelled/);
    const restarting = replaced.capture.start(() => {});
    await flush();
    replaced.permissions[0](stream('mic-a'));
    await restarting;
    assert.deepEqual(values, [newer], `${operation}: the newer change still replaces the configured value`);
    await replaced.capture.dispose();
  }
});

test('overlapping runtime changes that all fail keep the configured value for start, and a successful one supersedes it', async () => {
  for (const [operation, setter, configured, first, second, unsupported] of [
    ['closeTalkThresholdDb', 'setCloseTalkThresholdDb', 25, 20, 18, /tellus_close_talk_threshold_unsupported/],
    ['denoiseAttenuationLimitDb', 'setDenoiseAttenuationLimitDb', 6, 9, 4, /tellus_denoise_attenuation_limit_unsupported/],
  ]) {
    const sent = [];
    const settle = new Map();
    const respond = (command) => {
      sent.push(command.db);
      if (command.db === configured) return;
      return new Promise((resolve, reject) => { settle.set(command.db, { resolve, reject }); });
    };
    const failed = environment({ [operation]: respond }, { [operation]: configured });
    const changes = [failed.capture[setter](first), failed.capture[setter](second)];
    await flush();
    settle.get(first).reject(new Error('tellus_capture_cancelled'));
    settle.get(second).reject(new Error('tellus_capture_cancelled'));
    await Promise.all(changes.map((change) => assert.rejects(change, /tellus_capture_cancelled/)));
    const starting = failed.capture.start(() => {});
    await flush();
    failed.permissions[0](stream('mic-a'));
    await starting;
    assert.deepEqual(sent, [first, second, configured], `${operation}: start sends the configured value once after both failures`);
    assert.deepEqual(failed.commands.filter((command) => [operation, 'start'].includes(command)), [operation, operation, operation, 'start']);
    await failed.capture.dispose();

    const oldKit = environment({ [operation]: () => { throw new Error(unsupported.source); } }, { [operation]: configured });
    await Promise.all([oldKit.capture[setter](first), oldKit.capture[setter](second)].map((change) => assert.rejects(change, unsupported)));
    const oldStart = oldKit.capture.start(() => {});
    await flush();
    oldKit.permissions[0]?.(stream('mic-a'));
    await assert.rejects(oldStart, unsupported, `${operation}: an old kit still fails start instead of silently using the engine default`);
    assert.equal(oldKit.commands.includes('start'), false);
    await oldKit.capture.dispose();

    sent.length = 0;
    settle.clear();
    const superseded = environment({ [operation]: respond }, { [operation]: configured });
    const overlapping = [superseded.capture[setter](first), superseded.capture[setter](second)];
    await flush();
    settle.get(first).reject(new Error('tellus_capture_cancelled'));
    settle.get(second).resolve();
    await assert.rejects(overlapping[0], /tellus_capture_cancelled/);
    await overlapping[1];
    const restarting = superseded.capture.start(() => {});
    await flush();
    superseded.permissions[0](stream('mic-a'));
    await restarting;
    assert.deepEqual(sent, [first, second], `${operation}: a successful runtime change supersedes the configured value`);
    await superseded.capture.dispose();
  }
});

test('start waits for runtime changes still in flight and never sends the configured value after a newer runtime value', async () => {
  for (const [operation, setter, configured, first, second] of [
    ['closeTalkThresholdDb', 'setCloseTalkThresholdDb', 25, 20, 18],
    ['denoiseAttenuationLimitDb', 'setDenoiseAttenuationLimitDb', 6, 9, 4],
  ]) {
    const deferred = () => {
      const sent = [];
      const settle = new Map();
      const respond = (command) => {
        sent.push(command.db);
        if (command.db === configured) return;
        return new Promise((resolve, reject) => { settle.set(command.db, { resolve, reject }); });
      };
      return { sent, settle, ...environment({ [operation]: respond }, { [operation]: configured }) };
    };
    const order = (commands) => commands.filter((command) => [operation, 'start'].includes(command));

    const succeeded = deferred();
    const change = succeeded.capture[setter](first);
    await flush();
    const starting = succeeded.capture.start(() => {});
    await flush();
    assert.deepEqual(order(succeeded.commands), [operation], `${operation}: start sends nothing while the runtime change is in flight`);
    succeeded.settle.get(first).resolve();
    await change;
    await flush();
    succeeded.permissions[0](stream('mic-a'));
    await starting;
    assert.deepEqual(succeeded.sent, [first], `${operation}: a successful runtime change is never overwritten by the configured value`);
    assert.deepEqual(order(succeeded.commands), [operation, 'start']);
    await succeeded.capture.dispose();

    const failed = deferred();
    const failing = failed.capture[setter](first);
    await flush();
    const restarting = failed.capture.start(() => {});
    await flush();
    assert.deepEqual(failed.sent, [first], `${operation}: start sends nothing while the runtime change is in flight`);
    failed.settle.get(first).reject(new Error('tellus_capture_cancelled'));
    await assert.rejects(failing, /tellus_capture_cancelled/);
    await flush();
    failed.permissions[0](stream('mic-a'));
    await restarting;
    assert.deepEqual(failed.sent, [first, configured], `${operation}: start applies the configured value once the runtime change failed`);
    assert.deepEqual(order(failed.commands), [operation, operation, 'start']);
    await failed.capture.dispose();

    const queued = deferred();
    const older = queued.capture[setter](first);
    await flush();
    const queuedStart = queued.capture.start(() => {});
    await flush();
    const newer = queued.capture[setter](second);
    await flush();
    queued.settle.get(first).reject(new Error('tellus_capture_cancelled'));
    await assert.rejects(older, /tellus_capture_cancelled/);
    await flush();
    assert.deepEqual(queued.sent, [first, second], `${operation}: start keeps waiting for a change made while it waited`);
    queued.settle.get(second).resolve();
    await newer;
    await flush();
    queued.permissions[0](stream('mic-a'));
    await queuedStart;
    assert.deepEqual(queued.sent, [first, second], `${operation}: the newer change made while start waited supersedes the configured value`);
    await queued.capture.dispose();
  }
});

test('start waits before each configured value, so a runtime change made while an earlier one applies is never overwritten', async () => {
  const sent = [];
  const settle = new Map();
  const respond = (command) => {
    sent.push([command.operation, command.db]);
    return new Promise((resolve, reject) => { settle.set(command.db, { resolve, reject }); });
  };
  const { capture, permissions, commands } = environment({ closeTalkThresholdDb: respond, denoiseAttenuationLimitDb: respond }, { closeTalkThresholdDb: 25, denoiseAttenuationLimitDb: 6 });
  const starting = capture.start(() => {});
  await flush();
  const change = capture.setDenoiseAttenuationLimitDb(4);
  await flush();
  settle.get(25).resolve();
  await flush();
  assert.deepEqual(sent, [['closeTalkThresholdDb', 25], ['denoiseAttenuationLimitDb', 4]], 'start waits for the runtime change before the next configured value');
  settle.get(4).resolve();
  await change;
  await flush();
  permissions[0](stream('mic-a'));
  await starting;
  assert.deepEqual(sent, [['closeTalkThresholdDb', 25], ['denoiseAttenuationLimitDb', 4]]);
  assert.deepEqual(commands.filter((command) => ['closeTalkThresholdDb', 'denoiseAttenuationLimitDb', 'start'].includes(command)), ['closeTalkThresholdDb', 'denoiseAttenuationLimitDb', 'start']);
  await capture.dispose();
});

// Starts a session for the input hold scenarios. With a worker, that Worker model handles the requests.
async function startedSession(responses = {}, worker) {
  const session = environment(responses, {}, worker);
  await session.capture.applyAuthorization('permit');
  const starting = session.capture.start(() => {});
  await flush();
  session.permissions[0](stream());
  await starting;
  return session;
}

// A Worker model that, like worker.ts, drops requests whose epoch changed (except hold, release and denoise; configuration setters are rejected with tellus_capture_cancelled, capture and stop return an empty result)
// and, while held, counts only the length of a capture without a chunk. It records the captures the core received, split into held and live, as [timestamp, queue loss length].
// State changes in the order requests arrive, the same as the Worker's FIFO order. With a gate, capture responses wait until that promise resolves (meanwhile frames pile up in the main-thread queue).
function heldCoreWorker() {
  return {
    epoch: 0,
    held: false,
    gate: undefined,
    captures: { held: [], live: [] },
    cancel(epoch) { this.epoch = epoch; },
    async request(command, epoch, respond) {
      const exempt = ['invalidate', 'destroy', 'holdInput', 'releaseInput', 'denoise'].includes(command.operation);
      if (epoch !== this.epoch && !exempt) {
        if (['micGainDb', 'closeTalkThresholdDb', 'denoiseAttenuationLimitDb'].includes(command.operation)) throw new Error('tellus_capture_cancelled');
        return command.operation === 'capture' || command.operation === 'stop' ? [] : undefined;
      }
      if (command.operation === 'holdInput') this.held = true;
      if (command.operation === 'releaseInput') this.held = false;
      if (command.operation !== 'capture') return respond(command);
      const held = this.held;
      this.captures[held ? 'held' : 'live'].push([command.timestamp, command.droppedSamples]);
      await this.gate;
      return held ? [] : respond(command) ?? [];
    },
  };
}

// A 128-sample (48 kHz) frame the microphone tap stamped with epoch 0 and the given capture generation.
const tapFrame = (timestamp, generation = 0) => ({ data: { samples: new Float32Array(128), nativeRate: 48000, timestamp, epoch: 0, generation } });

// Mutation to catch: if a held release cuts the epoch with cancel() like reset(), the earlier setMicGainDb becomes tellus_capture_cancelled by the Worker's stale epoch rule
// and engine playback stops too (source.stop), so this goes RED.
test('release while held keeps the epoch, so an earlier unawaited setter resolves and engine playback keeps running', async () => {
  const worker = heldCoreWorker();
  const { capture, cancels, commands, epochs, sources } = await startedSession({}, worker);
  await capture.holdInput();
  const playing = capture.playback(new Float32Array(480), 48000);
  await flush();
  assert.equal(sources.length, 1, 'engine playback is running');
  const gain = capture.setMicGainDb(3);
  const releasing = capture.releaseInput();
  await Promise.all([gain, releasing]);
  assert.deepEqual(cancels, []);
  assert.deepEqual(epochs.filter(([operation]) => operation === 'micGainDb' || operation === 'releaseInput'), [['micGainDb', 0], ['releaseInput', 0]]);
  assert.equal(sources[0].stopped, false, 'playback is not cut');
  assert.equal(commands.includes('clearRender'), false);
  await capture.dispose();
  await playing;
});

// Mutations to catch: if a held release only clears the queue (queue.clear), the queued held frames and the queue loss length never reach the held core;
// if the release request is sent before those frames, they enter the released core live; and if the fractional remainder of the queue loss length is carried past the release, the loss after the release grows by 1 sample, so this goes RED.
test('release while held sends the queued held frames and their queue loss to the still-held core before the release request', async () => {
  const worker = heldCoreWorker();
  const { capture, nodes, commands } = await startedSession({}, worker);
  await capture.holdInput();
  let open;
  worker.gate = new Promise((resolve) => { open = resolve; });
  nodes[0].port.onmessage(tapFrame(1));
  await flush();
  // While the first frame waits for the Worker, 11 frames queue up, so a queue of capacity 10 drops frame 2 (128 samples at 48 kHz = 42.67 samples at 16 kHz, integer 42).
  for (let timestamp = 2; timestamp <= 12; timestamp++) nodes[0].port.onmessage(tapFrame(timestamp));
  await flush();
  assert.deepEqual(worker.captures.held, [[1, 0]], 'the rest wait in the main-thread queue');
  await capture.releaseInput();
  assert.deepEqual(commands.filter((command) => command === 'capture' || command === 'releaseInput'), [...Array(11).fill('capture'), 'releaseInput']);
  assert.deepEqual(worker.captures.held, [[1, 0], [3, 42], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [10, 0], [11, 0], [12, 0]]);
  open();
  await flush();
  // After the release, if frame 14 is dropped the same way, only that length is reported. Had the fractional remainder of the hold span (0.67 of 42.67) been carried over, it would be 43.
  worker.gate = new Promise((resolve) => { open = resolve; });
  nodes[0].port.onmessage(tapFrame(13, 1));
  await flush();
  for (let timestamp = 14; timestamp <= 24; timestamp++) nodes[0].port.onmessage(tapFrame(timestamp, 1));
  await flush();
  open();
  await flush();
  assert.deepEqual(worker.captures.live.slice(0, 2), [[13, 0], [15, 42]], 'no queue loss is carried into the released core');
  assert.equal(worker.captures.held.length, 11);
  await capture.dispose();
});

// Mutations to catch: if the tap frame's capture generation is ignored, a held frame stamped before the release that arrives after it enters the released core live;
// if the release does not re-arm the tap with a new generation, it receives no later frames, so this goes RED.
test('a tap frame stamped before the release that arrives after it never reaches the core, and frames after the re-arm are live', async () => {
  const worker = heldCoreWorker();
  const { capture, nodes } = await startedSession({}, worker);
  await capture.holdInput();
  await capture.releaseInput();
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0, generation: 1 });
  nodes[0].port.onmessage(tapFrame(1, 0));
  await flush();
  nodes[0].port.onmessage(tapFrame(2, 1));
  await flush();
  assert.deepEqual(worker.captures, { held: [], live: [[2, 0]] });
  await capture.dispose();
});

// Mutation caught: if start does not reset the capture generation to 0, then after a held release raised it to 1, a stop and start (or a resume that reopens the microphone)
// creates a new tap whose generation-0 frames the main thread drops, so the microphone silently stops and this goes RED.
test('a new microphone tap after a held release starts at capture generation 0, so its frames are live after stop and start or a reopening resume', async () => {
  for (const reopen of ['stop and start', 'resume']) {
    const worker = heldCoreWorker();
    const { capture, nodes, permissions } = environment({}, {}, worker);
    await capture.applyAuthorization('permit');
    const microphone = stream();
    const starting = capture.start(() => {});
    await flush();
    permissions[0](microphone);
    await starting;
    await capture.holdInput();
    await capture.releaseInput();
    assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0, generation: 1 });
    let reopening;
    if (reopen === 'resume') {
      await capture.pause();
      microphone.track.readyState = 'ended';
      reopening = capture.resume();
    } else {
      await capture.stop();
      reopening = capture.start(() => {});
    }
    await flush();
    permissions[1](stream());
    await reopening;
    const { epoch } = nodes[1].controls.at(-1);
    assert.notEqual(epoch, 0, reopen);
    nodes[1].port.onmessage({ data: { ...tapFrame(1, 0).data, epoch } });
    await flush();
    assert.deepEqual(worker.captures, { held: [], live: [[1, 0]] }, reopen);
    await capture.dispose();
  }
});

test('hold is an ordered request that does not cancel in-flight capture', async () => {
  const { capture, nodes, cancels, epochs } = await startedSession();
  const controls = nodes[0].controls.length;
  await capture.holdInput();
  assert.deepEqual(cancels, []);
  assert.equal(nodes[0].controls.length, controls, 'the tap stays active');
  assert.deepEqual(epochs.find(([operation]) => operation === 'holdInput'), ['holdInput', 0]);
  await capture.dispose();
});

test('release while not held is a plain ordered request that keeps queued capture', async () => {
  const { capture, nodes, cancels, commands } = await startedSession();
  const controls = nodes[0].controls.length;
  await capture.releaseInput();
  assert.deepEqual(cancels, []);
  assert.equal(nodes[0].controls.length, controls);
  assert.ok(commands.includes('releaseInput'));
  await capture.holdInput();
  await capture.releaseInput();
  assert.equal(nodes[0].controls.length, controls + 1, 'a held release re-arms the tap');
  await capture.releaseInput();
  assert.equal(nodes[0].controls.length, controls + 1, 'a second release is not held again');
  assert.deepEqual(cancels, []);
  await capture.dispose();
});

// Mutations to catch: if release judges by the last confirmed state instead of the hold that has not finished yet, or waits for that hold before requesting,
// it does not re-arm the tap or reorders, and this goes RED.
test('release called while the hold request is pending sees the hold at call time, re-arms the tap and is requested after it', async () => {
  let accept;
  const { capture, nodes, epochs } = await startedSession({ holdInput: () => new Promise((resolve) => { accept = resolve; }) });
  const holding = capture.holdInput();
  const releasing = capture.releaseInput();
  await flush();
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0, generation: 1 }, 'the desired state at call time is held');
  assert.deepEqual(epochs.filter(([operation]) => operation === 'holdInput' || operation === 'releaseInput'),
    [['holdInput', 0], ['releaseInput', 0]]);
  accept();
  await holding;
  await releasing;
  await capture.dispose();
});

// Mutation caught: if release waits for the in-flight hold before requesting, the second hold issued meanwhile reaches the worker first and this goes RED.
test('hold, release, hold reach the worker in call order and leave the wrapper held', async () => {
  const accepts = [];
  const { capture, nodes, commands } = await startedSession({ holdInput: () => new Promise((resolve) => { accepts.push(resolve); }) });
  const calls = [capture.holdInput(), capture.releaseInput(), capture.holdInput()];
  await flush();
  assert.deepEqual(commands.filter((command) => command === 'holdInput' || command === 'releaseInput'), ['holdInput', 'releaseInput', 'holdInput']);
  accepts.forEach((accept) => accept());
  await Promise.all(calls);
  await capture.releaseInput();
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0, generation: 2 }, 'the last call was a hold, so the next release is a held release');
  await capture.dispose();
});

// Mutation caught: if a held release cuts the epoch even when not running, start after the permission prompt sees the epoch change and closes the microphone, and this goes RED.
test('release while held during the microphone permission prompt keeps start opening the microphone', async () => {
  const { capture, permissions, nodes, cancels, epochs } = environment();
  await capture.applyAuthorization('permit');
  await capture.holdInput();
  const starting = capture.start(() => {});
  await flush();
  await capture.releaseInput();
  assert.deepEqual(cancels, [], 'no capture is queued before the tap exists');
  const microphone = stream();
  permissions[0](microphone);
  await starting;
  assert.equal(microphone.track.stopped, false);
  assert.equal(nodes.length, 1, 'the microphone tap is created');
  assert.deepEqual(nodes[0].controls.at(-1), { active: true, epoch: 0 });
  assert.deepEqual(epochs.filter(([operation]) => ['holdInput', 'start', 'releaseInput'].includes(operation)),
    [['holdInput', 0], ['start', 0], ['releaseInput', 0]]);
  await capture.dispose();
});

// Mutation caught: if a held release cuts the epoch during pause or stop, the in-flight request carries the old epoch (the worker drops it as stale) and this goes RED.
test('release while held never makes an in-flight pause or stop stale', async () => {
  for (const control of ['pause', 'stop']) {
    let finish;
    let blocked = false;
    const result = control === 'stop' ? [] : undefined;
    // Only the first request is held back. The stop that dispose calls again finishes immediately.
    const block = () => (blocked ? result : (blocked = true, new Promise((resolve) => { finish = resolve; })));
    const { capture, cancels, epochs } = await startedSession({ [control]: block });
    await capture.holdInput();
    const controlling = capture[control]();
    await flush();
    const releasing = capture.releaseInput();
    await flush();
    finish(result);
    await Promise.all([controlling, releasing]);
    const controlEpoch = epochs.find(([operation]) => operation === control)[1];
    assert.equal(cancels.at(-1), controlEpoch, `${control} stays on the latest epoch`);
    assert.deepEqual(epochs.find(([operation]) => operation === 'releaseInput'), ['releaseInput', controlEpoch], control);
    await capture.dispose();
  }
});

test('a failed hold reverts the desired state so release takes no held path', async () => {
  const { capture, nodes, commands } = await startedSession({ holdInput: () => { throw new Error('tellus_input_hold_unsupported'); } });
  const controls = nodes[0].controls.length;
  await assert.rejects(capture.holdInput(), /tellus_input_hold_unsupported/);
  await capture.releaseInput().catch(() => {});
  assert.equal(nodes[0].controls.length, controls, 'the tap is not re-armed');
  assert.ok(commands.includes('releaseInput'));
  await capture.dispose();
});

// Mutation to catch: if a failed hold reverts to the desired state just before its call, then after two overlapping holds both fail the desired state stays held and the next release takes the held path (tap re-arm), so this goes RED.
test('two overlapping holds that both fail leave the wrapper not held, so a later release takes no held path', async () => {
  const rejects = [];
  const { capture, nodes } = await startedSession({ holdInput: () => new Promise((_resolve, reject) => { rejects.push(reject); }) });
  const controls = nodes[0].controls.length;
  const holds = [capture.holdInput(), capture.holdInput()];
  await flush();
  rejects.forEach((reject) => reject(new Error('tellus_input_hold_unsupported')));
  for (const hold of holds) await assert.rejects(hold, /tellus_input_hold_unsupported/);
  await capture.releaseInput();
  assert.equal(nodes[0].controls.length, controls, 'the tap is not re-armed');
  await capture.dispose();
});

test('hold and release reject after dispose', async () => {
  const { capture } = environment();
  await capture.dispose();
  await assert.rejects(capture.holdInput(), /tellus_capture_disposed/);
  await assert.rejects(capture.releaseInput(), /tellus_capture_disposed/);
});

test('status reports inputHeld only when native reports a boolean', async () => {
  for (const [reported, expected] of [[true, true], [false, false], [null, undefined], [undefined, undefined]]) {
    const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false, loadedModels: [], input_held: reported }) });
    const status = await capture.getStatus();
    assert.equal(status.inputHeld, expected);
    assert.equal('inputHeld' in status, expected !== undefined, 'the field is omitted, not false');
    await capture.dispose();
  }
});

const TUNING = [
  ['closeTalkHoldMs', 'setCloseTalkHoldMs', 'ms', 300, 0, 2000, [-1, 2001, NaN, Infinity, null, '1'], /invalid_close_talk_hold_ms/, /tellus_close_talk_hold_unsupported/],
  ['closeTalkKeepGapDb', 'setCloseTalkKeepGapDb', 'db', 6, 0, 20, [-1, 21, NaN, Infinity, null, '1'], /invalid_close_talk_keep_gap_db/, /tellus_close_talk_keep_gap_unsupported/],
  ['closeTalkLevelMarginDb', 'setCloseTalkLevelMarginDb', 'db', 3, 0, 20, [-1, 21, NaN, Infinity, null, '1'], /invalid_close_talk_level_margin_db/, /tellus_close_talk_level_margin_unsupported/],
  ['closeTalkLevelMinDbfs', 'setCloseTalkLevelMinDbfs', 'dbfs', -32, -100, 0, [-101, 1, NaN, Infinity, null, '1', undefined], /invalid_close_talk_level_min_dbfs/, /tellus_close_talk_level_min_unsupported/],
  ['closeTalkLearnedLevelDbfs', 'setCloseTalkLearnedLevelDbfs', 'dbfs', -40, -100, 0, [-101, 1, NaN, Infinity, '1', undefined], /invalid_close_talk_learned_level_dbfs/, /tellus_close_talk_learned_level_unsupported/],
  ['generalDenoiseAttenuationLimitDb', 'setGeneralDenoiseAttenuationLimitDb', 'db', 6, 0, 60, [-1, 61, NaN, Infinity, '1', undefined], /invalid_general_denoise_attenuation_limit_db/, /tellus_general_denoise_attenuation_limit_unsupported/],
];
const NULLABLE_TUNING = ['closeTalkLearnedLevelDbfs', 'generalDenoiseAttenuationLimitDb'];

test('close-talk tuning setters validate before the worker and send values in order', async () => {
  for (const [operation, setter, field, configured, low, high, invalid, invalidError] of TUNING) {
    const values = [];
    const { capture, commands } = environment({ [operation]: (command) => { values.push(command[field]); } });
    for (const value of invalid) await assert.rejects(capture[setter](value), invalidError, `${operation} ${String(value)}`);
    assert.equal(commands.includes(operation), false);
    await capture[setter](low);
    await capture[setter](high);
    if (NULLABLE_TUNING.includes(operation)) await capture[setter](null);
    assert.deepEqual(values, NULLABLE_TUNING.includes(operation) ? [low, high, null] : [low, high]);
    await capture.dispose();
  }
});

test('configured close-talk tuning values are applied once, in order, between create and start, and never overwrite runtime changes', async () => {
  const sent = [];
  const responses = Object.fromEntries(TUNING.map(([operation, , field]) => [operation, (command) => { sent.push([operation, command[field]]); }]));
  const configured = Object.fromEntries(TUNING.map(([operation, , , value]) => [operation, value]));
  const { capture, permissions, commands } = environment(responses, configured);
  const starting = capture.start(() => {});
  await flush();
  permissions[0](stream('mic-a'));
  await starting;
  assert.deepEqual(sent, TUNING.map(([operation, , , value]) => [operation, value]));
  assert.deepEqual(commands.filter((c) => c === 'create' || c === 'start'), ['create', 'start']);
  await capture.dispose();
  sent.length = 0;
  const early = environment(responses, configured);
  await early.capture.setCloseTalkHoldMs(100);
  await early.capture.setCloseTalkLearnedLevelDbfs(null);
  await early.capture.setGeneralDenoiseAttenuationLimitDb(null);
  const earlyStart = early.capture.start(() => {});
  await flush();
  early.permissions[0](stream('mic-a'));
  await earlyStart;
  assert.deepEqual(sent.filter(([operation]) => operation === 'closeTalkHoldMs' || operation === 'closeTalkLearnedLevelDbfs' || operation === 'generalDenoiseAttenuationLimitDb'), [['closeTalkHoldMs', 100], ['closeTalkLearnedLevelDbfs', null], ['generalDenoiseAttenuationLimitDb', null]]);
  await early.capture.dispose();
  sent.length = 0;
  const nullConfig = environment(responses, { closeTalkLearnedLevelDbfs: null, generalDenoiseAttenuationLimitDb: null });
  const nullStart = nullConfig.capture.start(() => {});
  await flush();
  nullConfig.permissions[0](stream('mic-a'));
  await nullStart;
  assert.deepEqual(sent, [], 'a null learned level means no injection');
  await nullConfig.capture.dispose();
});

test('an unsupported configured close-talk tuning value fails start before native start', async () => {
  for (const [operation, , , value, , , , , unsupportedError] of TUNING) {
    const { capture, commands } = environment({ [operation]: () => { throw new Error(unsupportedError.source.replace(/\\/g, '')); } }, { [operation]: value });
    await assert.rejects(capture.start(() => {}), unsupportedError);
    assert.equal(commands.includes('start'), false);
    await capture.dispose();
  }
});

test('status maps the general denoise attenuation limit, keeping null and leaving it absent on old engines', async () => {
  for (const [json, expected] of [[{ general_denoise_attenuation_limit_db: 9 }, 9], [{ general_denoise_attenuation_limit_db: null }, null], [{}, undefined]]) {
    const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false, ...json }) });
    const status = await capture.getStatus();
    assert.equal(status.generalDenoiseAttenuationLimitDb, expected);
    assert.equal('generalDenoiseAttenuationLimitDb' in status, expected !== undefined);
    await capture.dispose();
  }
});

test('status maps close-talk tuning fields', async () => {
  const { capture } = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false,
    close_talk_hold_ms: 250, close_talk_keep_gap_db: 4, close_talk_level_margin_db: 2, close_talk_level_min_dbfs: -32, close_talk_learned_level_dbfs: -42.5, close_talk_level_learned: true }) });
  const status = await capture.getStatus();
  assert.deepEqual([status.closeTalkHoldMs, status.closeTalkKeepGapDb, status.closeTalkLevelMarginDb, status.closeTalkLevelMinDbfs, status.closeTalkLearnedLevelDbfs, status.closeTalkLevelLearned], [250, 4, 2, -32, -42.5, true]);
  await capture.dispose();
  const bare = environment({ status: () => ({ lifecycle: 'stopped', denoise_enabled: false, denoise_loaded: false, vad_loaded: false, close_talk_learned_level_dbfs: null }) });
  const empty = await bare.capture.getStatus();
  assert.equal(empty.closeTalkLearnedLevelDbfs, null);
  assert.equal(empty.closeTalkLevelLearned, undefined, "absent on engines without tuning support");
  await bare.capture.dispose();
});

test('status maps engine input counts and the last error message, leaving the counts absent for older engines', async () => {
  const base = { lifecycle: 'running', denoise_enabled: false, denoise_loaded: false, vad_loaded: false, loadedModels: [] };
  for (const [reported, expected] of [
    [{ input_clipped_samples: 40, input_non_finite_samples: 2, input_timestamp_regressions: 5, last_error_message: 'invalid_argument detail' }, [40, 2, 5, 'invalid_argument detail']],
    [{ input_clipped_samples: 0, input_non_finite_samples: 0, input_timestamp_regressions: 0, last_error_message: null }, [0, 0, 0, null]],
    [{}, [undefined, undefined, undefined, null]],
  ]) {
    const { capture } = environment({ status: () => ({ ...base, ...reported }) });
    const status = await capture.getStatus();
    assert.deepEqual([status.inputClippedSamples, status.inputNonFiniteSamples, status.inputTimestampRegressions, status.lastErrorMessage], expected);
    await capture.dispose();
  }
});
