import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as audioGain from '../../../../platforms/mobile/runtime/bindings/typescript/audio-gain.js';
import * as clientIdentity from '../../../../platforms/mobile/runtime/bindings/typescript/client-identity.js';

test('mobile gain configuration and opt-in precedence survive native JSON filtering', async () => {
  const { native, create } = fixture();
  const configured = [];
  native.configure = async json => { configured.push(JSON.parse(json)); };
  for (const config of [{}, { micAgc2Enabled: true }, { micGainDb: -6, micAgc2Enabled: true, autoGainControl: { enabled: false, maxGainDb: 8 } }]) await (await create(config)).getStatus();
  assert.deepEqual(configured.map(c => c.micGainDb), [0, 0, -6]);
  assert.ok(configured.every(c => !('speakerGainDb' in c)), 'microphone C ABI rejects system audio gain fields');
  assert.deepEqual(configured.map(c => c.autoGainControl.enabled), [false, true, false]);
  assert.deepEqual(configured[2].autoGainControl, { enabled: false, maxGainDb: 8, maxOutputNoiseLevelDbfs: -50, maxGainChangeDbPerSecond: 3, headroomDb: 6, peakLevelDbfs: -3 });
});

test('mobile runtime gain validates and waits for configuration; lifecycle changes cancel waiting updates', async () => {
  const { native, create } = fixture();
  const applied = [];
  let ready;
  native.configure = () => new Promise(resolve => { ready = resolve; });
  native.setMicGainDb = async db => { applied.push(db); };
  const capture = await create();
  const changing = capture.setMicGainDb(-4);
  assert.deepEqual(applied, []);
  ready();
  await changing;
  for (const db of [NaN, Infinity, -61, 13, null, '3']) await assert.rejects(capture.setMicGainDb(db), /gain.*invalid|invalid.*gain/);
  await assert.rejects(capture.setSpeakerGainDb(0), /speaker_gain_unsupported/);
  assert.deepEqual(applied, [-4]);
  for (const operation of ['pause', 'stop', 'invalidateAuthorization', 'dispose']) {
    const second = await create();
    const pending = second.setMicGainDb(2);
    const rejected = assert.rejects(pending, /capture_disposed|capture_cancelled/);
    await second[operation]();
    ready();
    await rejected;
  }
  await assert.rejects(capture.setSpeakerGainDb(3), /speaker_gain_unsupported/);
  assert.deepEqual(applied, [-4]);
});

test('mobile rejects invalid and unsupported gain settings before native configuration', async () => {
  const { native, create } = fixture();
  let configurations = 0;
  native.configure = async () => { configurations++; };
  for (const config of [{ micGainDb: NaN }, { micGainDb: -61 }, { autoGainControl: { enabled: 1 } }, { autoGainControl: { maxGainDb: 31 } }]) {
    await assert.rejects(create(config), /gain.*invalid|invalid.*gain/);
  }
  await assert.rejects(create({ speakerGainDb: -2 }), /speaker_gain_unsupported/);
  assert.equal(configurations, 0);
});

test('mobile close-talk threshold validates, waits for configuration and rejects on native without the setter', async () => {
  const { native, create } = fixture();
  const applied = [];
  let ready;
  native.configure = () => new Promise(resolve => { ready = resolve; });
  const capture = await create();
  const unsupported = assert.rejects(capture.setCloseTalkThresholdDb(25), /tellus_close_talk_threshold_unsupported/);
  ready();
  await unsupported;
  native.setCloseTalkThresholdDb = async db => { applied.push(db); };
  await capture.setCloseTalkThresholdDb(25);
  assert.deepEqual(applied, [25]);
  for (const db of [61, -1, NaN, Infinity, null, '25']) await assert.rejects(capture.setCloseTalkThresholdDb(db), /invalid_close_talk_threshold_db/);
  assert.deepEqual(applied, [25]);
  const second = await create();
  const pending = second.setCloseTalkThresholdDb(20);
  const cancelled = assert.rejects(pending, /capture_cancelled/);
  await second.pause();
  ready();
  await cancelled;
  assert.deepEqual(applied, [25]);
});

test('mobile applies a configured close-talk threshold through the setter after configure, never in the configure JSON', async () => {
  const { native, create } = fixture();
  const events = [];
  native.configure = async json => { events.push(['configure', JSON.parse(json)]); };
  native.setCloseTalkThresholdDb = async db => { events.push(['setCloseTalkThresholdDb', db]); };
  const capture = await create({ closeTalkThresholdDb: 25 });
  await capture.start(() => {});
  assert.deepEqual(events.map(([name]) => name), ['configure', 'setCloseTalkThresholdDb']);
  assert.equal('closeTalkThresholdDb' in events[0][1], false);
  assert.equal(events[1][1], 25);
  delete native.setCloseTalkThresholdDb;
  await assert.rejects((await create({ closeTalkThresholdDb: 25 })).start(() => {}), /tellus_close_talk_threshold_unsupported/);
  assert.equal(events.filter(([name]) => name === 'setCloseTalkThresholdDb').length, 1);
});

test('mobile status reports the applied close-talk threshold', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, close_talk_threshold_db: 22 });
  assert.equal((await (await create()).getStatus()).closeTalkThresholdDb, 22);
});

test('mobile denoise attenuation limit validates, waits for configuration and rejects on native without its own setter', async () => {
  const { native, create } = fixture();
  const applied = [];
  let ready;
  native.configure = () => new Promise(resolve => { ready = resolve; });
  native.setCloseTalkThresholdDb = async () => {};
  const capture = await create();
  const unsupported = assert.rejects(capture.setDenoiseAttenuationLimitDb(6), /tellus_denoise_attenuation_limit_unsupported/);
  ready();
  await unsupported;
  native.setDenoiseAttenuationLimitDb = async db => { applied.push(db); };
  const waiting = await create();
  const changing = waiting.setDenoiseAttenuationLimitDb(6);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.deepEqual(applied, [], 'the change waits for native configure');
  ready();
  await changing;
  assert.deepEqual(applied, [6]);
  for (const db of [61, -1, NaN, Infinity, null, '6']) await assert.rejects(capture.setDenoiseAttenuationLimitDb(db), /invalid_denoise_attenuation_limit_db/);
  assert.deepEqual(applied, [6]);
  const second = await create();
  const pending = second.setDenoiseAttenuationLimitDb(4);
  const cancelled = assert.rejects(pending, /capture_cancelled/);
  await second.pause();
  ready();
  await cancelled;
  assert.deepEqual(applied, [6]);
});

test('mobile applies a configured denoise attenuation limit after the close-talk threshold, never in the configure JSON', async () => {
  const { native, create } = fixture();
  const events = [];
  native.configure = async json => { events.push(['configure', JSON.parse(json)]); };
  native.setCloseTalkThresholdDb = async db => { events.push(['setCloseTalkThresholdDb', db]); };
  native.setDenoiseAttenuationLimitDb = async db => { events.push(['setDenoiseAttenuationLimitDb', db]); };
  const capture = await create({ closeTalkThresholdDb: 25, denoiseAttenuationLimitDb: 6 });
  await capture.start(() => {});
  assert.deepEqual(events.map(([name]) => name), ['configure', 'setCloseTalkThresholdDb', 'setDenoiseAttenuationLimitDb']);
  assert.equal('closeTalkThresholdDb' in events[0][1], false);
  assert.equal('denoiseAttenuationLimitDb' in events[0][1], false);
  assert.equal(events[2][1], 6);
  delete native.setDenoiseAttenuationLimitDb;
  await assert.rejects((await create({ denoiseAttenuationLimitDb: 6 })).start(() => {}), /tellus_denoise_attenuation_limit_unsupported/);
  assert.equal(events.filter(([name]) => name === 'setDenoiseAttenuationLimitDb').length, 1);
});

test('mobile rejects invalid configured denoise settings before native configuration', async () => {
  const { native, create } = fixture();
  let configurations = 0;
  native.configure = async () => { configurations++; };
  native.setCloseTalkThresholdDb = async () => {};
  native.setDenoiseAttenuationLimitDb = async () => {};
  for (const db of [61, -1, NaN, Infinity, null, '25']) await assert.rejects(create({ closeTalkThresholdDb: db }), /invalid_close_talk_threshold_db/);
  for (const db of [61, -1, NaN, Infinity, null, '6']) await assert.rejects(create({ denoiseAttenuationLimitDb: db }), /invalid_denoise_attenuation_limit_db/);
  assert.equal(configurations, 0);
});

test('mobile status reports the applied denoise attenuation limit, and kits without the settings leave both absent', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, close_talk_threshold_db: 22, denoise_attenuation_limit_db: 6 });
  assert.equal((await (await create()).getStatus()).denoiseAttenuationLimitDb, 6);
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true });
  const old = await (await create()).getStatus();
  assert.equal(old.closeTalkThresholdDb, undefined);
  assert.equal(old.denoiseAttenuationLimitDb, undefined);
});

test('mobile rejects holdInput and releaseInput with tellus_input_hold_unsupported on an old native, and capture_disposed comes first after dispose', async () => {
  const { native, create } = fixture();
  const capture = await create();
  await assert.rejects(capture.holdInput(), /tellus_input_hold_unsupported/);
  await assert.rejects(capture.releaseInput(), /tellus_input_hold_unsupported/);
  native.holdInput = async () => {};
  await assert.rejects(capture.releaseInput(), /tellus_input_hold_unsupported/);
  await capture.dispose();
  delete native.holdInput;
  await assert.rejects(capture.holdInput(), /capture_disposed/);
  await assert.rejects(capture.releaseInput(), /capture_disposed/);
});

test('holdInput and releaseInput reject with the exact tellus_input_hold_unsupported when the Nitro-prefixed old-kit error comes back (sync throw and rejected promise)', async () => {
  const { native, create } = fixture();
  const capture = await create();
  native.holdInput = () => { throw new Error('holdInput: tellus_input_hold_unsupported'); };
  native.releaseInput = async () => { throw new Error('releaseInput: tellus_input_hold_unsupported'); };
  await assert.rejects(capture.holdInput(), error => error.message === 'tellus_input_hold_unsupported');
  await assert.rejects(capture.releaseInput(), error => error.message === 'tellus_input_hold_unsupported');
  native.holdInput = async () => { throw new Error('holdInput: tellus_input_hold_unsupported'); };
  native.releaseInput = () => { throw new Error('releaseInput: tellus_input_hold_unsupported'); };
  await assert.rejects(capture.holdInput(), error => error.message === 'tellus_input_hold_unsupported');
  await assert.rejects(capture.releaseInput(), error => error.message === 'tellus_input_hold_unsupported');
});

test('holdInput and releaseInput pass non-old-kit errors through unchanged', async () => {
  const { native, create } = fixture();
  const capture = await create();
  const disposed = new Error('holdInput: capture_disposed');
  const boom = new Error('boom');
  native.holdInput = () => { throw disposed; };
  native.releaseInput = async () => { throw boom; };
  await assert.rejects(capture.holdInput(), error => error === disposed);
  await assert.rejects(capture.releaseInput(), error => error === boom);
});

test('setCloseTalkThresholdDb and setDenoiseAttenuationLimitDb reject with their exact unsupported codes when the Nitro-prefixed old-kit error comes back (sync throw and rejected promise)', async () => {
  const { native, create } = fixture();
  const capture = await create();
  native.setCloseTalkThresholdDb = () => { throw new Error('setCloseTalkThresholdDb: tellus_close_talk_threshold_unsupported'); };
  native.setDenoiseAttenuationLimitDb = async () => { throw new Error('setDenoiseAttenuationLimitDb: tellus_denoise_attenuation_limit_unsupported'); };
  await assert.rejects(capture.setCloseTalkThresholdDb(25), error => error.message === 'tellus_close_talk_threshold_unsupported');
  await assert.rejects(capture.setDenoiseAttenuationLimitDb(6), error => error.message === 'tellus_denoise_attenuation_limit_unsupported');
  native.setCloseTalkThresholdDb = async () => { throw new Error('setCloseTalkThresholdDb: tellus_close_talk_threshold_unsupported'); };
  native.setDenoiseAttenuationLimitDb = () => { throw new Error('setDenoiseAttenuationLimitDb: tellus_denoise_attenuation_limit_unsupported'); };
  await assert.rejects(capture.setCloseTalkThresholdDb(25), error => error.message === 'tellus_close_talk_threshold_unsupported');
  await assert.rejects(capture.setDenoiseAttenuationLimitDb(6), error => error.message === 'tellus_denoise_attenuation_limit_unsupported');
});

test('a configured close-talk threshold or denoise attenuation limit that hits the Nitro-prefixed old-kit error rejects start, which waits for configuration, with the exact unsupported code (sync throw and rejected promise)', async () => {
  const { native, create } = fixture();
  native.setCloseTalkThresholdDb = () => { throw new Error('setCloseTalkThresholdDb: tellus_close_talk_threshold_unsupported'); };
  native.setDenoiseAttenuationLimitDb = async () => { throw new Error('setDenoiseAttenuationLimitDb: tellus_denoise_attenuation_limit_unsupported'); };
  await assert.rejects((await create({ closeTalkThresholdDb: 25 })).start(() => {}), error => error.message === 'tellus_close_talk_threshold_unsupported');
  await assert.rejects((await create({ denoiseAttenuationLimitDb: 6 })).start(() => {}), error => error.message === 'tellus_denoise_attenuation_limit_unsupported');
  native.setCloseTalkThresholdDb = async () => { throw new Error('setCloseTalkThresholdDb: tellus_close_talk_threshold_unsupported'); };
  native.setDenoiseAttenuationLimitDb = () => { throw new Error('setDenoiseAttenuationLimitDb: tellus_denoise_attenuation_limit_unsupported'); };
  await assert.rejects((await create({ closeTalkThresholdDb: 25 })).start(() => {}), error => error.message === 'tellus_close_talk_threshold_unsupported');
  await assert.rejects((await create({ denoiseAttenuationLimitDb: 6 })).start(() => {}), error => error.message === 'tellus_denoise_attenuation_limit_unsupported');
});

test('setCloseTalkThresholdDb and setDenoiseAttenuationLimitDb pass non-old-kit errors through unchanged (sync throw and rejected promise)', async () => {
  const { native, create } = fixture();
  const capture = await create();
  const disposed = new Error('setCloseTalkThresholdDb: capture_disposed');
  const boom = new Error('boom');
  native.setCloseTalkThresholdDb = () => { throw disposed; };
  native.setDenoiseAttenuationLimitDb = async () => { throw boom; };
  await assert.rejects(capture.setCloseTalkThresholdDb(25), error => error === disposed);
  await assert.rejects(capture.setDenoiseAttenuationLimitDb(6), error => error === boom);
  native.setCloseTalkThresholdDb = async () => { throw boom; };
  native.setDenoiseAttenuationLimitDb = () => { throw disposed; };
  await assert.rejects(capture.setCloseTalkThresholdDb(25), error => error === boom);
  await assert.rejects(capture.setDenoiseAttenuationLimitDb(6), error => error === disposed);
});

test('mobile forwards holdInput and releaseInput to native once each, in call order, after the initial configure', async () => {
  const { native, create } = fixture();
  let configured;
  const calls = [];
  native.configure = () => new Promise(resolve => { configured = resolve; });
  native.holdInput = async () => { calls.push('hold'); };
  native.releaseInput = async () => { calls.push('release'); };
  const capture = await create();
  const pending = [capture.holdInput(), capture.releaseInput()];
  for (let index = 0; index < 20; index++) await Promise.resolve();
  assert.deepEqual(calls, []);
  configured();
  await Promise.all(pending);
  assert.deepEqual(calls, ['hold', 'release']);
});

test('mobile holdInput and releaseInput waiting for the initial configure are not cancelled by a later start, pause, resume, reset or stop and apply in call order', async () => {
  for (const interrupt of ['start', 'pause', 'resume', 'reset', 'stop']) {
    const { native, create } = fixture();
    let configured;
    const calls = [];
    native.configure = () => new Promise(resolve => { configured = resolve; });
    native.holdInput = async () => { calls.push('hold'); };
    native.releaseInput = async () => { calls.push('release'); };
    const capture = await create();
    const pending = [capture.holdInput(), capture.releaseInput(), capture.holdInput()];
    const control = interrupt === 'start' ? capture.start(() => {}) : capture[interrupt]();
    configured();
    await Promise.all([...pending, control]);
    assert.deepEqual(calls, ['hold', 'release', 'hold'], interrupt);
  }
});

test('mobile holdInput and releaseInput waiting for the initial configure reject with capture_disposed when disposed meanwhile and never reach native', async () => {
  const { native, create } = fixture();
  let configured;
  const calls = [];
  native.configure = () => new Promise(resolve => { configured = resolve; });
  native.holdInput = async () => { calls.push('hold'); };
  native.releaseInput = async () => { calls.push('release'); };
  const capture = await create();
  const pending = [capture.holdInput(), capture.releaseInput()];
  const disposing = capture.dispose();
  configured();
  for (const control of pending) await assert.rejects(control, /capture_disposed/);
  await disposing;
  assert.deepEqual(calls, []);
});

test('mobile releaseInput completing does not revive a later pause or invalidate', async () => {
  for (const interrupt of ['pause', 'invalidateAuthorization']) {
    const { native, create, emit } = fixture();
    const capture = await create();
    let received = 0, complete;
    native.holdInput = async () => {};
    await capture.start(() => { ++received; });
    await capture.holdInput();
    native.releaseInput = () => new Promise(resolve => { complete = resolve; });
    const releasing = capture.releaseInput();
    await new Promise(setImmediate);
    await capture[interrupt]();
    complete();
    await releasing;
    native.authorized = true;
    emit();
    assert.equal(received, 0, interrupt);
  }
});

test('mobile keeps delivering chunks while a release on a non-held session waits for native', async () => {
  const { native, create, emit } = fixture();
  const capture = await create();
  let received = 0, complete;
  await capture.start(() => { ++received; });
  native.releaseInput = () => new Promise(resolve => { complete = resolve; });
  const releasing = capture.releaseInput();
  await new Promise(setImmediate);
  emit();
  complete();
  await releasing;
  emit();
  assert.equal(received, 2);
});

test('mobile releaseInput does not cancel an earlier-requested setting change that is still waiting for the initial configure', async () => {
  const { native, create } = fixture();
  let configured;
  const gains = [];
  native.configure = () => new Promise(resolve => { configured = resolve; });
  native.releaseInput = async () => {};
  native.setMicGainDb = async db => { gains.push(db); };
  const capture = await create();
  const pending = [capture.releaseInput(), capture.setMicGainDb(3)];
  configured();
  await Promise.all(pending);
  assert.deepEqual(gains, [3]);
});

test('mobile status reports inputHeld only when the native status JSON has a boolean input_held, otherwise leaves it absent', async () => {
  const { native, create } = fixture();
  const capture = await create();
  // Old kits omit the key and a not-yet-configured session reports null: neither may default to false.
  for (const [json, expected] of [[{ input_held: true }, true], [{ input_held: false }, false], [{ input_held: null }, undefined], [{}, undefined]]) {
    native.getStatus = async () => JSON.stringify({ lifecycle: 'running', denoise_enabled: true, ...json });
    const status = await capture.getStatus();
    assert.equal(status.inputHeld, expected, JSON.stringify(json));
    assert.equal('inputHeld' in status, expected !== undefined, JSON.stringify(json));
  }
});

// The four close_talk tuning values: public setter, native method, old-kit errors, validation messages.
const tuning = [
  { setter: 'setCloseTalkHoldMs', key: 'closeTalkHoldMs', unsupported: 'tellus_close_talk_hold_unsupported', valid: 300,
    invalid: [NaN, Infinity, -1, 2001, null, '250'], message: 'invalid_close_talk_hold_ms: expected a finite value within 0..=2000' },
  { setter: 'setCloseTalkKeepGapDb', key: 'closeTalkKeepGapDb', unsupported: 'tellus_close_talk_keep_gap_unsupported', valid: 6,
    invalid: [NaN, Infinity, -1, 21, null, '4'], message: 'invalid_close_talk_keep_gap_db: expected a finite value within 0..=20' },
  { setter: 'setCloseTalkLevelMarginDb', key: 'closeTalkLevelMarginDb', unsupported: 'tellus_close_talk_level_margin_unsupported', valid: 3,
    invalid: [NaN, Infinity, -1, 21, null, '2'], message: 'invalid_close_talk_level_margin_db: expected a finite value within 0..=20' },
  { setter: 'setCloseTalkLevelMinDbfs', key: 'closeTalkLevelMinDbfs', unsupported: 'tellus_close_talk_level_min_unsupported', valid: -32,
    invalid: [NaN, Infinity, -101, 1, null, undefined, '-20'], message: 'invalid_close_talk_level_min_dbfs: expected a finite value within -100..=0' },
  { setter: 'setCloseTalkLearnedLevelDbfs', key: 'closeTalkLearnedLevelDbfs', unsupported: 'tellus_close_talk_learned_level_unsupported', valid: -40,
    invalid: [NaN, Infinity, -101, 1, undefined, '-40'], message: 'invalid_close_talk_learned_level_dbfs: expected a finite value within -100..=0 or null' },
  { setter: 'setGeneralDenoiseAttenuationLimitDb', key: 'generalDenoiseAttenuationLimitDb', unsupported: 'tellus_general_denoise_attenuation_limit_unsupported', valid: 6,
    invalid: [NaN, Infinity, -1, 61, undefined, '6'], message: 'invalid_general_denoise_attenuation_limit_db: expected a finite value within 0..=60 or null' },
];

for (const { setter, key, unsupported, valid, invalid, message } of tuning) {
  test(`${setter} validates, waits for ready, reaches native, and rejects old kits, invalid values, and dispose`, async () => {
    const { native, create } = fixture();
    const capture = await create();
    await assert.rejects(capture[setter](valid), new RegExp(unsupported));
    let configured;
    const applied = [];
    native.configure = () => new Promise(resolve => { configured = resolve; });
    native[setter] = async value => { applied.push(value); };
    const pending = await create();
    const change = pending[setter](valid);
    for (let index = 0; index < 20; index++) await Promise.resolve();
    assert.deepEqual(applied, []);
    configured();
    await change;
    assert.deepEqual(applied, [valid]);
    for (const value of invalid) await assert.rejects(pending[setter](value), error => error.message === message, String(value));
    assert.deepEqual(applied, [valid]);
    native[setter] = () => { throw new Error(`${setter}: ${unsupported}`); };
    await assert.rejects(pending[setter](valid), error => error.message === unsupported);
    native[setter] = async () => { throw new Error(`${setter}: ${unsupported}`); };
    await assert.rejects(pending[setter](valid), error => error.message === unsupported);
    const boom = new Error('boom');
    native[setter] = async () => { throw boom; };
    await assert.rejects(pending[setter](valid), error => error === boom);
    await pending.dispose();
    await assert.rejects(pending[setter](valid), /capture_disposed/);
  });

  test(`${key} initial config is applied through the setter after configure (not in the configure JSON) and start rejects on old kits`, async () => {
    const { native, create } = fixture();
    const events = [];
    native.configure = async json => { events.push(['configure', JSON.parse(json)]); };
    native[setter] = async value => { events.push([setter, value]); };
    const capture = await create({ [key]: valid });
    await capture.start(() => {});
    assert.deepEqual(events.map(([name]) => name), ['configure', setter]);
    assert.equal(key in events[0][1], false);
    assert.equal(events[1][1], valid);
    delete native[setter];
    await assert.rejects((await create({ [key]: valid })).start(() => {}), new RegExp(unsupported));
    let configurations = 0;
    native.configure = async () => { configurations++; };
    for (const value of invalid.filter(value => value !== undefined)) await assert.rejects(create({ [key]: value }), error => error.message === message, String(value));
    assert.equal(configurations, 0);
  });
}

test('closeTalkLevelMinDbfs default (-20) config never calls the setter, so old kits still start', async () => {
  const { native, create } = fixture();
  const applied = [];
  native.setCloseTalkLevelMinDbfs = async value => { applied.push(value); };
  await (await create({ closeTalkLevelMinDbfs: -20 })).start(() => {});
  assert.deepEqual(applied, []);
  delete native.setCloseTalkLevelMinDbfs;
  await (await create({ closeTalkLevelMinDbfs: -20 })).start(() => {});
});

test('setCloseTalkLearnedLevelDbfs(null) reaches native as null, old kits reject, and an initial null never calls the setter', async () => {
  const { native, create } = fixture();
  const applied = [];
  native.setCloseTalkLearnedLevelDbfs = async value => { applied.push(value); };
  const capture = await create({ closeTalkLearnedLevelDbfs: null });
  await capture.setCloseTalkLearnedLevelDbfs(null);
  await capture.setCloseTalkLearnedLevelDbfs(-100);
  await capture.setCloseTalkLearnedLevelDbfs(0);
  assert.deepEqual(applied, [null, -100, 0]);
  delete native.setCloseTalkLearnedLevelDbfs;
  await (await create({ closeTalkLearnedLevelDbfs: null })).start(() => {});
  await assert.rejects(capture.setCloseTalkLearnedLevelDbfs(null), /tellus_close_talk_learned_level_unsupported/);
});

test('setGeneralDenoiseAttenuationLimitDb(null) reaches native as null, old kits reject, and an initial null never calls the setter', async () => {
  const { native, create } = fixture();
  const applied = [];
  native.setGeneralDenoiseAttenuationLimitDb = async value => { applied.push(value); };
  const capture = await create({ generalDenoiseAttenuationLimitDb: null });
  await capture.setGeneralDenoiseAttenuationLimitDb(null);
  await capture.setGeneralDenoiseAttenuationLimitDb(0);
  await capture.setGeneralDenoiseAttenuationLimitDb(60);
  assert.deepEqual(applied, [null, 0, 60]);
  delete native.setGeneralDenoiseAttenuationLimitDb;
  await (await create({ generalDenoiseAttenuationLimitDb: null })).start(() => {});
  await assert.rejects(capture.setGeneralDenoiseAttenuationLimitDb(null), /tellus_general_denoise_attenuation_limit_unsupported/);
});

test('status reports the general denoise attenuation limit, null when unlimited, and undefined on old status JSON', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, general_denoise_attenuation_limit_db: 9 });
  assert.equal((await (await create()).getStatus()).generalDenoiseAttenuationLimitDb, 9);
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, general_denoise_attenuation_limit_db: null });
  assert.equal((await (await create()).getStatus()).generalDenoiseAttenuationLimitDb, null);
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true });
  assert.equal((await (await create()).getStatus()).generalDenoiseAttenuationLimitDb, undefined);
});

test('status reports the close_talk tuning values and learned level, and old status JSON leaves them undefined', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, close_talk_hold_ms: 300,
    close_talk_keep_gap_db: 5, close_talk_level_margin_db: 3, close_talk_level_min_dbfs: -32, close_talk_learned_level_dbfs: -42.5, close_talk_level_learned: true });
  const status = await (await create()).getStatus();
  assert.equal(status.closeTalkHoldMs, 300);
  assert.equal(status.closeTalkKeepGapDb, 5);
  assert.equal(status.closeTalkLevelMarginDb, 3);
  assert.equal(status.closeTalkLevelMinDbfs, -32);
  assert.equal(status.closeTalkLearnedLevelDbfs, -42.5);
  assert.equal(status.closeTalkLevelLearned, true);
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true, close_talk_learned_level_dbfs: null, close_talk_level_learned: false });
  const empty = await (await create()).getStatus();
  assert.equal(empty.closeTalkLearnedLevelDbfs, null);
  assert.equal(empty.closeTalkLevelLearned, false);
  native.getStatus = async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true });
  const old = await (await create()).getStatus();
  assert.equal(old.closeTalkHoldMs, undefined);
  assert.equal(old.closeTalkLearnedLevelDbfs, undefined);
  assert.equal(old.closeTalkLevelLearned, undefined);
});

test('chunks map close_talk_gate to closeTalkGate and are null when absent', async () => {
  const { native, create } = fixture();
  const capture = await create();
  const chunks = [];
  await capture.start((error, chunk) => { if (chunk) chunks.push(chunk); });
  const send = extra => native.callback(new Uint8Array([1]).buffer, JSON.stringify({ codec: 'opus', sample_rate: 16000,
    sample: 0, sample_count: 320, valid_sample_count: 320, timestamp: 0, rms: 0, ...extra }), native.epoch, 1n);
  send({ close_talk_gate: { open: true, open_ratio: 0.5, lsnr_db: 31.5, level_dbfs: -30, learned_level_dbfs: -35 } });
  send({ close_talk_gate: { open: false, open_ratio: 0, lsnr_db: null, level_dbfs: null, learned_level_dbfs: null } });
  send({});
  assert.deepEqual(JSON.parse(JSON.stringify(chunks[0].closeTalkGate)), { open: true, openRatio: 0.5, lsnrDb: 31.5, levelDbfs: -30, learnedLevelDbfs: -35 });
  assert.deepEqual(JSON.parse(JSON.stringify(chunks[1].closeTalkGate)), { open: false, openRatio: 0, lsnrDb: null, levelDbfs: null, learnedLevelDbfs: null });
  assert.equal(chunks[2].closeTalkGate, null);
});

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

test('mobile identifies itself once when the socket opens, without authorization', async () => {
  const { create, identifyClient } = fixture();
  const connection = socket(0);
  identifyClient(connection, {
    appName: 'Notes', appVersion: '1.0.0', deviceId: 'device-1',
    endUser: { subject: 'user-1', displayName: 'Kim' }, capture: await create(),
  });
  assert.deepEqual(connection.sent, []);
  connection.open();
  connection.open();
  const { nativeEngineVersion } = JSON.parse(fs.readFileSync(new URL('../../../../release-assets.json', import.meta.url), 'utf8'));
  assert.deepEqual(connection.sent, [{
    type: 'client.identify',
    version: 1,
    device: { device_id: 'device-1', os: 'ios', arch: 'aarch64', app_name: 'Notes', app_version: '1.0.0' },
    end_user: { subject: 'user-1', display_name: 'Kim' },
    engine: { version: nativeEngineVersion, features: ['denoise', 'vad', 'aec'] },
  }]);
});

test('an Android app without the engine sends only its OS, at once', () => {
  const { identifyClient } = fixture(undefined, 'android');
  const connection = socket(1);
  identifyClient(connection);
  assert.deepEqual(connection.sent, [{ type: 'client.identify', version: 1, device: { os: 'android' } }]);
});

test('mobile engine features follow the configuration, the denoise toggle and a failed denoise model', async () => {
  const { native, create } = fixture();
  native.setDenoiseEnabled = async () => {};
  const off = await create({ denoiseEnabled: false, echoCancellationEnabled: false });
  assert.deepEqual(off.getEngineFeatures(), ['vad']);
  await off.setDenoiseEnabled(true);
  assert.deepEqual(off.getEngineFeatures(), ['denoise', 'vad']);

  const failed = await create();
  native.loadModelFile = async path => { if (path === 'denoise.temc') throw new Error('model_load_failed'); };
  native.getStatus = async () => JSON.stringify({ lifecycle: 'stopped', denoise_load_failed: true });
  await failed.applyModelKeys((await failed.createModelKeyRequests()).map(({ modelId, keyId }) => ({ modelId, keyId, wrappedKey: 'A'.repeat(107) })));
  assert.deepEqual(failed.getEngineFeatures(), ['vad', 'aec']);
});

// Nitro uses only a JS boundary double; the real public wrapper runs.
function fixture(assets = ['denoise.temc', 'vad.temc'], os = 'ios') {
  const status = () => JSON.stringify({ state: 'authorized', remaining_ms: 1000 });
  const warnings = [];
  const native = {
    epoch: 1n, authorized: true, inspected: [], loaded: [], acknowledged: 0,
    configure: async () => {},
    configureAudioDevices: async (mic, playback, route) => { native.selection = { mic, playback, route }; },
    getStatus: async () => JSON.stringify({ lifecycle: 'idle', denoise_enabled: true }),
    getAudioDeviceStatus: async () => JSON.stringify(native.devices),
    devices: [{ source: 'microphone', code: 'pending' }],
    listAudioDevices: async source => JSON.stringify({ status: { source, code: 'ready' }, devices: [{ id: 'input-2', label: 'USB' }] }),
    createModelKeyRequest: async () => JSON.stringify({ public_key: '0'.repeat(64) }),
    inspectModelFile: async path => {
      native.inspected.push(path);
      return JSON.stringify({ model_id: path.replace('.temc', ''), key_id: 'test' });
    },
    applyModelKey: async () => {}, loadModelFile: async path => { native.loaded.push(path); },
    applyAuthorization: async () => { native.authorized = true; return status(); },
    getAuthorizationStatus: async () => status(),
    invalidateAuthorization: () => { native.authorized = false; ++native.epoch; },
    start: async (callback, onError) => { native.callback = callback; native.onError = onError; },
    resume: async () => {}, pause: async () => {}, reset: async () => { ++native.epoch; },
    stop: async () => {}, close: async () => {}, dispose: () => {},
    setRecordingNotification: async (title, contentText, pauseAction, resumeAction, onAction) => { native.notification = onAction; },
    canDeliver: epoch => native.authorized && epoch === native.epoch,
    acknowledgeChunk: () => { ++native.acknowledged; },
  };
  const source = fs.readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, Uint8Array, Map, Set, Error, console: { warn: (...args) => warnings.push(args) },
    require: name => {
      if (name === './speech-detector.js') return {};
      if (name === '../../../bindings/typescript/audio-gain.js') return audioGain;
      if (name === '../../../bindings/typescript/authorization/realtime.js') return { attachEngineAuthorization: () => {} };
      if (name === '../../../bindings/typescript/client-identity.js') return clientIdentity;
      if (name === 'react-native') return { Platform: { OS: os } };
      assert.equal(name, 'react-native-nitro-modules'); return { NitroModules: { createHybridObject: () => native } };
    } });
  const create = async (config = {}) => (await module.exports.AudioEngine.init(config, assets ? { encryptedModels: assets } : undefined)).createCapture();
  const emit = () => native.callback(new Uint8Array([1]).buffer, JSON.stringify({ codec: 'opus', sample_rate: 16000,
    sample: 0, sample_count: 320, valid_sample_count: 320, timestamp: 0, rms: 0 }), native.epoch, 1n);
  return { native, create, emit, warnings, list: module.exports.listAudioDevices, identifyClient: module.exports.identifyClient };
}

test('모바일 선택값은 OS adapter에만 전달하고 Rust 처리 설정에는 넣지 않는다', async () => {
  const { native, create } = fixture();
  let processing;
  native.configure = async json => { processing = JSON.parse(json); };
  const capture = await create({ micDeviceId: 'input-2', playbackDeviceId: 'output-3' });
  await capture.start(() => {});
  assert.deepEqual(native.selection, { mic: 'input-2', playback: 'output-3', route: '' });
  assert.equal(processing.micDeviceId, undefined);
  assert.equal(processing.playbackDeviceId, undefined);
});

test('명시한 빈 ID와 모바일 시스템 오디오 선택을 시작 전에 거부한다', async () => {
  const { create } = fixture();
  for (const value of ['', ' ', '\t\n', 'input-2\0other']) for (const key of ['micDeviceId', 'playbackDeviceId']) {
    await assert.rejects(create({ [key]: value }), /invalid_audio_device_id/);
  }
  await assert.rejects(create({ systemAudioDeviceId: 'output-3' }), error => error.deviceStatus.source === 'system_audio' && error.deviceStatus.code === 'unsupported');
});

test('구형 native는 명시한 장치 선택을 무시하지 않고 지원 오류를 반환한다', async () => {
  const { native, create } = fixture();
  delete native.configureAudioDevices;
  const capture = await create({ micDeviceId: 'input-2' });
  await assert.rejects(capture.start(() => {}), error => error.deviceStatus.source === 'microphone' && error.deviceStatus.code === 'unsupported');
  const defaults = await create();
  await defaults.start(() => {});
});

test('선택 구성 실패 이후에도 core 상태와 구조화된 장치 상태를 읽는다', async () => {
  const { native, create } = fixture();
  native.devices = [{ source: 'playback', code: 'unsupported', requestedDeviceId: 'output-3' }];
  native.configureAudioDevices = async () => { throw new Error('platform_selection_rejected'); };
  const capture = await create({ playbackDeviceId: 'output-3' });
  await assert.rejects(capture.start(() => {}), error => error.deviceStatus.code === 'unsupported');
  const status = await capture.getStatus();
  assert.equal(status.state, 'idle');
  assert.deepEqual(JSON.parse(JSON.stringify(status.deviceStatus)), native.devices);
});

test('native가 보고한 전달 레이트는 장치 상태에 그대로 전달한다', async () => {
  const { native, create } = fixture();
  native.devices = [{ source: 'microphone', code: 'ready', actualDeviceId: '7', nativeSampleRateHz: 44100 }];
  const capture = await create();
  const status = await capture.getStatus();
  assert.deepEqual(JSON.parse(JSON.stringify(status.deviceStatus)), native.devices);
});

test('시작과 재생 오류는 문자열 해석 없이 native의 장치 상태를 첨부한다', async () => {
  for (const operation of ['start', 'resume', 'playback', 'playbackEncoded']) {
    const { native, create } = fixture();
    const capture = await create({ micDeviceId: 'input-2' });
    native.devices = [{ source: operation.startsWith('playback') ? 'playback' : 'microphone', code: 'route_mismatch', requestedDeviceId: 'input-2', actualDeviceId: 'input-1' }];
    native[operation] = async () => { throw new Error('OS failed without a device token'); };
    const args = operation === 'start' ? [() => {}] : operation === 'playback' ? [new Float32Array(320), 16000]
      : operation === 'playbackEncoded' ? [new Uint8Array([1]).buffer] : [];
    await assert.rejects(capture[operation](...args), error => error.message === 'OS failed without a device token' && error.deviceStatus.code === 'route_mismatch');
  }
});

test('출력 선택 불일치는 중단에 따른 마이크 unavailable보다 우선하며 원래 오류를 보존한다', async () => {
  for (const operation of ['configureAudioDevices', 'start', 'resume', 'playback', 'playbackEncoded', 'callback']) {
    const { native, create } = fixture();
    native.devices = [{ source: 'microphone', code: 'unavailable', requestedDeviceId: 'input-2' },
      { source: 'playback', code: 'route_mismatch', requestedDeviceId: 'output-3', actualDeviceId: 'output-1' }];
    const original = new Error('OS output route failed');
    if (operation !== 'callback') native[operation] = async () => { throw original; };
    const capture = await create({ micDeviceId: 'input-2', playbackDeviceId: 'output-3' });
    if (operation === 'callback') {
      let report;
      await capture.start(error => { report = error; });
      native.onError(original.message);
      await new Promise(setImmediate);
      assert.equal(report.message, original.message);
      assert.equal(report.deviceStatus.source, 'playback');
      assert.equal(report.deviceStatus.code, 'route_mismatch');
    } else {
      const method = operation === 'configureAudioDevices' ? 'start' : operation;
      const args = method === 'start' ? [() => {}] : method === 'playback' ? [new Float32Array(320), 16000]
        : method === 'playbackEncoded' ? [new Uint8Array([1]).buffer] : [];
      await assert.rejects(capture[method](...args), error => error === original && error.deviceStatus.source === 'playback' && error.deviceStatus.code === 'route_mismatch');
    }
  }
});

test('새 입력 권한 거부는 이전 재생 실패를 가리지 않고 현재 입력 오류로 전달한다', async () => {
  for (const operation of ['start', 'resume']) {
    const { native, create } = fixture();
    native.devices = [{ source: 'playback', code: 'route_mismatch', requestedDeviceId: 'output-3' },
      { source: 'microphone', code: 'permission_denied', requestedDeviceId: 'input-2' }];
    const original = new Error('New microphone permission failed');
    native[operation] = async () => { throw original; };
    const capture = await create({ micDeviceId: 'input-2' });
    await assert.rejects(capture[operation](() => {}), error => error === original && error.deviceStatus.source === 'microphone' && error.deviceStatus.code === 'permission_denied');
  }
});

test('OS 오류 callback에도 native 장치 상태를 제공한다', async () => {
  const { native, create } = fixture();
  const capture = await create({ micDeviceId: 'input-2' });
  const reported = new Promise(resolve => capture.start(resolve));
  await new Promise(setImmediate);
  native.devices = [{ source: 'microphone', code: 'unavailable', requestedDeviceId: 'input-2' }];
  native.onError('capture_route_changed');
  assert.equal((await reported).deviceStatus.code, 'unavailable');
});

test('장치 상태 조회를 기다린 오류 callback은 이후 제어 작업 뒤 전달하지 않는다', async () => {
  for (const interrupt of ['pause', 'stop', 'invalidateAuthorization', 'dispose']) {
    const { native, create } = fixture();
    const capture = await create();
    let complete, reported = 0;
    await capture.start(() => { ++reported; });
    native.getAudioDeviceStatus = () => new Promise(resolve => { complete = resolve; });
    native.onError('capture_route_changed');
    await capture[interrupt]();
    complete(JSON.stringify([{ source: 'microphone', code: 'unavailable' }]));
    await new Promise(setImmediate);
    assert.equal(reported, 0);
  }
});

test('장치 조회는 구조화된 목록을 반환하고 임시 native 세션을 정리한다', async () => {
  const { native, list } = fixture();
  let closed = 0, disposed = 0;
  native.close = async () => { ++closed; };
  native.dispose = () => { ++disposed; };
  const result = await list('microphone');
  assert.equal(result.status.code, 'ready');
  assert.deepEqual(JSON.parse(JSON.stringify(result.devices)), [{ id: 'input-2', label: 'USB' }]);
  assert.equal(closed, 1);
  assert.equal(disposed, 1);
  native.listAudioDevices = async () => { throw new Error('list failure'); };
  await assert.rejects(list('microphone'), /list failure/);
  assert.equal(closed, 2);
  assert.equal(disposed, 2);
});

test('재승인된 capture는 기존 모델과 callback을 재사용한다', async () => {
  const { native, create, emit } = fixture();
  const capture = await create();
  const requests = await capture.createModelKeyRequests();
  await capture.applyModelKeys(requests.map(({ modelId, keyId }) => ({ modelId, keyId, wrappedKey: 'A'.repeat(107) })));
  const received = [];
  await capture.start((error, chunk) => { assert.equal(error, null); received.push(chunk); });
  emit();
  capture.invalidateAuthorization();
  emit();
  await capture.applyAuthorization('permit');
  assert.equal((await capture.createModelKeyRequests()).length, 0);
  await capture.resume();
  emit();
  assert.equal(native.inspected.length, 2);
  assert.equal(native.loaded.length, 2);
  assert.equal(received.length, 2);
  assert.equal(native.acknowledged, 3);
});

test('동일 asset 목록의 모델 중복은 거부한다', async () => {
  const { create } = fixture(['denoise.temc', 'denoise.temc']);
  await assert.rejects((await create()).createModelKeyRequests(), /duplicate_encrypted_model/);
});

test('runtime denoise 전환에 필요한 denoise 모델과 VAD 모델 구성을 검증한다', async () => {
  for (const assets of [['denoise.temc'], ['vad.temc']]) {
    const { create } = fixture(assets);
    await assert.rejects((await create()).createModelKeyRequests(), /encrypted_model_binding_invalid/);
  }
});

test('SDK 기본 asset은 모드와 출력 레이트와 무관하게 Denoise 모델과 VAD 모델만 고른다', async () => {
  for (const [config, expected] of [
    [{}, ['denoise', 'vad']],
    [{ processing: { sampleRate: 48000 }, vadEnabled: false }, ['denoise']],
    [{ denoiseMode: 'general' }, ['denoise', 'vad']],
    [{ denoiseMode: 'close_talk', processing: { sampleRate: 48000 }, vadEnabled: false }, ['denoise']],
  ]) {
    const { native, create } = fixture(null);
    const requests = await (await create(config)).createModelKeyRequests();
    assert.deepEqual(native.inspected, expected.map(model => `${model}.temc`), JSON.stringify(config));
    assert.deepEqual(Array.from(requests, request => request.modelId), expected);
  }
});

test('denoiseMode는 정규화한 값으로 native 설정에 전달하고 모르는 값은 init에서 거부한다', async () => {
  for (const [denoiseMode, expected] of [[undefined, 'close_talk'], [' General ', 'general'], ['CLOSE_TALK', 'close_talk']]) {
    const { native, create } = fixture(null);
    let processing;
    native.configure = async json => { processing = JSON.parse(json); };
    await (await create({ denoiseMode })).getStatus();
    assert.equal(processing.denoiseMode, expected);
    assert.equal('denoiseModel' in processing, false);
  }
  const { create } = fixture(null);
  for (const denoiseMode of ['rnnoise', '', 'close-talk', 'denoise', 3]) await assert.rejects(create({ denoiseMode }), /invalid_denoise_mode/);
});

test('상태는 적용 중인 모드와 Denoise 모델 로드 실패를 native 보고 그대로 전달한다', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'stopped', denoise_enabled: false, denoise_load_failed: true, denoise_mode: 'general' });
  const status = await (await create({ denoiseMode: 'general' })).getStatus();
  assert.deepEqual([status.denoiseEnabled, status.denoiseMode, status.denoiseLoadFailed], [false, 'general', true]);
});

// Receives keys for both models and proceeds through applyModelKeys.
async function applyAllModelKeys(capture) {
  const requests = await capture.createModelKeyRequests();
  await capture.applyModelKeys(requests.map(({ modelId, keyId }) => ({ modelId, keyId, wrappedKey: 'A'.repeat(107) })));
}

test('Denoise 모델 로드 실패는 로그를 남기고 VAD 모델을 이어서 올리며 캡처를 막지 않는다', async () => {
  const { native, create, emit, warnings } = fixture();
  const loadModelFile = native.loadModelFile;
  native.loadModelFile = async path => {
    if (path === 'denoise.temc') throw new Error('model_load_failed');
    await loadModelFile(path);
  };
  native.getStatus = async () => JSON.stringify({ lifecycle: 'stopped', denoise_enabled: false, denoise_load_failed: true, denoise_mode: 'close_talk' });
  const capture = await create();

  await applyAllModelKeys(capture);

  assert.deepEqual(native.loaded, ['vad.temc']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][0], /denoise_load_failed/);
  assert.deepEqual(Array.from((await capture.getStatus()).modelsLoaded), ['vad']);
  const received = [];
  await capture.start((error, chunk) => { assert.equal(error, null); received.push(chunk); });
  emit();
  assert.equal(received.length, 1);
});

test('Denoise 모델 로드 실패는 재승인 때 다시 키를 요청하지 않는다', async () => {
  const { native, create } = fixture(['denoise.temc']);
  native.loadModelFile = async () => { throw new Error('model_load_failed'); };
  native.getStatus = async () => JSON.stringify({ lifecycle: 'running', denoise_load_failed: true });
  const capture = await create({ vadEnabled: false });
  await applyAllModelKeys(capture);

  assert.equal((await capture.createModelKeyRequests()).length, 0);
});

test('native가 Denoise 모델 로드 실패로 기록하지 않은 오류와 VAD 모델 로드 실패는 그대로 전달한다', async () => {
  for (const [failing, recorded] of [['denoise.temc', false], ['vad.temc', true]]) {
    const { native, create, warnings } = fixture();
    native.loadModelFile = async path => { if (path === failing) throw new Error('model_container_authentication_failed'); };
    native.getStatus = async () => JSON.stringify({ lifecycle: 'stopped', denoise_load_failed: recorded });
    await assert.rejects(applyAllModelKeys(await create()), /model_container_authentication_failed/);
    assert.equal(warnings.length, 0);
  }
});

// Returns the JSON sampleRate and the processing rate argument the capture passed to native configure.
async function configuredRates(config) {
  const { native, create } = fixture();
  let rates;
  native.configure = async (json, rate) => { rates = [JSON.parse(json).sampleRate, rate]; };
  await (await create(config)).getStatus();
  return rates;
}

test('sampleRate를 생략하면 엔진 출력 레이트는 16000 Hz다', async () => {
  for (const config of [{}, { processing: {} }, { processing: { chunkDurationMs: 20 } }]) {
    assert.deepEqual(await configuredRates(config), [16000, 16000], JSON.stringify(config));
  }
});

test('PCM 출력 레이트는 8k..192kHz에서 20ms가 정수 샘플이면 받아 native에 그대로 전달한다', async () => {
  for (const sampleRate of [8000, 11050, 22050, 44100, 88200, 192000]) for (const codec of ['pcm_s16le', 'pcm_f32le']) {
    assert.deepEqual(await configuredRates({ processing: { sampleRate }, transport: { codec } }), [sampleRate, sampleRate]);
  }
});

test('범위 밖이거나 20ms가 소수 샘플인 출력 레이트와 정수가 아닌 값은 init에서 거부한다', async () => {
  const { create } = fixture();
  for (const sampleRate of [0, -16000, 7950, 11025, 44101, 192050, 44100.5, NaN, Infinity, '16000']) {
    await assert.rejects(create({ processing: { sampleRate }, transport: { codec: 'pcm_f32le' } }), /invalid_processing_config/, String(sampleRate));
  }
  await assert.rejects(create({ processing: { sampleRate: 16000, chunkDurationMs: 10 } }), /invalid_processing_config/);
});

test('Opus(기본 codec)는 libopus 레이트만 받고 다른 출력 레이트는 init에서 거부한다', async () => {
  for (const transport of [undefined, {}, { codec: 'opus' }, { codec: ' OPUS ' }]) {
    for (const sampleRate of [8000, 12000, 16000, 24000, 48000]) {
      assert.deepEqual(await configuredRates({ processing: { sampleRate }, transport }), [sampleRate, sampleRate]);
    }
    const { create } = fixture();
    for (const sampleRate of [11050, 22050, 32000, 44100, 96000]) {
      await assert.rejects(create({ processing: { sampleRate }, transport }), /opus_sample_rate_unsupported/, String(sampleRate));
    }
  }
});

test('reset 완료가 뒤의 pause 또는 invalidate를 되살리지 않는다', async () => {
  for (const interrupt of ['pause', 'invalidateAuthorization']) {
    const { native, create, emit } = fixture();
    const capture = await create();
    let received = 0, complete;
    await capture.start(() => { ++received; });
    native.reset = () => new Promise(resolve => { complete = resolve; });
    const resetting = capture.reset();
    await capture[interrupt]();
    complete();
    await resetting;
    native.authorized = true;
    emit();
    assert.equal(received, 0);
  }
});

test('JS 전달 직전 승인 변경은 payload를 폐기한다', async () => {
  const { native, create, emit } = fixture();
  const capture = await create();
  let checks = 0, received = 0;
  await capture.start(() => { ++received; });
  native.canDeliver = () => ++checks === 1;
  emit();
  assert.equal(received, 0);
  assert.equal(native.acknowledged, 1);
});

test('알림 action은 사용자 pause 뒤 유지되고 stop·dispose·승인 취소 뒤 폐기된다', async () => {
  for (const interrupt of ['stop', 'dispose', 'invalidateAuthorization']) {
    const { native, create } = fixture();
    const capture = await create();
    let actions = 0;
    await capture.setRecordingNotification({ title: '녹음', contentText: '통역 중', onResume: () => { ++actions; } });
    await capture.start(() => {});
    await capture.pause();
    native.notification('resume');
    await new Promise(setImmediate);
    assert.equal(actions, 1);
    await capture[interrupt]();
    native.notification('resume');
    await new Promise(setImmediate);
    assert.equal(actions, 1);
  }
});

test('알림 승인 조회 완료가 뒤의 무효화 이후 action을 실행하지 않는다', async () => {
  const { native, create } = fixture();
  const capture = await create();
  let actions = 0, complete;
  await capture.setRecordingNotification({ title: '녹음', contentText: '', onPause: () => { ++actions; } });
  native.getAuthorizationStatus = () => new Promise(resolve => { complete = resolve; });
  native.notification('pause');
  await new Promise(setImmediate);
  capture.invalidateAuthorization();
  complete(JSON.stringify({ state: 'authorized', remaining_ms: 1000 }));
  await new Promise(setImmediate);
  assert.equal(actions, 0);
});

test('동일 capture 재시작은 알림을 재등록하고 이전 action 완료를 폐기한다', async () => {
  const { native, create } = fixture();
  const capture = await create();
  let actions = 0, complete;
  await capture.setRecordingNotification({ title: '녹음', contentText: '', onResume: () => { ++actions; } });
  await capture.start(() => {});
  const previous = native.notification, status = native.getAuthorizationStatus;
  native.getAuthorizationStatus = () => new Promise(resolve => { complete = resolve; });
  previous('resume');
  await new Promise(setImmediate);
  await capture.stop();
  await capture.start(() => {});
  native.getAuthorizationStatus = status;
  previous('resume');
  complete(await status());
  await new Promise(setImmediate);
  assert.equal(actions, 0);
  native.notification('resume');
  await new Promise(setImmediate);
  assert.equal(actions, 1);
});

test('알림 등록 대기 중 pause·stop·invalidate는 늦은 start와 resume을 차단한다', async () => {
  for (const operation of ['start', 'resume']) for (const interrupt of ['pause', 'stop', 'invalidateAuthorization']) {
    const { native, create } = fixture();
    const capture = await create();
    await capture.setRecordingNotification({ title: '녹음', contentText: '' });
    let complete, starts = 0;
    native.setRecordingNotification = () => new Promise(resolve => { complete = resolve; });
    native.start = native.resume = async () => { ++starts; };
    const pending = capture[operation](() => {});
    await new Promise(setImmediate);
    await capture[interrupt]();
    complete();
    await assert.rejects(pending, /capture_cancelled/);
    assert.equal(starts, 0);
  }
});

test('chunks carry the engine input counts and default to 0 when the keys are absent', async () => {
  const { native, create } = fixture();
  const capture = await create();
  const chunks = [];
  await capture.start((error, chunk) => { if (chunk) chunks.push(chunk); });
  const send = extra => native.callback(new Uint8Array([1]).buffer, JSON.stringify({ codec: 'opus', sample_rate: 16000,
    sample: 0, sample_count: 320, valid_sample_count: 320, timestamp: 0, rms: 0, ...extra }), native.epoch, 1n);
  send({ input_clipped_samples: 12, input_non_finite_samples: 3, input_timestamp_regressions: 1 });
  send({});
  const counts = chunk => [chunk.inputClippedSamples, chunk.inputNonFiniteSamples, chunk.inputTimestampRegressions];
  assert.deepEqual(counts(chunks[0]), [12, 3, 1]);
  assert.deepEqual(counts(chunks[1]), [0, 0, 0]);
});

test('status reports the engine input counts and last error message; old kits leave the counts absent and the message null', async () => {
  const { native, create } = fixture();
  native.getStatus = async () => JSON.stringify({ lifecycle: 'running', denoise_enabled: true, input_clipped_samples: 40,
    input_non_finite_samples: 2, input_timestamp_regressions: 5, last_error_message: 'native sample rate 44101 Hz is unsupported' });
  const status = await (await create()).getStatus();
  assert.deepEqual([status.inputClippedSamples, status.inputNonFiniteSamples, status.inputTimestampRegressions], [40, 2, 5]);
  assert.equal(status.lastErrorMessage, 'native sample rate 44101 Hz is unsupported');
  native.getStatus = async () => JSON.stringify({ lifecycle: 'running', denoise_enabled: true });
  const old = await (await create()).getStatus();
  assert.deepEqual([old.inputClippedSamples, old.inputNonFiniteSamples, old.inputTimestampRegressions, old.lastErrorMessage], [undefined, undefined, undefined, null]);
});

test('engine failure callbacks keep the error code as message and add the engine explanation as engineMessage', async () => {
  const { native, create } = fixture();
  const capture = await create();
  const reported = new Promise(resolve => capture.start(resolve));
  await new Promise(setImmediate);
  native.onError('invalid_argument', 'native sample rate 44101 Hz is unsupported');
  const error = await reported;
  assert.equal(error.message, 'invalid_argument');
  assert.equal(error.engineMessage, 'native sample rate 44101 Hz is unsupported');
  const legacy = await create();
  const legacyReported = new Promise(resolve => legacy.start(resolve));
  await new Promise(setImmediate);
  // Old natives pass the code only, and an empty explanation adds no engineMessage either.
  native.onError('internal_error');
  const legacyError = await legacyReported;
  assert.equal(legacyError.message, 'internal_error');
  assert.equal('engineMessage' in legacyError, false);
  const blank = await create();
  const blankReported = new Promise(resolve => blank.start(resolve));
  await new Promise(setImmediate);
  native.onError('capture_output_queue_full', '');
  assert.equal('engineMessage' in await blankReported, false);
});
