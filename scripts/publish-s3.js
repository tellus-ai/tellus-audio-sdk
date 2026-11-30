#!/usr/bin/env node

const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function runAws(args) {
  return execFileSync('aws', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

// The SHA-256 (base64) S3 stores for an object, or undefined when the object does not exist. Without s3:ListBucket,
// S3 answers 403 instead of 404 for a missing key; a real permission problem still fails at put-object.
function remoteChecksum(execute, bucket, key) {
  let output;
  try {
    output = execute(['s3api', 'head-object', '--bucket', bucket, '--key', key, '--checksum-mode', 'ENABLED', '--output', 'json']);
  } catch (error) {
    if (/\((?:403|404)\)|Not Found|Forbidden/.test(String(error.stderr))) return undefined;
    throw error;
  }
  return JSON.parse(output).ChecksumSHA256 ?? null;
}

function publishRelease({ directory, version, bucket, environment, runAws: execute = runAws }) {
  if (!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)) {
    throw new Error('A stable release version X.Y.Z is required');
  }
  if (!bucket || !directory) throw new Error('AUDIO_ARTIFACTS_S3_BUCKET and release directory are required');
  if (!['dev', 'stg', 'prod'].includes(environment)) {
    throw new Error('AUDIO_ARTIFACTS_ENVIRONMENT must be dev, stg, or prod');
  }
  const files = [];
  for (const filename of ['desktop', 'web', 'mobile'].map(platform => `tellus-ai-audio-sdk-${platform}-${version}.tgz`)) {
    const body = fs.readFileSync(path.join(directory, filename));
    const digest = createHash('sha256').update(body).digest('hex');
    const checksum = fs.readFileSync(path.join(directory, `${filename}.sha256`), 'utf8').trim();
    if (checksum !== `${digest}  ${filename}` && checksum !== `${digest} *${filename}`) {
      throw new Error(`Release checksum mismatch: ${filename}`);
    }
    files.push(filename, `${filename}.sha256`);
  }
  const prefix = `${environment}/audio/sdk/v${version}/`;
  const objects = files.map(filename => {
    const bodyPath = path.join(directory, filename);
    return { bodyPath, key: `${prefix}${filename}`, digest: createHash('sha256').update(fs.readFileSync(bodyPath)).digest('base64') };
  });
  // Check every object before writing any, so a release is never left half replaced.
  const conflicts = [];
  for (const object of objects) {
    object.existing = remoteChecksum(execute, bucket, object.key);
    if (object.existing !== undefined && object.existing !== object.digest) conflicts.push(object);
  }
  if (conflicts.length) {
    throw new Error([
      'Release objects already exist with different content:',
      ...conflicts.map(({ key, existing, digest }) => `  ${key} (existing sha256 ${existing ?? 'none'}, this build ${digest})`),
      `Nothing was uploaded. Release objects are immutable. To publish v${version} again, delete every object under`,
      `s3://${bucket}/${prefix}, run this again, then invalidate /${prefix}* on the download CDN, which caches`,
      'release objects for a year.',
    ].join('\n'));
  }
  let uploaded = 0;
  for (const { bodyPath, key, digest, existing } of objects) {
    if (existing === undefined) {
      try {
        execute([
          's3api', 'put-object', '--bucket', bucket, '--key', key, '--body', bodyPath,
          '--if-none-match', '*', '--checksum-algorithm', 'SHA256', '--checksum-sha256', digest,
          '--content-type', key.endsWith('.sha256') ? 'text/plain' : 'application/gzip',
          '--server-side-encryption', 'AES256', '--output', 'json',
        ]);
        uploaded += 1;
      } catch (error) {
        // Another run wrote the object after the check above.
        if (!String(error.stderr).includes('PreconditionFailed')) throw error;
        if (remoteChecksum(execute, bucket, key) !== digest) {
          throw new Error(`Release object already exists with different content: ${key}`);
        }
      }
    }
    console.log(`Verified release object: s3://${bucket}/${key}`);
  }
  if (uploaded) {
    console.log(`Uploaded ${uploaded} of ${objects.length} objects. If v${version} was published before and deleted, invalidate /${prefix}* on the download CDN.`);
  }
}

if (require.main === module) {
  try {
    publishRelease({
      version: process.argv[2],
      directory: process.argv[3],
      bucket: process.env.AUDIO_ARTIFACTS_S3_BUCKET,
      environment: process.env.AUDIO_ARTIFACTS_ENVIRONMENT,
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { publishRelease };
