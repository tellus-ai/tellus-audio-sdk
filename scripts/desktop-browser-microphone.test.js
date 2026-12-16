const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const rendererPath = require.resolve('@tellus-ai/audio-sdk-desktop/renderer');
const workletPath = require.resolve('@tellus-ai/audio-sdk-desktop/microphone-worklet.js');
const flush = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
};

class Events {
  listeners = new Map();
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(listener);
  }
  removeEventListener(name, listener) { this.listeners.get(name)?.delete(listener); }
  emit(name) { for (const listener of this.listeners.get(name) ?? []) listener(); }
}

function microphoneStream() {
  const track = Object.assign(new Events(), { readyState: 'live', stops: 0,
    stop() { this.stops++; this.readyState = 'ended'; } });
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

function environment(options = {}) {
  let elapsed = 0;
  let nextTimer = 0;
  const timers = new Map();
  const permissions = [];
  const requests = [];
  const contexts = [];
  const nodes = [];
  class Context extends Events {
    state = 'suspended';
    sampleRate = options.sampleRate ?? 44100;
    currentTime = 2;
    destination = {};
    closed = 0;
    audioWorklet = { addModule: async (url) => { this.workletUrl = url; await options.moduleReady; } };
    constructor() { super(); contexts.push(this); }
    async resume() {
      if (options.resumeFailure) throw options.resumeFailure;
      await options.resumeReady;
      this.state = 'running';
      this.emit('statechange');
    }
    async close() {
      if (this.state === 'closed') throw new Error('AudioContext is already closed');
      this.closed++; this.state = 'closed'; this.emit('statechange');
      if (options.closeFailure) throw options.closeFailure;
    }
    createMediaStreamSource(stream) {
      this.stream = stream;
      return { connect() {}, disconnect() {} };
    }
  }
  class Worklet extends Events {
    messages = [];
    closed = false;
    port = { onmessage: null, postMessage: (message) => this.messages.push(message),
      close: () => { this.closed = true; } };
    constructor(context, name, config) { super(); nodes.push(this); this.context = context; this.name = name; this.config = config; }
    connect() {}
    disconnect() {}
  }
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(rendererPath, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(compiled, {
    exports, Float32Array, Error, Date: { now: () => 10000 + elapsed },
    navigator: { mediaDevices: { getUserMedia(constraints) {
      requests.push(constraints);
      const permission = deferred();
      permissions.push(permission);
      return permission.promise;
    } } }, AudioContext: Context, AudioWorkletNode: Worklet,
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { at: elapsed + delay, callback }); return id; },
    clearTimeout(id) { timers.delete(id); },
  }, { filename: rendererPath });
  const advance = async (milliseconds) => {
    elapsed += milliseconds;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= elapsed) { timers.delete(id); timer.callback(); }
    }
    await flush();
  };
  const capture = new exports.BrowserMicrophoneCapture({ workletUrl: 'microphone-worklet.js', pcmTimeoutMs: 250, ...options.capture });
  const frames = [];
  const errors = [];
  const sink = { async pushPcm(frame) { frames.push(frame); return true; }, onError(error) { errors.push(error); } };
  const frame = (inputGeneration = 7) => ({ kind: 'pcm', samples: new Float32Array([0.1, -0.2]),
    sampleRate: contexts.at(-1).sampleRate, timestampMs: 10001, inputGeneration });
  return { capture, contexts, nodes, permissions, requests, advance, frames, errors, sink, frame };
}

test('selected browser microphone uses exact device and start awaits accepted PCM', async () => {
  const env = environment({ capture: { deviceId: 'browser-microphone-2' } });
  const accepted = deferred();
  env.sink.pushPcm = async (frame) => { env.frames.push(frame); return accepted.promise; };
  let ready = false;
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink).then(() => { ready = true; });
  await flush();
  assert.equal(env.requests[0].audio.deviceId.exact, 'browser-microphone-2');
  for (const key of ['echoCancellation', 'noiseSuppression', 'autoGainControl']) assert.equal(env.requests[0].audio[key], false);
  assert.equal(env.requests[0].audio.channelCount, 1);
  env.permissions[0].resolve(microphoneStream());
  await flush();
  assert.equal(ready, false);
  assert.equal(env.contexts[0].workletUrl, 'microphone-worklet.js');
  env.nodes[0].port.onmessage({ data: env.frame() });
  await flush();
  assert.equal(ready, false);
  assert.equal(env.frames[0].sampleRate, 44100);
  assert.equal(env.frames[0].inputGeneration, 7);
  accepted.resolve(true);
  await starting;
  assert.equal(env.nodes[0].messages.at(-1).kind, 'ack');
  await env.capture.stop();
});

test('permission waiting is outside PCM timeout and stop cancels it immediately', async () => {
  const env = environment();
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const rejected = assert.rejects(starting, (error) => error.code === 'browser_microphone_cancelled');
  await flush();
  await env.advance(10000);
  assert.equal(env.errors.length, 0);
  assert.equal(env.contexts.length, 0);
  await env.capture.stop();
  await rejected;
  const late = microphoneStream();
  env.permissions[0].resolve(late);
  await flush();
  assert.equal(late.track.stops, 1);
  assert.equal(env.contexts.length, 0);
});

test('late denied permission cannot stop a restarted generation', async () => {
  const env = environment();
  const first = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const cancelled = assert.rejects(first, (error) => error.code === 'browser_microphone_cancelled');
  await flush();
  await env.capture.stop();
  await cancelled;
  const second = env.capture.start({ inputGeneration: 8, reason: 'resume' }, env.sink);
  await flush();
  const stream = microphoneStream();
  env.permissions[1].resolve(stream);
  await flush();
  env.permissions[0].reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  await flush();
  env.nodes[0].port.onmessage({ data: env.frame(8) });
  await second;
  assert.equal(stream.track.stops, 0);
  assert.equal(env.errors.length, 0);
  assert.equal(env.requests[1].audio.deviceId, undefined);
  await env.capture.stop();
});

test('missing PCM after browser setup fails and cleans the stream', async () => {
  const env = environment();
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const failed = assert.rejects(starting, (error) => error.code === 'browser_microphone_pcm_timeout');
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream);
  await flush();
  await env.advance(251);
  await failed;
  assert.equal(env.errors[0].code, 'browser_microphone_pcm_timeout');
  assert.equal(env.errors[0].inputGeneration, 7);
  assert.equal(stream.track.stops, 1);
  assert.equal(env.contexts[0].closed, 1);
});

test('permission denial preserves a stable error without selecting another device', async () => {
  const env = environment({ capture: { deviceId: 'missing-selected-device' } });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const failed = assert.rejects(starting, (error) => error.code === 'browser_microphone_permission_denied');
  await flush();
  env.permissions[0].reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
  await failed;
  assert.equal(env.requests.length, 1);
  assert.equal(env.errors.length, 1);
  assert.equal(env.contexts.length, 0);
});

test('selected device constraint failure reports unavailable without a default retry', async () => {
  const env = environment({ capture: { deviceId: 'missing-selected-device' } });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const failed = assert.rejects(starting, (error) => error.code === 'browser_microphone_device_unavailable');
  await flush();
  env.permissions[0].reject(Object.assign(new Error('No matching device'), { name: 'OverconstrainedError' }));
  await failed;
  assert.equal(env.requests.length, 1);
  assert.equal(env.errors[0].inputGeneration, 7);
});

test('resume rejection closes the acquired microphone before reporting failure', async () => {
  const env = environment({ resumeFailure: new Error('Activation is required') });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const failed = assert.rejects(starting, (error) => error.code === 'browser_microphone_resume_failed');
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream);
  await failed;
  assert.equal(stream.track.stops, 1);
  assert.equal(env.contexts[0].closed, 1);
  assert.equal(env.errors.length, 1);
});

test('a resume promise that never settles is covered by PCM timeout after permission', async () => {
  const resume = deferred();
  const env = environment({ resumeReady: resume.promise });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const failed = assert.rejects(starting, (error) => error.code === 'browser_microphone_pcm_timeout');
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream);
  await flush();
  await env.advance(251);
  await failed;
  assert.equal(stream.track.stops, 1);
  assert.equal(env.contexts[0].closed, 1);
  resume.resolve();
  await flush();
  assert.equal(env.errors.length, 1);
});

test('stop during worklet loading prevents a late graph from opening', async () => {
  const module = deferred();
  const env = environment({ moduleReady: module.promise });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const cancelled = assert.rejects(starting, (error) => error.code === 'browser_microphone_cancelled');
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream);
  await flush();
  await env.capture.stop();
  await cancelled;
  module.resolve();
  await flush();
  assert.equal(env.nodes.length, 0);
  assert.equal(stream.track.stops, 1);
  assert.equal(env.contexts[0].closed, 1);
});

test('a late native acknowledgment after stop cannot revive capture', async () => {
  const accepted = deferred();
  const env = environment();
  env.sink.pushPcm = async () => accepted.promise;
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  const cancelled = assert.rejects(starting, (error) => error.code === 'browser_microphone_cancelled');
  await flush();
  env.permissions[0].resolve(microphoneStream());
  await flush();
  env.nodes[0].port.onmessage({ data: env.frame() });
  await flush();
  await env.capture.stop();
  await cancelled;
  accepted.resolve(true);
  await flush();
  assert.equal(env.nodes[0].messages.some((message) => message.kind === 'ack'), false);
  assert.equal(env.errors.length, 0);
});

for (const boundary of ['ended', 'processorerror', 'suspended', 'backpressure', 'pcm_rejected']) {
  test(`${boundary} after ready reports one error and releases microphone resources`, async () => {
    const env = environment();
    const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
    await flush();
    const stream = microphoneStream();
    env.permissions[0].resolve(stream);
    await flush();
    env.nodes[0].port.onmessage({ data: env.frame() });
    await starting;
    if (boundary === 'ended') stream.track.emit('ended');
    if (boundary === 'processorerror') env.nodes[0].emit('processorerror');
    if (boundary === 'suspended') { env.contexts[0].state = 'suspended'; env.contexts[0].emit('statechange'); }
    if (boundary === 'backpressure') env.nodes[0].port.onmessage({ data: { kind: 'error', inputGeneration: 7, message: 'Queue full' } });
    if (boundary === 'pcm_rejected') {
      env.sink.pushPcm = async () => false;
      env.nodes[0].port.onmessage({ data: env.frame() });
    }
    await flush();
    await env.capture.stop();
    assert.equal(env.errors.length, 1);
    assert.equal(env.errors[0].inputGeneration, 7);
    assert.equal(stream.track.stops, 1);
    assert.equal(env.contexts[0].closed, 1);
    assert.equal(env.nodes[0].closed, true);
    assert.equal(env.requests.length, 1);
  });
}

function workletEnvironment(sampleRate = 48000) {
  const messages = [];
  let Processor;
  const scope = { sampleRate, currentTime: 2, Float32Array,
    AudioWorkletProcessor: class {
      port = { onmessage: null, postMessage(message) { messages.push(message); } };
    }, registerProcessor(name, implementation) {
      assert.equal(name, 'tellus-browser-microphone');
      Processor = implementation;
    } };
  vm.runInNewContext(fs.readFileSync(workletPath, 'utf8'), scope, { filename: workletPath });
  const processor = new Processor({ processorOptions: { inputGeneration: 7, timeOriginMs: 10000 } });
  const process = (channels) => {
    const output = new Float32Array(channels[0]?.length ?? 128);
    const active = processor.process([channels], [[output]]);
    if (channels[0]) scope.currentTime += channels[0].length / sampleRate;
    assert.ok(output.every((sample) => sample === 0), 'Microphone must not play to speakers');
    return active;
  };
  return { processor, process, messages };
}

test('worklet downmixes variable blocks to mono using the actual sample rate and timestamp', () => {
  const env = workletEnvironment(44100);
  env.process([new Float32Array(256).fill(0.5), new Float32Array(256).fill(-0.25)]);
  env.process([new Float32Array(256).fill(0.25), new Float32Array(256).fill(0.75)]);
  const frame = env.messages[0];
  assert.equal(frame.kind, 'pcm');
  assert.equal(frame.samples.length, 512);
  assert.ok(frame.samples.slice(0, 256).every((sample) => sample === 0.125));
  assert.ok(frame.samples.slice(256).every((sample) => sample === 0.5));
  assert.equal(frame.sampleRate, 44100);
  assert.equal(frame.timestampMs, 12000);
  assert.equal(frame.inputGeneration, 7);
});

test('worklet canonicalizes generated finite mono averages and preserves in-range audio', () => {
  let seed = 0x5eed;
  const inputCases = [1.273977, -1.273977, 0, 1, -1];
  for (let trial = 0; trial < 32; trial++) {
    const channels = Array.from({ length: trial % 5 + 1 }, () => {
      const samples = new Float32Array(512);
      for (let index = 0; index < samples.length; index++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        samples[index] = index < inputCases.length ? inputCases[index] : seed / 0xffffffff * 16 - 8;
      }
      return samples;
    });
    const env = workletEnvironment();
    env.process(channels);
    const output = env.messages[0].samples;
    for (let index = 0; index < output.length; index++) {
      const average = channels.reduce((sum, channel) => sum + channel[index], 0) / channels.length;
      assert.ok(Number.isFinite(output[index]) && Math.abs(output[index]) <= 1,
        `Finite mono PCM must be normalized: trial=${trial}, index=${index}, average=${average}`);
      if (Math.abs(average) <= 1) assert.equal(output[index], Math.fround(average));
      else assert.equal(output[index], Math.sign(average));
    }
  }
});

test('worklet averages channels before clipping so cancelling overrange inputs remain intact', () => {
  for (let value = 1.25; value <= 8; value += 0.25) {
    const env = workletEnvironment();
    env.process([new Float32Array(512).fill(value), new Float32Array(512).fill(1 - value)]);
    assert.ok(env.messages[0].samples.every((sample) => sample === 0.5));
  }
});

test('worklet preserves nonfinite mono PCM for rejection at the native input boundary', () => {
  for (const invalid of [NaN, Infinity, -Infinity]) {
    for (const channelCount of [1, 2, 5]) {
      const env = workletEnvironment();
      const channels = Array.from({ length: channelCount }, () => new Float32Array(512));
      channels[0][0] = invalid;
      env.process(channels);
      assert.ok(Object.is(env.messages[0].samples[0], invalid));
      assert.ok(env.messages[0].samples.slice(1).every((sample) => sample === 0));
    }
  }
});

test('worklet permits one outstanding frame and drains buffered audio only after matching ack', () => {
  const env = workletEnvironment();
  env.process([new Float32Array(512).fill(0.1)]);
  env.process([new Float32Array(512).fill(0.2)]);
  assert.equal(env.messages.length, 1);
  env.processor.port.onmessage({ data: { kind: 'ack', inputGeneration: 6 } });
  assert.equal(env.messages.length, 1);
  env.processor.port.onmessage({ data: { kind: 'ack', inputGeneration: 7 } });
  assert.equal(env.messages.length, 2);
  assert.ok(env.messages[1].samples.every((sample) => Math.abs(sample - 0.2) < 0.000001));
  env.processor.port.onmessage({ data: { kind: 'stop' } });
  assert.equal(env.process([new Float32Array(512)]), false);
  assert.equal(env.messages.length, 2);
});

test('worklet reports bounded backpressure instead of silently discarding PCM', () => {
  const env = workletEnvironment();
  env.process([new Float32Array(512)]);
  for (let quantum = 0; quantum < 9; quantum++) assert.equal(env.process([new Float32Array(512)]), true);
  assert.equal(env.process([new Float32Array(512)]), false);
  assert.equal(env.messages.filter((message) => message.kind === 'pcm').length, 1);
  assert.equal(env.messages[1].kind, 'error');
  assert.equal(env.messages[1].code, 'browser_microphone_backpressure');
  assert.equal(env.messages[1].inputGeneration, 7);
});

test('fatal capture cleanup remains observable to stop and prevents reuse after context close fails', async () => {
  const env = environment({ closeFailure: new Error('AudioContext close failed') });
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream); await flush();
  env.nodes[0].port.onmessage({ data: env.frame() }); await starting;
  stream.track.emit('ended'); await flush();
  assert.equal(stream.track.stops, 1);
  assert.equal(env.errors[0].code, 'browser_microphone_track_ended');
  await assert.rejects(env.capture.stop(), /AudioContext close failed/);
  await assert.rejects(env.capture.start({ inputGeneration: 8, reason: 'resume' }, env.sink),
    (error) => error.code === 'browser_microphone_cleanup_failed');
  assert.equal(env.requests.length, 1);
});

test('continued silent PCM keeps capture alive and later missing PCM stops the stream', async () => {
  const env = environment();
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream); await flush();
  const silence = () => ({ ...env.frame(), samples: new Float32Array(128) });
  env.nodes[0].port.onmessage({ data: silence() }); await starting;
  for (let step = 0; step < 10; step++) {
    await env.advance(200);
    env.nodes[0].port.onmessage({ data: silence() }); await flush();
  }
  assert.equal(env.errors.length, 0);
  assert.equal(stream.track.stops, 0);
  await env.advance(251);
  assert.equal(env.errors[0].code, 'browser_microphone_pcm_timeout');
  assert.equal(stream.track.stops, 1);
  await env.capture.stop();
});


test('an externally closed AudioContext still releases tracks without closing the context twice', async () => {
  const env = environment();
  const starting = env.capture.start({ inputGeneration: 7, reason: 'capture_open_failed' }, env.sink);
  await flush();
  const stream = microphoneStream();
  env.permissions[0].resolve(stream); await flush();
  env.nodes[0].port.onmessage({ data: env.frame() }); await starting;
  env.contexts[0].state = 'closed'; env.contexts[0].emit('statechange'); await flush();
  await env.capture.stop();
  assert.equal(stream.track.stops, 1);
  assert.equal(env.errors.length, 1);
  assert.equal(env.contexts[0].closed, 0);
});
