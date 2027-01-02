// 실제 자식 프로세스 경계에서 이미지 이벤트 해석과 종료를 검증한다.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const childProcess = require('node:child_process');
const nativeSpawn = childProcess.spawn;
const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'screen-images-')), 'host.js');
// 실행 파일 경계만 Node fixture로 바꿔 Windows에서도 같은 stdin/stdout 계약을 검증한다.
childProcess.spawn = (file, args, options) => nativeSpawn(process.execPath, [script, file, ...args], options);
const { ScreenImageProcess } = require('../platforms/desktop/runtime/screen/desktop/electron/screen-capture-process.js');

fs.writeFileSync(script, `
const [mode, flag, text] = process.argv.slice(2);
const send = event => console.log(JSON.stringify({ event }));
if (mode === 'old') { console.error('usage: screen-capture --root <directory>'); process.exit(2); }
if (mode === 'denied') { send({ type: 'failed', error: { code: 'permission_denied', detail: 'no access' } }); process.exit(1); }
if (mode !== 'silent') {
  send({ type: 'started', engineVersion: '0.6.0', size: { width: 1920, height: 1080 } });
  const format = 'jpegQuality' in JSON.parse(text) ? 'jpeg' : 'png';
  send({ type: 'image', sequence: 0, capturedAt: '9007199254740993', [format]: Buffer.from(flag + text).toString('base64') });
}
if (mode === 'lost') { send({ type: 'failed', error: { code: 'source_ended', detail: 'display removed' } }); process.exitCode = 1; }
else if (mode === 'crash') { process.stdout.write('{"event":{"type":"image","png":"abc'); process.exitCode = 7; }
else process.stdin.resume().on('end', () => { send({ type: 'image', sequence: 1, capturedAt: '1', png: '' }); process.exit(0); });
`);
test.after(() => fs.rmSync(path.dirname(script), { recursive: true, force: true }));

const config = { source: { type: 'display_at', point: { x: 1, y: 2 } }, maxLongEdge: 1920, frameRate: 10, captureCursor: true };
async function launch(mode, extra = {}) {
  const images = [], ends = [], logs = [];
  let firstImage, ended;
  const imaged = new Promise(resolve => { firstImage = resolve; });
  const end = new Promise(resolve => { ended = resolve; });
  const result = await ScreenImageProcess.launch({
    ...config, executablePath: mode, timeoutMs: 5000, ...extra,
    onImage: image => { images.push(image); firstImage(); },
    onEnd: error => { ends.push(error); ended(); },
    onLog: line => logs.push(line),
  });
  return { result, images, ends, logs, imaged, end };
}

test('images arrive decoded with the exact config and stop is silent', async () => {
  const run = await launch('ok');
  assert.equal(run.result.ok, true, JSON.stringify(run.result));
  assert.deepEqual(run.result.value.size, { width: 1920, height: 1080 });
  assert.equal(run.result.value.engineVersion, '0.6.0');
  await run.imaged;
  await run.result.value.stop();
  await run.result.value.stop();
  assert.equal(run.images.length, 1);
  assert.equal(run.images[0].sequence, 0);
  assert.equal(run.images[0].capturedAtNs, 9007199254740993n);
  assert.equal(run.images[0].format, 'png');
  const sent = run.images[0].data.toString();
  assert.ok(sent.startsWith('--images{'), sent);
  assert.deepEqual(JSON.parse(sent.slice('--images'.length)), config);
  assert.deepEqual(run.ends, []);
});

test('a quality makes the images JPEG', async () => {
  const run = await launch('ok', { jpegQuality: 80 });
  await run.imaged;
  await run.result.value.stop();
  assert.equal(run.images[0].format, 'jpeg');
  const sent = run.images[0].data.toString();
  assert.deepEqual(JSON.parse(sent.slice('--images'.length)), { ...config, jpegQuality: 80 });
});

test('an engine failure before the start is the launch error', async () => {
  const { result, ends } = await launch('denied');
  assert.deepEqual(result, { ok: false, error: { code: 'permission_denied', detail: 'no access' } });
  assert.deepEqual(ends, []);
});

test('an engine without the image mode is reported as unsupported', async () => {
  const { result } = await launch('old');
  assert.deepEqual(result, { ok: false, error: { code: 'process_unavailable', detail: 'this engine does not support screen images' } });
});

test('a silent engine is stopped at the timeout', async () => {
  const { result } = await launch('silent', { timeoutMs: 300 });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'process_unavailable');
});

test('a lost display and a crash end the stream once', async () => {
  for (const [mode, code] of [['lost', 'source_ended'], ['crash', 'process_unavailable']]) {
    const run = await launch(mode);
    assert.equal(run.result.ok, true);
    await run.end;
    await run.result.value.stop();
    assert.equal(run.images.length, 1);
    assert.deepEqual(run.ends.map(error => error.code), [code]);
  }
});
