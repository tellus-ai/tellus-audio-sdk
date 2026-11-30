const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { publishRelease } = require('./publish-s3');

function releaseFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tellus-s3-release-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const file of ['desktop', 'web', 'mobile'].map(platform => `tellus-ai-audio-sdk-${platform}-0.3.0.tgz`)) {
    const body = Buffer.from('SDK package archive fixture');
    fs.writeFileSync(path.join(directory, file), body);
    fs.writeFileSync(path.join(directory, `${file}.sha256`), `${createHash('sha256').update(body).digest('hex')}  ${file}\n`);
  }
  return directory;
}

const missingObject = Object.assign(new Error('head-object failed'), {
  stderr: 'An error occurred (403) when calling the HeadObject operation: Forbidden',
});

// A bucket that stores the SHA-256 of each object, like S3 with --checksum-mode ENABLED.
function fakeBucket(objects = {}) {
  const stored = new Map(Object.entries(objects));
  const requests = [];
  const runAws = (args) => {
    requests.push(args);
    const key = args[args.indexOf('--key') + 1];
    if (args[1] === 'head-object') {
      if (!stored.has(key)) throw missingObject;
      return JSON.stringify({ ChecksumSHA256: stored.get(key) });
    }
    if (stored.has(key)) throw Object.assign(new Error('AWS conditional write failed'), { stderr: 'PreconditionFailed' });
    stored.set(key, args[args.indexOf('--checksum-sha256') + 1]);
    return '{}';
  };
  return { stored, requests, runAws, puts: () => requests.filter(args => args[1] === 'put-object') };
}

const digestOf = (directory, file) => createHash('sha256').update(fs.readFileSync(path.join(directory, file))).digest('base64');

test('publishes all verified release files with conditional writes and S3 SHA-256 verification', (t) => {
  const directory = releaseFixture(t);
  const bucket = fakeBucket();
  publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: bucket.runAws });
  assert.equal(bucket.puts().length, 6);
  for (const args of bucket.puts()) {
    assert.equal(args[args.indexOf('--if-none-match') + 1], '*');
    const file = path.basename(args[args.indexOf('--body') + 1]);
    assert.equal(args[args.indexOf('--key') + 1], `dev/audio/sdk/v0.3.0/${file}`);
    assert.equal(args[args.indexOf('--checksum-sha256') + 1], digestOf(directory, file));
  }
});

test('treats a 404 from head-object as a missing object', (t) => {
  const directory = releaseFixture(t);
  const requests = [];
  publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: (args) => {
    requests.push(args);
    if (args[1] === 'head-object') {
      throw Object.assign(new Error('head-object failed'), { stderr: 'An error occurred (404) when calling the HeadObject operation: Not Found' });
    }
    return '{}';
  } });
  assert.equal(requests.filter(args => args[1] === 'put-object').length, 6);
});

test('validates the entire release before uploading any file', (t) => {
  const directory = releaseFixture(t);
  fs.writeFileSync(path.join(directory, 'tellus-ai-audio-sdk-mobile-0.3.0.tgz'), 'corrupt');
  const requests = [];
  assert.throws(() => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: (args) => { requests.push(args); return '{}'; } }), /checksum mismatch/);
  assert.equal(requests.length, 0);
});

test('can retry an interrupted release without overwriting existing files', (t) => {
  const directory = releaseFixture(t);
  const desktop = 'tellus-ai-audio-sdk-desktop-0.3.0.tgz';
  const bucket = fakeBucket({
    [`dev/audio/sdk/v0.3.0/${desktop}`]: digestOf(directory, desktop),
    [`dev/audio/sdk/v0.3.0/${desktop}.sha256`]: digestOf(directory, `${desktop}.sha256`),
  });
  publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: bucket.runAws });
  assert.deepEqual(bucket.puts().map(args => path.basename(args[args.indexOf('--key') + 1])),
    ['web', 'mobile'].flatMap(platform => [`tellus-ai-audio-sdk-${platform}-0.3.0.tgz`, `tellus-ai-audio-sdk-${platform}-0.3.0.tgz.sha256`]));
  assert.equal(bucket.stored.size, 6);
});

test('verifies a complete earlier release without writing', (t) => {
  const directory = releaseFixture(t);
  const bucket = fakeBucket();
  publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: bucket.runAws });
  const again = fakeBucket(Object.fromEntries(bucket.stored));
  publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: again.runAws });
  assert.equal(again.puts().length, 0);
});

test('refuses to replace different bytes under an existing release version', (t) => {
  const directory = releaseFixture(t);
  const keys = fs.readdirSync(directory).map(file => `dev/audio/sdk/v0.3.0/${file}`);
  const bucket = fakeBucket(Object.fromEntries(keys.map(key => [key, 'different-checksum'])));
  assert.throws(() => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: bucket.runAws }),
    (error) => keys.every(key => error.message.includes(key)) && /already exist with different content/.test(error.message)
      && /Nothing was uploaded/.test(error.message) && error.message.includes('s3://private-artifacts/dev/audio/sdk/v0.3.0/'));
  assert.equal(bucket.puts().length, 0);
});

// A re-release whose old checksum files were not deleted must not upload the new archives next to them.
test('uploads nothing when only part of an earlier release was deleted', (t) => {
  const directory = releaseFixture(t);
  const sums = fs.readdirSync(directory).filter(file => file.endsWith('.sha256'));
  const bucket = fakeBucket(Object.fromEntries(sums.map(file => [`dev/audio/sdk/v0.3.0/${file}`, 'old-checksum'])));
  assert.throws(() => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: bucket.runAws }),
    (error) => sums.every(file => error.message.includes(file)) && !error.message.includes('0.3.0.tgz ('));
  assert.equal(bucket.puts().length, 0);
});

test('checks an object written by another run after the first check', (t) => {
  const directory = releaseFixture(t);
  for (const written of ['same', 'different']) {
    const bucket = fakeBucket();
    const desktop = 'dev/audio/sdk/v0.3.0/tellus-ai-audio-sdk-desktop-0.3.0.tgz';
    const runAws = (args) => {
      if (args[1] === 'put-object' && args[args.indexOf('--key') + 1] === desktop && !bucket.stored.has(desktop)) {
        bucket.stored.set(desktop, written === 'same' ? args[args.indexOf('--checksum-sha256') + 1] : 'other-run');
      }
      return bucket.runAws(args);
    };
    const publish = () => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws });
    if (written === 'same') publish();
    else assert.throws(publish, /already exists with different content: dev\/audio\/sdk\/v0\.3\.0\/tellus-ai-audio-sdk-desktop-0\.3\.0\.tgz$/);
  }
});

test('stops on a head-object error other than a missing object', (t) => {
  const directory = releaseFixture(t);
  const requests = [];
  assert.throws(() => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment: 'dev', runAws: (args) => {
    requests.push(args);
    throw Object.assign(new Error('network'), { stderr: 'Could not connect to the endpoint URL' });
  } }), /network/);
  assert.equal(requests.filter(args => args[1] === 'put-object').length, 0);
});

for (const environment of ['dev', 'stg', 'prod']) {
  test(`uploads only to the ${environment} release prefix`, (t) => {
    const directory = releaseFixture(t);
    const bucket = fakeBucket();
    publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment, runAws: bucket.runAws });
    const keys = bucket.requests.map(args => args[args.indexOf('--key') + 1]);
    assert.equal(keys.length, 12);
    assert.ok(keys.every(key => key.startsWith(`${environment}/audio/sdk/v0.3.0/`)));
  });
}

for (const environment of [undefined, '', 'production', '../prod', 'dev/../prod', 'prod/', 'DEV']) {
  test(`rejects invalid environment ${String(environment)} before uploading`, (t) => {
    const directory = releaseFixture(t);
    const calls = [];
    assert.throws(() => publishRelease({ directory, version: '0.3.0', bucket: 'private-artifacts', environment,
      runAws: (args) => { calls.push(args); return '{}'; } }), /AUDIO_ARTIFACTS_ENVIRONMENT/);
    assert.equal(calls.length, 0);
  });
}
