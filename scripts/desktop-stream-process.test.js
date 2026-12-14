const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const pkg = require('../platforms/desktop/package.json');
const { StreamHostError, StreamHostProcess, STREAM_HOST_PROTOCOL_VERSION } =
  require(path.join(__dirname, '../platforms/desktop', pkg.exports['./stream'].default));

function fixture(t, version = 1, syncOffset = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-stream-'));
  const fixtureScript = path.join(root, 'host.cjs');
  const spawn = childProcess.spawn;
  let child;
  childProcess.spawn = (file, args, options) => {
    if (file !== fixtureScript) return spawn(file, args, options);
    child = spawn(process.execPath, [fixtureScript, ...args], options);
    return child;
  };
  t.after(() => {
    childProcess.spawn = spawn;
    child?.kill();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(fixtureScript, `
    const send = value => console.log(JSON.stringify(value));
    const supportsSyncOffset = ${syncOffset};
    send({ hello: { protocolVersion: ${version},
      capabilities: { commands: supportsSyncOffset ? ['set_sync_offset'] : ['get_status'] } } });
    let offsetMs = 0;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, command } = JSON.parse(line);
      const reply = result => send({ response: { id, result } });
      const ok = data => reply({ status: 'ok', ...data });
      switch (command.type) {
        case 'list_cameras':
          ok({ cameras: [{ deviceId: 'camera-id', name: 'Camera', isDefault: true }] }); break;
        case 'create_session':
          if (command.camera.deviceId !== 'camera-id') process.exit(2);
          ok(); break;
        case 'get_clock': ok({ monotonicNow: '9007199254740993' }); break;
        case 'get_status':
          ok({ session: 'running', outputs: [], ...(supportsSyncOffset ? { syncOffsetMs: offsetMs } : {}) }); break;
        case 'set_sync_offset':
          if (!supportsSyncOffset || command.offsetMs !== -125) process.exit(2);
          offsetMs = command.offsetMs;
          send({ event: { type: 'video_timing', cameraFrames: 28, captureToArrivalMs: 34,
            arrivalToSlotMs: 22, slotToEncodedMs: 8, correctionMs: 57 } });
          send({ event: { type: 'stats', outputId: 'en', bitrateBps: 1, videoFramesSent: 2,
            videoFramesDropped: 0, audioFramesSent: 5, lateSegments: 0, pushedMs: 0,
            dubLatencyMs: 34, queueMs: 1, queueBytes: 2, reconnects: 0 } });
          ok(); break;
        case 'open_dub_link': ok({ port: Number(process.env.SDK_TEST_DUB_PORT), token: '1'.repeat(64) }); break;
        case 'add_output':
          if (command.url !== 'rtmp://localhost/live/test-key') process.exit(2);
          reply({ status: 'error', error: { code: 'invalid_url', message: 'publish URL is invalid' } }); break;
        case 'start':
          send({ event: { type: 'session_state', state: 'running' } });
          ok(); break;
        case 'shutdown': ok(); process.exit(0); break;
        default: ok();
      }
    });
  `);
  return fixtureScript;
}

test('stream export controls the host and sends PCM over its authenticated socket', async t => {
  assert.equal(STREAM_HOST_PROTOCOL_VERSION, 1);
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const originalPort = process.env.SDK_TEST_DUB_PORT;
  process.env.SDK_TEST_DUB_PORT = String(server.address().port);
  t.after(() => {
    server.close();
    if (originalPort === undefined) delete process.env.SDK_TEST_DUB_PORT;
    else process.env.SDK_TEST_DUB_PORT = originalPort;
  });
  const connection = once(server, 'connection');
  const host = await StreamHostProcess.launch({ executablePath: fixture(t), timeoutMs: 5000 });
  t.after(() => host.shutdown());
  const events = [];
  const unsubscribe = host.onEvent(event => events.push(event));
  const [camera] = await host.listCameras();
  assert.deepEqual(camera, { deviceId: 'camera-id', name: 'Camera', isDefault: true });
  await host.createSession({ camera: { deviceId: camera.deviceId } });
  await host.start();
  const sourceStartNs = await host.getClock();
  assert.equal(sourceStartNs, 9007199254740993n);
  assert.deepEqual(await host.getStatus(), { session: 'running', outputs: [] });
  await assert.rejects(host.setSyncOffset(100), { code: 'unsupported_command' });
  await assert.rejects(
    host.addOutput({ outputId: 'en', language: 'en', url: 'rtmp://localhost/live/test-key', delayMs: 1000 }),
    { name: 'StreamHostError', code: 'invalid_url', message: 'publish URL is invalid' },
  );

  const pendingSend = host.sendDubSegment({
    outputId: 'en', seq: 7n, sourceStartNs, sampleRate: 48000, channels: 1, format: 's16le',
    pcm: Uint8Array.of(32, 0, 255, 255),
  });
  const [socket] = await connection;
  const expectedBytes = 72 + 4 + 24 + 2 + 4;
  let received = Buffer.alloc(0);
  for await (const data of socket) {
    received = Buffer.concat([received, data]);
    if (received.length >= expectedBytes) break;
  }
  await pendingSend;
  assert.equal(received.length, expectedBytes);
  assert.equal(received.toString('ascii', 0, 72), 'TLDUB001' + '1'.repeat(64));
  const frame = received.subarray(72);
  assert.equal(frame.readUInt32LE(0), frame.length - 4);
  assert.equal(frame.readUInt16LE(4), 2);
  assert.equal(frame.toString('utf8', 6, 8), 'en');
  assert.equal(frame.readBigUInt64LE(8), 7n);
  assert.equal(frame.readBigUInt64LE(16), sourceStartNs);
  assert.equal(frame.readUInt32LE(24), 48000);
  assert.deepEqual([...frame.subarray(28)], [1, 2, 32, 0, 255, 255]);

  await host.shutdown();
  assert.deepEqual(events, [
    { type: 'session_state', state: 'running' },
    { type: 'process_exited', exitCode: 0, signal: null },
  ]);
  unsubscribe();
  await assert.rejects(host.start(), { code: 'process_unavailable' });
});

test('stream export sets the dubbing offset and exposes video timing and dubbing latency', async t => {
  const host = await StreamHostProcess.launch({ executablePath: fixture(t, 1, true), timeoutMs: 5000 });
  t.after(() => host.shutdown());
  const events = [];
  const unsubscribe = host.onEvent(event => events.push(event));
  t.after(unsubscribe);
  assert.deepEqual(await host.getStatus(), { session: 'running', outputs: [], syncOffsetMs: 0 });
  for (const invalid of [-1001, 1001, 0.5, Infinity, NaN]) {
    await assert.rejects(host.setSyncOffset(invalid), { code: 'invalid_request' });
  }
  await host.setSyncOffset(-125);
  assert.deepEqual(await host.getStatus(), { session: 'running', outputs: [], syncOffsetMs: -125 });
  assert.deepEqual(events, [
    { type: 'video_timing', cameraFrames: 28, captureToArrivalMs: 34,
      arrivalToSlotMs: 22, slotToEncodedMs: 8, correctionMs: 57 },
    { type: 'stats', outputId: 'en', bitrateBps: 1, videoFramesSent: 2,
      videoFramesDropped: 0, audioFramesSent: 5, lateSegments: 0, pushedMs: 0,
      dubLatencyMs: 34, queueMs: 1, queueBytes: 2, reconnects: 0 },
  ]);
  await host.shutdown();
});

test('stream launch rejects an incompatible hello and terminates the process', async t => {
  await assert.rejects(
    StreamHostProcess.launch({ executablePath: fixture(t, 2), timeoutMs: 5000 }),
    error => error instanceof StreamHostError && error.code === 'process_unavailable' &&
      error.message === 'stream host protocol version is unsupported',
  );
});
