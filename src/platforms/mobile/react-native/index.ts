import { Platform } from 'react-native';
import { NitroModules } from 'react-native-nitro-modules';
import { gainConfig, validateGainDb } from '../../../bindings/typescript/audio-gain.js';
import { enabledFeatures, sendClientIdentity, type EngineFeature, type IdentifyClientOptions, type IdentifyClientSocket } from '../../../bindings/typescript/client-identity.js';
import type { TellusCapture } from './TellusCapture.nitro.js';
import type { AudioCapture, AudioCaptureCallback, AudioCaptureConfig, AudioChunk, CaptureStatus, NativeEngineAssets, RecordingNotificationConfig } from '../../../bindings/typescript/capture-types.js';
import type { EngineAuthorizationRequest, EngineAuthorizationStatus, EngineModelKey, EngineModelKeyRequest } from '../../../bindings/typescript/authorization/contracts.js';
import type { AudioDeviceListResult, AudioDeviceSource, AudioDeviceStatus } from '../../../bindings/typescript/audio-devices.js';

export type { AudioCapture, AudioCaptureCallback, AudioCaptureConfig, AudioCaptureEngineError, AudioChunk, CaptureStatus, NativeEngineAssets, RecordingNotificationConfig, VADConfig, AutoGainControlConfig } from '../../../bindings/typescript/capture-types.js';
export type { AudioDeviceInfo, AudioDeviceListResult, AudioDeviceOperationError, AudioDeviceSource, AudioDeviceStatus } from '../../../bindings/typescript/audio-devices.js';
export { SpeechDetector } from './speech-detector.js';
export type { NativeSpeechDetectorAssets, SpeechDetectionCallback } from './speech-detector.js';
export type { SpeechDetectionEvent } from '../../../bindings/typescript/speech-detection.js';
export { attachEngineAuthorization } from '../../../bindings/typescript/authorization/realtime.js';
export type {
  AuthorizableAudioCapture, EngineAuthorizationController, EngineAuthorizationOptions,
  EngineAuthorizationRequest, EngineAuthorizationSocket, EngineAuthorizationStatus,
} from '../../../bindings/typescript/authorization/contracts.js';
export type { EngineFeature, IdentifyClientOptions, IdentifyClientSocket } from '../../../bindings/typescript/client-identity.js';

/**
 * Tells the server which app, device and user this `/v1/audio` connection belongs to. It sends one message when the
 * socket is open, needs no permit, and gets no answer. Call it once for each connection.
 */
export function identifyClient(socket: IdentifyClientSocket, options: IdentifyClientOptions = {}): void {
  // The engine for iOS exists for arm64 only. React Native does not tell the architecture on Android.
  sendClientIdentity(socket, { os: Platform.OS, arch: Platform.OS === 'ios' ? 'aarch64' : undefined }, options);
}

/** Lists the devices the OS currently exposes. Does not request permission or start capture. */
export async function listAudioDevices(source: AudioDeviceSource): Promise<AudioDeviceListResult> {
  if (!['microphone', 'system_audio', 'playback'].includes(source)) throw new Error('invalid_audio_device_source');
  const native = NitroModules.createHybridObject<TellusCapture>('TellusCapture');
  try {
    if (typeof native.listAudioDevices !== 'function') return { status: { source, code: 'unsupported' }, devices: [] };
    return JSON.parse(await native.listAudioDevices(source));
  } finally { try { await native.close(); } finally { native.dispose(); } }
}

// Accepts only standard unpadded base64url for 80 bytes. Does not depend on Buffer or a Node runtime.
function wrappedKeyBytes(value: string): ArrayBuffer {
  if (!/^[A-Za-z0-9_-]{107}$/.test(value)) throw new Error('model_key_invalid');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = new Uint8Array(80);
  let bits = 0, available = 0, index = 0;
  for (const character of value) {
    bits = (bits << 6) | alphabet.indexOf(character);
    available += 6;
    if (available >= 8) { available -= 8; bytes[index++] = (bits >>> available) & 255; }
  }
  if ((bits & 3) !== 0) throw new Error('model_key_invalid');
  return bytes.buffer;
}

// The engine names the VAD model with a `vad` suffix. Every other container is the denoise model.
function isVadModel(modelId: string): boolean {
  return modelId.endsWith('vad');
}

// Validates the public denoiseMode with the same rules as core (surrounding spaces and case ignored). Omitting it selects close_talk; unknown values are rejected.
function denoiseMode(config: AudioCaptureConfig): NonNullable<AudioCaptureConfig['denoiseMode']> {
  const value: unknown = config.denoiseMode ?? 'close_talk';
  const mode = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (mode !== 'close_talk' && mode !== 'general') throw new Error('invalid_denoise_mode');
  return mode;
}

// Same as the core close_talk threshold rule: finite 0..=60 dB.
function validateCloseTalkThresholdDb(db: number): number {
  if (!Number.isFinite(db) || db < 0 || db > 60) throw new Error('invalid_close_talk_threshold_db');
  return db;
}

// Same as the core close_talk tuning rules. Error messages match desktop and web.
function validateCloseTalkHoldMs(ms: number): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 2000) throw new Error('invalid_close_talk_hold_ms: expected a finite value within 0..=2000');
  return ms;
}
function validateCloseTalkKeepGapDb(db: number): number {
  if (typeof db !== 'number' || !Number.isFinite(db) || db < 0 || db > 20) throw new Error('invalid_close_talk_keep_gap_db: expected a finite value within 0..=20');
  return db;
}
function validateCloseTalkLevelMarginDb(db: number): number {
  if (typeof db !== 'number' || !Number.isFinite(db) || db < 0 || db > 20) throw new Error('invalid_close_talk_level_margin_db: expected a finite value within 0..=20');
  return db;
}
function validateCloseTalkLevelMinDbfs(dbfs: number): number {
  if (typeof dbfs !== 'number' || !Number.isFinite(dbfs) || dbfs < -100 || dbfs > 0) throw new Error('invalid_close_talk_level_min_dbfs: expected a finite value within -100..=0');
  return dbfs;
}
function validateCloseTalkLearnedLevelDbfs(dbfs: number | null): number | null {
  if (dbfs === null) return null;
  if (typeof dbfs !== 'number' || !Number.isFinite(dbfs) || dbfs < -100 || dbfs > 0) throw new Error('invalid_close_talk_learned_level_dbfs: expected a finite value within -100..=0 or null');
  return dbfs;
}

// Same as the core close_talk noise attenuation limit rule: finite 0..=60 dB.
function validateDenoiseAttenuationLimitDb(db: number): number {
  if (!Number.isFinite(db) || db < 0 || db > 60) throw new Error('invalid_denoise_attenuation_limit_db');
  return db;
}

// General-mode attenuation limit: finite 0..=60 dB, or null for unlimited. Only null clears.
function validateGeneralDenoiseAttenuationLimitDb(db: number | null): number | null {
  if (db === null) return null;
  if (typeof db !== 'number' || !Number.isFinite(db) || db < 0 || db > 60) throw new Error('invalid_general_denoise_attenuation_limit_db: expected a finite value within 0..=60 or null');
  return db;
}

// Rates libopus encodes. core TransportEncoderConfig decides; this fails early at init.
const OPUS_SAMPLE_RATES = [8_000, 12_000, 16_000, 24_000, 48_000];

// Same as the core output rate rule. A fixed 20 ms frame must be a whole number of samples within 8k..192 kHz so the sample clock does not drift.
function isExactOutputRate(rate: number): boolean {
  return Number.isInteger(rate) && rate >= 8_000 && rate <= 192_000 && rate % 50 === 0;
}

// Decides whether transport is Opus with the same rules as core codec parsing (surrounding spaces and case ignored, opus when omitted).
function usesOpus(config: AudioCaptureConfig): boolean {
  const codec: unknown = config.transport?.codec ?? 'opus';
  return typeof codec === 'string' && codec.trim().toLowerCase() === 'opus';
}

function authorizationStatus(raw: string): EngineAuthorizationStatus {
  const status = JSON.parse(raw);
  return { state: status.state, remainingMs: status.remaining_ms, expiresAtMs: status.expires_at_ms,
    conversationId: status.conversation_id, connectionId: status.connection_id };
}

// Nitro prefixes the native function name onto the old-kit error (`holdInput: tellus_input_hold_unsupported`); normalise it to the documented exact string `unsupported`.
// A sync throw and a rejected promise are handled alike, and anything else is rethrown unchanged.
async function callOptionalNative(unsupported: string, call: () => Promise<void>): Promise<void> {
  try { await call(); }
  catch (error) {
    if (error instanceof Error && error.message.includes(unsupported)) throw new Error(unsupported);
    throw error;
  }
}

/** Connects one OS microphone to an authorized Rust session. The data callback receives only encoded transport payloads. */
class NativeAudioCapture implements AudioCapture {
  private native = NitroModules.createHybridObject<TellusCapture>('TellusCapture');
  private ready: Promise<void>;
  private devicesReady: Promise<void>;
  private models = new Map<string, { keyId: string; path: string }>();
  private loaded = new Set<string>();
  // Models that failed to load and are skipped so capture continues without denoise. Load is impossible after the first start, so reauthorization does not retry them.
  private failed = new Set<string>();
  private deliveryEpoch = 0;
  private controlRevision = 0;
  private notificationRevision = 0;
  private notificationConfig?: RecordingNotificationConfig;
  private receiving = false;
  private disposed = false;
  private denoiseEnabled: boolean;
  private sequence = 0;

  constructor(private config: AudioCaptureConfig, private assets: NativeEngineAssets) {
    const rate = config.processing?.sampleRate ?? 16_000;
    const gain = gainConfig(config);
    this.denoiseEnabled = config.denoiseEnabled ?? true;
    this.ready = this.native.configure(JSON.stringify({
      micGainDb: gain.micGainDb, autoGainControl: gain.autoGainControl,
      sampleRate: rate, denoise: this.denoiseEnabled, denoiseMode: denoiseMode(config), vad: config.vadEnabled ?? true,
      echoCancellation: config.echoCancellationEnabled ?? true, micAgc2: config.micAgc2Enabled ?? false,
      transport: { codec: config.transport?.codec ?? 'opus', bitrateBps: config.transport?.bitrateBps },
      vadGate: config.vad ? { positiveThreshold: config.vad.vadPositiveThreshold,
        negativeThreshold: config.vad.vadNegativeThreshold, silenceDurationMs: config.vad.vadSilenceDurationMs,
        preSpeechBufferMs: config.vad.vadPreSpeechBufferMs } : undefined,
    }), rate).then(async () => {
      // Kept out of the configure JSON so kits without the keys still configure. AudioEngine.init validated them; an unsupported kit fails the first call that waits for ready.
      if (config.closeTalkThresholdDb !== undefined) await this.applyCloseTalkThresholdDb(config.closeTalkThresholdDb);
      if (config.closeTalkHoldMs !== undefined) await this.applyCloseTalkHoldMs(config.closeTalkHoldMs);
      if (config.closeTalkKeepGapDb !== undefined) await this.applyCloseTalkKeepGapDb(config.closeTalkKeepGapDb);
      if (config.closeTalkLevelMarginDb !== undefined) await this.applyCloseTalkLevelMarginDb(config.closeTalkLevelMarginDb);
      // -20 equals the default, so the setter is not called; a default setting never fails on old kits.
      if (config.closeTalkLevelMinDbfs !== undefined && config.closeTalkLevelMinDbfs !== -20) await this.applyCloseTalkLevelMinDbfs(config.closeTalkLevelMinDbfs);
      // null equals the default (no learned level), so the setter is not called; a null setting never fails on old kits.
      if (config.closeTalkLearnedLevelDbfs !== undefined && config.closeTalkLearnedLevelDbfs !== null) await this.applyCloseTalkLearnedLevelDbfs(config.closeTalkLearnedLevelDbfs);
      if (config.denoiseAttenuationLimitDb !== undefined) await this.applyDenoiseAttenuationLimitDb(config.denoiseAttenuationLimitDb);
      // null equals the default (unlimited), so the setter is not called; a null setting never fails on old kits.
      if (config.generalDenoiseAttenuationLimitDb !== undefined && config.generalDenoiseAttenuationLimitDb !== null) await this.applyGeneralDenoiseAttenuationLimitDb(config.generalDenoiseAttenuationLimitDb);
    });
    this.devicesReady = this.ready.then(async () => {
      if (typeof this.native.configureAudioDevices !== 'function') {
        const source = config.micDeviceId !== undefined ? 'microphone' : 'playback';
        if (config.micDeviceId !== undefined || config.playbackDeviceId !== undefined || config.iosOutputRoute !== undefined) {
          throw Object.assign(new Error('audio_device_selection_unsupported'), { deviceStatus: { source, code: 'unsupported',
            requestedDeviceId: config.micDeviceId ?? config.playbackDeviceId } });
        }
        return;
      }
      try { await this.native.configureAudioDevices(config.micDeviceId ?? '', config.playbackDeviceId ?? '', config.iosOutputRoute ?? ''); }
      catch (error) { throw await this.deviceError(error); }
    });
    // A configuration failure propagates from the API that was called and raises no unhandled rejection even without a consumer yet.
    void this.ready.catch(() => {});
    void this.devicesReady.catch(() => {});
  }

  async createAuthorizationRequest(conversationId: string): Promise<EngineAuthorizationRequest> {
    await this.ready;
    const request = JSON.parse(await this.native.createAuthorizationRequest(conversationId));
    return { nativeInstanceId: request.native_instance_id, nonce: request.nonce, sequence: request.sequence };
  }
  async applyAuthorization(token: string): Promise<EngineAuthorizationStatus> {
    await this.ready;
    return authorizationStatus(await this.native.applyAuthorization(token));
  }
  async getAuthorizationStatus(): Promise<EngineAuthorizationStatus> {
    await this.ready;
    return authorizationStatus(await this.native.getAuthorizationStatus());
  }
  invalidateAuthorization(): void {
    ++this.controlRevision;
    ++this.notificationRevision;
    this.receiving = false;
    if (!this.disposed) this.native.invalidateAuthorization();
  }
  async createModelKeyRequests(): Promise<EngineModelKeyRequest[]> {
    await this.ready;
    const models: EngineModelKeyRequest[] = [];
    if (this.models.size === 0) {
      const registry = new Map<string, { keyId: string; path: string }>();
      for (const path of this.assets.encryptedModels) {
        const header = JSON.parse(await this.native.inspectModelFile(path));
        if (registry.has(header.model_id)) throw new Error('duplicate_encrypted_model');
        registry.set(header.model_id, { keyId: header.key_id, path });
      }
      // The engine owns the denoise model choice, so only the model count and the VAD model are checked here. Core rejects a model it does not support.
      const vad = this.config.vadEnabled ?? true;
      if (registry.size !== (vad ? 2 : 1) || [...registry.keys()].some(isVadModel) !== vad) throw new Error('encrypted_model_binding_invalid');
      this.models = registry;
    }
    const request = JSON.parse(await this.native.createModelKeyRequest());
    for (const [modelId, info] of this.models) {
      if (!this.loaded.has(modelId) && !this.failed.has(modelId)) models.push({ modelId, keyId: info.keyId, publicKey: request.public_key });
    }
    return models;
  }
  async applyModelKeys(keys: EngineModelKey[]): Promise<void> {
    await this.ready;
    for (const key of keys) {
      const model = this.models.get(key.modelId);
      if (!model || model.keyId !== key.keyId) throw new Error('model_key_binding_invalid');
      if (this.loaded.has(key.modelId) || this.failed.has(key.modelId)) continue;
      await this.native.applyModelKey(key.modelId, key.keyId, wrappedKeyBytes(key.wrappedKey));
      try { await this.native.loadModelFile(model.path); }
      catch (error) {
        // Capture continues without denoise if the denoise model fails to load. Only a failure core recorded that way is tolerated; key and container errors still throw.
        if (isVadModel(key.modelId) || !JSON.parse(await this.native.getStatus()).denoise_load_failed) throw error;
        console.warn('denoise_load_failed: capture continues without denoise', error);
        this.failed.add(key.modelId);
        continue;
      }
      this.loaded.add(key.modelId);
    }
  }
  async start(callback: AudioCaptureCallback): Promise<void> {
    const revision = ++this.controlRevision;
    await this.devicesReady;
    this.checkControl(revision);
    if (this.notificationConfig) await this.setRecordingNotification(this.notificationConfig);
    this.checkControl(revision);
    const deliveryEpoch = ++this.deliveryEpoch;
    this.receiving = true;
    this.sequence = 0;
    try {
      await this.native.start((payload, raw, epoch, generation) => {
        try {
          if (this.disposed || !this.receiving || deliveryEpoch !== this.deliveryEpoch || !this.native.canDeliver(epoch, generation)) return;
          const chunk = JSON.parse(raw);
          const gap = chunk.discontinuity;
          if (!this.native.canDeliver(epoch, generation)) return;
          callback(null, {
            data: { microphone: new Uint8Array(payload) }, trackSource: 'microphone', codec: chunk.codec,
            sampleRate: chunk.sample_rate, sample: chunk.sample, sampleCount: chunk.sample_count,
            validSampleCount: chunk.valid_sample_count, timestamp: chunk.timestamp, rms: chunk.rms,
            durationMs: chunk.sample_count * 1000 / chunk.sample_rate, gateEvent: chunk.gate_event,
            vadRms: chunk.vad_rms, sequence: this.sequence++,
            closeTalkGate: chunk.close_talk_gate ? { open: chunk.close_talk_gate.open, openRatio: chunk.close_talk_gate.open_ratio,
              lsnrDb: chunk.close_talk_gate.lsnr_db ?? null, levelDbfs: chunk.close_talk_gate.level_dbfs ?? null,
              learnedLevelDbfs: chunk.close_talk_gate.learned_level_dbfs ?? null } : null,
            discontinuity: gap ? { reason: gap.reason, droppedChunks: gap.dropped_chunks, droppedSamples: gap.dropped_samples,
              fromSample: gap.from_sample, toSample: gap.to_sample } : undefined,
            // The engine omits zero input counts and old kits never send them.
            inputClippedSamples: chunk.input_clipped_samples ?? 0,
            inputNonFiniteSamples: chunk.input_non_finite_samples ?? 0,
            inputTimestampRegressions: chunk.input_timestamp_regressions ?? 0,
          });
        } finally { if (!this.disposed) this.native.acknowledgeChunk(); }
      }, (code, message) => {
        if (this.disposed || deliveryEpoch !== this.deliveryEpoch) return;
        this.receiving = false;
        const errorRevision = this.controlRevision;
        // message stays the comparable error code; the engine explanation is added as engineMessage. Old natives pass none.
        const failure = message ? Object.assign(new Error(code), { engineMessage: message }) : new Error(code);
        void this.deviceError(failure).then(error => {
          if (!this.disposed && deliveryEpoch === this.deliveryEpoch && errorRevision === this.controlRevision) callback(error);
        });
      });
    } catch (error) { if (revision === this.controlRevision) this.receiving = false; throw await this.deviceError(error); }
  }
  async pause(): Promise<void> { ++this.controlRevision; this.receiving = false; await this.native.pause(); }
  async resume(): Promise<void> {
    const revision = ++this.controlRevision;
    await this.devicesReady;
    if (this.notificationConfig) await this.setRecordingNotification(this.notificationConfig);
    this.checkControl(revision);
    this.receiving = true;
    try { await this.native.resume(); } catch (error) { if (revision === this.controlRevision) this.receiving = false; throw await this.deviceError(error); }
  }
  async stop(): Promise<void> {
    const revision = ++this.controlRevision;
    ++this.notificationRevision;
    try { await this.native.stop(); }
    finally { if (revision === this.controlRevision) { this.receiving = false; ++this.deliveryEpoch; } }
  }
  async reset(): Promise<void> {
    const receiving = this.receiving;
    const revision = ++this.controlRevision;
    this.receiving = false;
    await this.native.reset();
    if (revision === this.controlRevision) this.receiving = receiving;
  }
  // Hold and release are state changes that outlive pause/resume and stop/start, so a start, pause, resume, reset or stop issued while the
  // initial configure is pending does not cancel them: they enter the native worker queue in call order (same rule as web and desktop).
  // Only dispose rejects them, with capture_disposed.
  async holdInput(): Promise<void> {
    if (this.disposed) throw new Error('capture_disposed');
    await this.ready;
    if (this.disposed) throw new Error('capture_disposed');
    if (typeof this.native.holdInput !== 'function') throw new Error('tellus_input_hold_unsupported');
    await callOptionalNative('tellus_input_hold_unsupported', () => this.native.holdInput!());
  }
  // Unlike reset, this touches neither receiving nor the revision: while held the core emits no chunks and native blocks delivery
  // and reopens it, and a release on a non-held session is a no-op that delivers chunks as before and cancels no earlier start or setting change. The cancellation rule is the same as holdInput's.
  async releaseInput(): Promise<void> {
    if (this.disposed) throw new Error('capture_disposed');
    await this.ready;
    if (this.disposed) throw new Error('capture_disposed');
    if (typeof this.native.releaseInput !== 'function') throw new Error('tellus_input_hold_unsupported');
    await callOptionalNative('tellus_input_hold_unsupported', () => this.native.releaseInput!());
  }
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.notificationConfig = undefined;
    ++this.controlRevision;
    ++this.notificationRevision;
    this.receiving = false;
    ++this.deliveryEpoch;
    try { await this.native.close(); } finally { this.native.dispose(); }
  }
  async getStatus(): Promise<CaptureStatus> {
    await this.ready;
    const status = JSON.parse(await this.native.getStatus());
    const deviceStatus = typeof this.native.getAudioDeviceStatus === 'function'
      ? JSON.parse(await this.native.getAudioDeviceStatus()) as AudioDeviceStatus[] : undefined;
    return { state: status.lifecycle, denoiseEnabled: status.denoise_enabled, denoiseMode: status.denoise_mode,
      denoiseLoadFailed: status.denoise_load_failed, closeTalkThresholdDb: status.close_talk_threshold_db,
      closeTalkHoldMs: status.close_talk_hold_ms, closeTalkKeepGapDb: status.close_talk_keep_gap_db,
      closeTalkLevelMarginDb: status.close_talk_level_margin_db,
      closeTalkLevelMinDbfs: status.close_talk_level_min_dbfs,
      closeTalkLearnedLevelDbfs: status.close_talk_learned_level_dbfs === undefined ? undefined : status.close_talk_learned_level_dbfs ?? null,
      closeTalkLevelLearned: typeof status.close_talk_level_learned === 'boolean' ? status.close_talk_level_learned : undefined,
      denoiseAttenuationLimitDb: status.denoise_attenuation_limit_db,
      generalDenoiseAttenuationLimitDb: status.general_denoise_attenuation_limit_db === undefined ? undefined : status.general_denoise_attenuation_limit_db ?? null,
      vadEnabled: this.config.vadEnabled ?? true,
      // Absent on old kits and null before configure: leave the optional field out rather than reporting a false that was never measured.
      ...(typeof status.input_held === 'boolean' ? { inputHeld: status.input_held } : {}),
      // Old kits report no input counts, so the optional fields stay absent instead of a 0 that was never measured.
      inputClippedSamples: status.input_clipped_samples, inputNonFiniteSamples: status.input_non_finite_samples,
      inputTimestampRegressions: status.input_timestamp_regressions, lastErrorMessage: status.last_error_message ?? null,
      modelsLoaded: [...this.loaded], deviceStatus };
  }
  getEngineFeatures(): EngineFeature[] {
    return enabledFeatures({
      denoise: this.denoiseEnabled && this.failed.size === 0,
      vad: this.config.vadEnabled ?? true,
      aec: this.config.echoCancellationEnabled ?? true,
    });
  }
  async setDenoiseEnabled(enabled: boolean): Promise<void> {
    await this.ready;
    await this.native.setDenoiseEnabled(enabled);
    this.denoiseEnabled = enabled;
  }
  async setMicGainDb(db: number): Promise<void> {
    validateGainDb(db);
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    if (typeof this.native.setMicGainDb !== 'function') throw new Error('tellus_audio_gain_unsupported');
    await this.native.setMicGainDb(db);
  }
  async setSpeakerGainDb(db: number): Promise<void> {
    validateGainDb(db);
    throw new Error('tellus_speaker_gain_unsupported');
  }
  async setCloseTalkThresholdDb(db: number): Promise<void> {
    validateCloseTalkThresholdDb(db);
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkThresholdDb(db);
  }
  private async applyCloseTalkThresholdDb(db: number): Promise<void> {
    if (typeof this.native.setCloseTalkThresholdDb !== 'function') throw new Error('tellus_close_talk_threshold_unsupported');
    await callOptionalNative('tellus_close_talk_threshold_unsupported', () => this.native.setCloseTalkThresholdDb!(db));
  }
  async setCloseTalkHoldMs(ms: number): Promise<void> {
    validateCloseTalkHoldMs(ms);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkHoldMs(ms);
  }

  private async applyCloseTalkHoldMs(ms: number): Promise<void> {
    if (typeof this.native.setCloseTalkHoldMs !== 'function') throw new Error('tellus_close_talk_hold_unsupported');
    await callOptionalNative('tellus_close_talk_hold_unsupported', () => this.native.setCloseTalkHoldMs!(ms));
  }

  async setCloseTalkKeepGapDb(db: number): Promise<void> {
    validateCloseTalkKeepGapDb(db);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkKeepGapDb(db);
  }

  private async applyCloseTalkKeepGapDb(db: number): Promise<void> {
    if (typeof this.native.setCloseTalkKeepGapDb !== 'function') throw new Error('tellus_close_talk_keep_gap_unsupported');
    await callOptionalNative('tellus_close_talk_keep_gap_unsupported', () => this.native.setCloseTalkKeepGapDb!(db));
  }

  async setCloseTalkLevelMarginDb(db: number): Promise<void> {
    validateCloseTalkLevelMarginDb(db);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkLevelMarginDb(db);
  }

  private async applyCloseTalkLevelMarginDb(db: number): Promise<void> {
    if (typeof this.native.setCloseTalkLevelMarginDb !== 'function') throw new Error('tellus_close_talk_level_margin_unsupported');
    await callOptionalNative('tellus_close_talk_level_margin_unsupported', () => this.native.setCloseTalkLevelMarginDb!(db));
  }

  async setCloseTalkLevelMinDbfs(dbfs: number): Promise<void> {
    validateCloseTalkLevelMinDbfs(dbfs);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkLevelMinDbfs(dbfs);
  }

  private async applyCloseTalkLevelMinDbfs(dbfs: number): Promise<void> {
    if (typeof this.native.setCloseTalkLevelMinDbfs !== 'function') throw new Error('tellus_close_talk_level_min_unsupported');
    await callOptionalNative('tellus_close_talk_level_min_unsupported', () => this.native.setCloseTalkLevelMinDbfs!(dbfs));
  }

  async setCloseTalkLearnedLevelDbfs(dbfs: number | null): Promise<void> {
    validateCloseTalkLearnedLevelDbfs(dbfs);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyCloseTalkLearnedLevelDbfs(dbfs);
  }

  private async applyCloseTalkLearnedLevelDbfs(dbfs: number | null): Promise<void> {
    if (typeof this.native.setCloseTalkLearnedLevelDbfs !== 'function') throw new Error('tellus_close_talk_learned_level_unsupported');
    await callOptionalNative('tellus_close_talk_learned_level_unsupported', () => this.native.setCloseTalkLearnedLevelDbfs!(dbfs));
  }

  async setDenoiseAttenuationLimitDb(db: number): Promise<void> {
    validateDenoiseAttenuationLimitDb(db);
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyDenoiseAttenuationLimitDb(db);
  }
  private async applyDenoiseAttenuationLimitDb(db: number): Promise<void> {
    if (typeof this.native.setDenoiseAttenuationLimitDb !== 'function') throw new Error('tellus_denoise_attenuation_limit_unsupported');
    await callOptionalNative('tellus_denoise_attenuation_limit_unsupported', () => this.native.setDenoiseAttenuationLimitDb!(db));
  }
  async setGeneralDenoiseAttenuationLimitDb(db: number | null): Promise<void> {
    validateGeneralDenoiseAttenuationLimitDb(db);
    if (this.disposed) throw new Error('capture_disposed');
    const revision = this.controlRevision;
    await this.ready;
    this.checkControl(revision);
    await this.applyGeneralDenoiseAttenuationLimitDb(db);
  }
  private async applyGeneralDenoiseAttenuationLimitDb(db: number | null): Promise<void> {
    if (typeof this.native.setGeneralDenoiseAttenuationLimitDb !== 'function') throw new Error('tellus_general_denoise_attenuation_limit_unsupported');
    await callOptionalNative('tellus_general_denoise_attenuation_limit_unsupported', () => this.native.setGeneralDenoiseAttenuationLimitDb!(db));
  }
  async setRecordingNotification(config: RecordingNotificationConfig): Promise<void> {
    await this.ready;
    if (!config.title || config.title.length > 256 || config.contentText.length > 1024) throw new Error('invalid_recording_notification');
    config = { ...config };
    this.notificationConfig = config;
    const revision = ++this.notificationRevision;
    await this.native.setRecordingNotification(config.title, config.contentText, !!config.onPause, !!config.onResume, action => {
      if (this.disposed || revision !== this.notificationRevision) return;
      void this.getAuthorizationStatus().then(status => {
        if (this.disposed || revision !== this.notificationRevision || status.state !== 'authorized' || status.remainingMs <= 0) return;
        if (action === 'pause') config.onPause?.();
        else if (action === 'resume') config.onResume?.();
      }).catch(() => {});
    });
  }
  private checkControl(revision: number): void {
    if (this.disposed || revision !== this.controlRevision) throw new Error('capture_cancelled');
  }
  private async deviceError(error: unknown, source?: AudioDeviceSource): Promise<Error> {
    const failure = error instanceof Error ? error : new Error(String(error));
    if (typeof this.native.getAudioDeviceStatus !== 'function' || this.disposed) return failure;
    try {
      const statuses = JSON.parse(await this.native.getAudioDeviceStatus()) as AudioDeviceStatus[];
      const failures = statuses.filter(status => source === undefined || status.source === source);
      // Reports a permission or selection failure ahead of the unavailable status of another stream stopped with it.
      const deviceStatus = failures.find(status => status.code === 'permission_denied')
        ?? failures.find(status => status.code === 'route_mismatch')
        ?? failures.find(status => status.code === 'unsupported')
        ?? failures.find(status => status.code === 'unavailable');
      if (deviceStatus) Object.assign(failure, { deviceStatus });
    } catch { /* A failed status lookup must not replace the original operation error. */ }
    return failure;
  }
  async playback(samples: Float32Array, nativeRate: number): Promise<void> {
    await this.devicesReady;
    try { await this.native.playback(samples.slice().buffer, nativeRate); }
    catch (error) { throw await this.deviceError(error, 'playback'); }
  }
  async cancelPlayback(): Promise<void> { await this.native.cancelPlayback(); }
  async playbackEncoded(encoded: ArrayBuffer): Promise<void> {
    await this.devicesReady;
    try { await this.native.playbackEncoded(encoded); }
    catch (error) { throw await this.deviceError(error, 'playback'); }
  }
}

/** Each capture owns its own authorization, models, and processing state. Default models are the encrypted resources the SDK copied. */
export class AudioEngine {
  private constructor(private config: AudioCaptureConfig, private assets: NativeEngineAssets) {}
  static async init(config: AudioCaptureConfig = {}, assets?: NativeEngineAssets): Promise<AudioEngine> {
    const gain = gainConfig(config);
    if (gain.speakerGainDb !== 0) throw new Error('tellus_speaker_gain_unsupported');
    for (const id of [config.micDeviceId, config.systemAudioDeviceId, config.playbackDeviceId]) {
      if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.includes('\0'))) throw new Error('invalid_audio_device_id');
    }
    if (config.iosOutputRoute !== undefined && config.iosOutputRoute !== 'speaker' && config.iosOutputRoute !== 'system') throw new Error('invalid_ios_output_route');
    if (config.systemAudioDeviceId !== undefined) throw Object.assign(new Error('audio_device_selection_unsupported'), {
      deviceStatus: { source: 'system_audio', code: 'unsupported', requestedDeviceId: config.systemAudioDeviceId },
    });
    const rate = config.processing?.sampleRate ?? 16_000;
    if (!isExactOutputRate(rate) || (config.processing?.chunkDurationMs ?? 20) !== 20) throw new Error('invalid_processing_config');
    if (usesOpus(config) && !OPUS_SAMPLE_RATES.includes(rate)) throw new Error('opus_sample_rate_unsupported');
    if (config.micEnabled === false || config.speakerEnabled === true || config.enableRawAudio === true) throw new Error('unsupported_mobile_capture_config');
    const mode = denoiseMode(config);
    if (config.closeTalkThresholdDb !== undefined) validateCloseTalkThresholdDb(config.closeTalkThresholdDb);
    if (config.closeTalkHoldMs !== undefined) validateCloseTalkHoldMs(config.closeTalkHoldMs);
    if (config.closeTalkKeepGapDb !== undefined) validateCloseTalkKeepGapDb(config.closeTalkKeepGapDb);
    if (config.closeTalkLevelMarginDb !== undefined) validateCloseTalkLevelMarginDb(config.closeTalkLevelMarginDb);
    if (config.closeTalkLevelMinDbfs !== undefined) validateCloseTalkLevelMinDbfs(config.closeTalkLevelMinDbfs);
    if (config.closeTalkLearnedLevelDbfs !== undefined) validateCloseTalkLearnedLevelDbfs(config.closeTalkLearnedLevelDbfs);
    if (config.denoiseAttenuationLimitDb !== undefined) validateDenoiseAttenuationLimitDb(config.denoiseAttenuationLimitDb);
    if (config.generalDenoiseAttenuationLimitDb !== undefined) validateGeneralDenoiseAttenuationLimitDb(config.generalDenoiseAttenuationLimitDb);
    // Each capture loads one denoise model and an optional VAD model, so the default assets pick only those.
    const encryptedModels = assets?.encryptedModels ?? ['denoise.temc',
      ...((config.vadEnabled ?? true) ? ['vad.temc'] : [])];
    if (!encryptedModels.length || encryptedModels.length > 2 || encryptedModels.some(path => !path)) throw new Error('invalid_encrypted_model_assets');
    return new AudioEngine({ ...config, ...gain, denoiseMode: mode, processing: { ...config.processing }, transport: { ...config.transport }, vad: config.vad ? { ...config.vad } : undefined },
      { encryptedModels: [...encryptedModels] });
  }
  createCapture(): AudioCapture { return new NativeAudioCapture(this.config, this.assets); }
}
