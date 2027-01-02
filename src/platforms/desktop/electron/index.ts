export { ScreenCaptureProcess, SCREEN_CAPTURE_PROTOCOL_VERSION } from '../../../screen/desktop/electron/screen-capture-process.js';
export { ScreenImageProcess } from '../../../screen/desktop/electron/screen-image-process.js';
export type { ScreenImage, ScreenImagesConfig, ScreenImageLaunchOptions } from '../../../screen/desktop/electron/screen-image-process.js';
export * from '../../../stream/desktop/electron/stream-host-process.js';
export type { ScreenCaptureStartConfig, ScreenCaptureLaunchOptions, ScreenCaptureEvent, RecordingAudioCapture, RecordingAudioSource } from '../../../screen/desktop/electron/screen-capture-process.js';
export type { CaptureResult as ScreenCaptureResult, CaptureError as ScreenCaptureError, SessionConfig as ScreenSessionConfig, RecordingOutput, RecordingAudioMetadata, SessionSnapshot, CaptureCapabilities, SourceRequest, OutputTarget } from '../../../screen/client/types.js';
import { arch as osArch, platform as osPlatform, release as osRelease } from 'node:os';
import { gainConfig, validateGainDb, type AutoGainControlConfig } from '../../../bindings/typescript/audio-gain.js';
export type { AutoGainControlConfig } from '../../../bindings/typescript/audio-gain.js';
import { enabledFeatures, sendClientIdentity, type EngineFeature, type IdentifyClientOptions, type IdentifyClientSocket } from '../../../bindings/typescript/client-identity.js';
export type { EngineFeature, IdentifyClientOptions, IdentifyClientSocket } from '../../../bindings/typescript/client-identity.js';
import type { AudioDeviceSource, AudioDeviceStatus, AudioDeviceListResult } from '../../../bindings/typescript/audio-devices.js';
export type { AudioDeviceSource, AudioDeviceInfo, AudioDeviceStatus, AudioDeviceListResult, AudioDeviceOperationError } from '../../../bindings/typescript/audio-devices.js';
import type { SpeechDetectionEvent } from '../../../bindings/typescript/speech-detection.js';
export type { SpeechDetectionEvent } from '../../../bindings/typescript/speech-detection.js';

import { MicrophoneFallbackController, validateMicrophoneFallbackConfig, type BrowserMicrophoneDriver } from './microphone-fallback.js';
import type { BrowserMicrophoneError } from './renderer-contracts.js';
export type { BrowserMicrophoneDriver } from './microphone-fallback.js';
export type { BrowserMicrophoneError, BrowserMicrophoneFrame, BrowserMicrophoneRequest } from './renderer-contracts.js';
import { readHardware } from './hardware.js';
import { prepareEngineRuntime } from './runtime/engine-runtime.js';
import { waitForCaptureTransition } from './capture-transition.js';
import type { EngineAuthorizationRequest, EngineAuthorizationStatus } from '../../../bindings/typescript/authorization/contracts.js';

export interface AudioProcessingConfig {
  /**
   * Engine output rate: what the caller receives (chunks, payloads, rawAudio.mixed, sample clocks). Default 16000.
   * This is not the device capture rate: the internal pipeline always runs at 48 kHz and any device rate is resampled.
   * Must be within 8000..=192000 Hz and give a whole number of samples per chunkDurationMs chunk.
   * Opus supports only 8000, 12000, 16000, 24000, or 48000 Hz; use pcm_s16le or pcm_f32le for other rates.
   */
  sampleRate?: number;
  chunkDurationMs?: number;
}

export interface AudioTransportConfig {
  codec?: 'opus' | 'pcm_s16le' | 'pcm_f32le';
  bitrateBps?: number;
}

export type AudioTrackSource =
  | 'microphone'
  | 'screen_share_audio'
  | 'system_audio'
  | 'microphone_speaker_mix';

/** Audio capture configuration. */
export interface AudioCaptureConfig {
  /** Omit to follow the OS default input. */
  micDeviceId?: string;
  /** Output ID to capture system audio from. */
  systemAudioDeviceId?: string;
  /** The desktop engine playback path is not supported. */
  playbackDeviceId?: string;
  /** iOS only. Unsupported on desktop. */
  iosOutputRoute?: 'speaker' | 'system';
  /** Enables microphone capture. Native default is true. */
  micEnabled?: boolean;
  /** Enables speaker/system-audio capture. Native default is false. */
  speakerEnabled?: boolean;
  /** Per-session digital microphone gain, -60..12 dB. Default 0; never changes OS volume. */
  micGainDb?: number;
  /** Captured system audio gain, -60..12 dB. Default 0; does not change playback volume. */
  speakerGainDb?: number;
  /**
   * OS input volume applied while the microphone is open: finite 0..1, or 'system' to leave the OS level alone.
   * Engine default is 1 (maximum). The original level is restored when the microphone stream closes; a level the user
   * changes in the OS during capture is kept.
   */
  micInputVolume?: MicInputVolume;
  enableMicrophoneFallback?: boolean;
  autoGainControl?: AutoGainControlConfig;
  /** Includes synchronized PCM16 raw frames in chunk.rawAudio. */
  enableRawAudio?: boolean;
  /** Queued audio budget: integer 500..10000 ms, default 5000; payload cap 32MiB. */
  deliveryBufferDurationMs?: number;
  /** Enables denoise. Native default is true. */
  denoiseEnabled?: boolean;
  /**
   * Denoise output policy. Native default is 'close_talk'. Surrounding spaces and case are ignored; unknown values throw.
   * 'close_talk' adds a near-speech gate that turns far sound into exact silence, delays the microphone by 300 ms more,
   * and limits noise attenuation to at most 12 dB. 'general' keeps the denoise model output with no attenuation limit.
   * Both apply to the microphone only and leave rawAudio.mic unchanged.
   * With denoiseEnabled: false the gate is off too.
   */
  denoiseMode?: 'close_talk' | 'general';
  /** close_talk gate open threshold in dB, finite 0..=60, engine default 30. Changeable at runtime with setCloseTalkThresholdDb. */
  closeTalkThresholdDb?: number;
  /** close_talk noise attenuation limit in dB (positive magnitude), finite 0..=60, engine default 12. The engine mixes the input back at 10^(-db/20). Changeable at runtime with setDenoiseAttenuationLimitDb; general mode stays unlimited. */
  denoiseAttenuationLimitDb?: number;
  /** General-mode noise attenuation limit in dB (positive magnitude), finite 0..=60, or null (default) for unlimited. In 'general' denoise mode the engine mixes the noisy input back at 10^(-db/20). Does not affect close_talk. Changeable at runtime with setGeneralDenoiseAttenuationLimitDb. Requires engine v0.4.8+. */
  generalDenoiseAttenuationLimitDb?: number | null;
  /** close_talk hold time in ms after open evidence ends, finite 0..=2000, engine default 250. Changeable at runtime with setCloseTalkHoldMs. */
  closeTalkHoldMs?: number;
  /** close_talk keep gap in dB: an open gate stays open while lsnr holds closeTalkThresholdDb minus this. Finite 0..=20, engine default 4. Changeable at runtime with setCloseTalkKeepGapDb. */
  closeTalkKeepGapDb?: number;
  /** close_talk level margin in dB: a 200 ms level within this of the learned level is open evidence. Finite 0..=20, engine default 2. Changeable at runtime with setCloseTalkLevelMarginDb. */
  closeTalkLevelMarginDb?: number;
  /** close_talk level assist floor in dBFS: the level assist is used only when the learned level is at or above this. Finite -100..=0, engine default -20. Lowering it (e.g. -32 for 15-30 cm use) lets the assist work for quieter learned voices, but far or quiet voices, or loud noise surviving the 12 dB attenuation limit, may open the gate. Changeable at runtime with setCloseTalkLevelMinDbfs. Requires engine v0.4.9+. */
  closeTalkLevelMinDbfs?: number;
  /** Learned close_talk speech level (dBFS) to start from, e.g. a previous capture's getStatus().closeTalkLearnedLevelDbfs. Finite -100..=0, or null (default) for none. */
  closeTalkLearnedLevelDbfs?: number | null;
  /** Enables the native VAD gate. Native default is false. */
  vadEnabled?: boolean;
  /** Processing/mixer settings. */
  processing?: AudioProcessingConfig;
  /** Final transport payload settings. Native default is { codec: "opus" }. */
  transport?: AudioTransportConfig;
}

export interface VADConfig {
  /** Speech start threshold for the VAD model probability. */
  vadPositiveThreshold?: number;
  /** Speech end threshold for the VAD model probability. */
  vadNegativeThreshold?: number;
  /** Compatibility value. The VAD model does not use RMS for speech decisions. */
  vadRmsThreshold?: number;
  /** Keep the gate open for this long after the last speech frame. */
  vadSilenceDurationMs?: number;
  /** Keep this much pre-speech context inside the VAD gate. */
  vadPreSpeechBufferMs?: number;
}

export interface AudioCaptureSpan {
  offset: number;
  sampleCount: number;
  /** Decimal monotonic nanoseconds in captureClock's domain. */
  capturedAtNs: string;
}

export interface RawAudioFrame {
  /** PCM16 little-endian audio bytes. */
  data: Buffer;
  /** mic/speaker raw uses the original device sample rate; mixed raw uses processing sample rate. */
  sampleRate: number;
  /** mic/speaker raw sample cursor is based on the original device stream. */
  sample: number;
  /** Unix epoch timestamp in milliseconds. */
  timestamp: number;
  /** RMS level, 0.0 to 1.0. */
  rms: number;
  captureClock?: 'windows-qpc' | 'macos-monotonic' | null;
  captureSpans?: AudioCaptureSpan[] | null;
}

export interface RawAudioBundle {
  /** Microphone PCM16 frame at the original microphone device sample rate, or null when inactive. */
  mic?: RawAudioFrame | null;
  /** Speaker PCM16 frame at the original speaker device sample rate, or null when disabled or temporarily unavailable. */
  speaker?: RawAudioFrame | null;
  /** Mixed PCM16 frame at the configured processing sample rate, or null unless both sources are enabled. */
  mixed?: RawAudioFrame | null;
}

export interface AudioData {
  /** Microphone output payload. Filled for mic-only and mixed output. */
  microphone?: Buffer;
  /** System-audio output payload. Filled for speaker-only output. */
  system_audio?: Buffer;
  /** macOS ScreenCaptureKit fallback speaker-only output payload. */
  screen_share_audio?: Buffer;
  /** Speaker component payload for mixed output. */
  speaker?: Buffer;
  /** Mixed output payload. */
  mixed?: Buffer;
}

export type AudioDiscontinuityReason = 'consumer_lag' | 'native_overrun' | 'device_gap' | 'input_held';

export interface AudioDiscontinuity {
  reason: AudioDiscontinuityReason;
  droppedChunks: number;
  droppedSamples: number;
  /** First missing processing sample, inclusive. */
  fromSample: number;
  /** End of the missing processing sample range, exclusive. */
  toSample: number;
}

export interface AudioChunk {
  /** Final transport payloads keyed by source. */
  data: AudioData;
  /** Source label for the primary final transport payload. */
  trackSource: AudioTrackSource;
  /** Codec used for the final transport payloads in data. */
  codec: 'opus' | 'pcm_s16le' | 'pcm_f32le';
  sampleRate: number;
  /** Number of samples per channel in this transport chunk. */
  sampleCount: number;
  /** Valid input prefix; an encoder tail can contain padding after this sample. */
  validSampleCount?: number | null;
  /** Duration covered by this transport chunk in milliseconds. */
  durationMs: number;
  sample: number;
  timestamp: number;
  rms: number;
  /** Present on VAD gate transition chunks. */
  gateEvent?: string;
  /** Present when VAD is enabled. RMS measured on the VAD input chunk. */
  vadRms?: number;
  /** Present only when enableRawAudio is true. */
  rawAudio?: RawAudioBundle;
  /** Output order within the current capture session, starting at zero. */
  sequence?: number;
  /** Missing sample range immediately before this delivered chunk. */
  discontinuity?: AudioDiscontinuity;
  /** Decisions of the microphone close_talk gate hops behind this chunk's microphone audio; null when the gate did not process it. Absent on native engines without close-talk tuning support. */
  closeTalkGate?: CloseTalkGateDiagnostics | null;
}

/** Summary of the close_talk gate's 10 ms hops behind a chunk's microphone audio, aligned with that audio (the 300 ms gate hold is accounted for). */
export interface CloseTalkGateDiagnostics {
  /** Whether the last hop was open. */
  open: boolean;
  /** Fraction of the chunk's hops that were open, 0..1. */
  openRatio: number;
  /** 200 ms average lsnr (dB) at the last hop; null until the window fills. */
  lsnrDb: number | null;
  /** 200 ms level (dBFS) at the last hop; null until the window fills. */
  levelDbfs: number | null;
  /** Learned level (dBFS) the gate used for the last hop; null when none. */
  learnedLevelDbfs: number | null;
}

export interface RecordingBufferBatch {
  chunks: AudioChunk[];
  queuedChunks: number;
  capacityChunks: number;
  capacityBytes: number;
  droppedChunks: number;
  droppedSamples: number;
  error?: string | null;
}

export interface CaptureStatus {
  engineVersion: string;
  deviceStatus?: AudioDeviceStatus[];
  microphoneBackend?: 'native' | 'browser_pending' | 'browser' | 'stopped';
  microphoneInputGeneration?: number;
  microphoneFallbackReason?: string;
  microphoneLastInputAt?: number;
  browserMicrophoneDroppedSamples?: number;
  state: string;
  micThreadAlive: boolean;
  speakerThreadAlive: boolean;
  mixerThreadAlive: boolean;
  /**
   * Microphone denoise state. On engines with setDenoiseEnabled (v0.4.12+) this is the requested state: false as soon as a disable call returns,
   * true once an enable resolves, and false after a start whose model load failed.
   */
  denoiseActive: boolean;
  /** True while uplink input is held by holdInput(). Absent on native engines without input hold support. */
  inputHeld?: boolean;
  /** Applied close_talk gate open threshold (dB). Absent on native engines without close-talk threshold support. */
  closeTalkThresholdDb?: number;
  /** Applied close_talk noise attenuation limit (dB). Absent on native engines without denoise attenuation limit support. */
  denoiseAttenuationLimitDb?: number;
  /** Applied general-mode attenuation limit (dB), null when unlimited. Absent on native engines without general-mode attenuation limit support. */
  generalDenoiseAttenuationLimitDb?: number | null;
  /** Stored close_talk hold time (ms). Absent on native engines without close-talk hold support. */
  closeTalkHoldMs?: number;
  /** Stored close_talk keep gap (dB). Absent on native engines without close-talk keep gap support. */
  closeTalkKeepGapDb?: number;
  /** Stored close_talk level margin (dB). Absent on native engines without close-talk level margin support. */
  closeTalkLevelMarginDb?: number;
  /** Stored close_talk level assist floor (dBFS). Absent on native engines without close-talk level minimum support. */
  closeTalkLevelMinDbfs?: number;
  /** Learned level (dBFS, self-learned or injected) the gate uses, the stored injected value while no gate runs, or null. Kept after stop. Absent on native engines without close-talk learned level support. */
  closeTalkLearnedLevelDbfs?: number | null;
  /** True only when closeTalkLearnedLevelDbfs comes from self-learning. Absent on native engines without close-talk learned level support. */
  closeTalkLevelLearned?: boolean;
  aecActive: boolean;
  vadEnabled: boolean;
  vadReady: boolean;
  vadMode: 'silero' | 'disabled';
  vadGateState: 'open' | 'closed';
  vadProbability: number;
  vadRms: number;
  vadIsSpeech: boolean;
  vadPositiveThreshold: number;
  vadNegativeThreshold: number;
  vadRmsThreshold: number;
  vadSilenceDurationMs: number;
  vadPreSpeechBufferMs: number;
  deliveryQueueCapacityChunks: number;
  deliveryQueueSizeChunks: number;
  deliveryQueueHighWatermarkChunks: number;
  deliveryDroppedChunks: number;
  deliveryDroppedSamples: number;
  deliveryNotificationPending: boolean;
  deliveryQueueCapacityBytes?: number;
  deliveryQueueSizeBytes?: number;
  deliveryQueueDurationMs?: number;
  deliveryLagging?: boolean;
  deliveryLagWarningCount?: number;
  rawQueueCapacityMs: number;
  rawMicQueueSamples: number;
  rawSpeakerQueueSamples: number;
  rawMicDroppedSamples: number;
  rawSpeakerDroppedSamples: number;
}

export interface CaptureError {
  engineVersion?: string;
  operation?: string;
  retryAttempt?: number;
  retryDelayMs?: number;
  deviceStatus?: AudioDeviceStatus;
  code?: string;
  stage?: 'capture' | 'model' | 'processing' | 'encoding' | 'authorization';
  inputGeneration?: number;
  source: string;
  message: string;
  recoverable: boolean;
}

export interface MicActiveApp {
  processId: number;
  appName: string;
  bundleId?: string;
}

/** Meeting app ID exposed by the SDK for manual microphone sync. */
export type MeetingAppId =
  | 'zoom'
  | 'google_meet'
  | 'discord'
  | 'webex'
  | 'slack';
export type MeetingSyncMode = 'off' | 'auto' | 'manual';
export type MeetingSyncStateName = 'off' | 'idle' | 'needs_link' | 'synced' | 'lost';
export type MeetingSyncReason =
  | 'accessibility_permission'
  | 'control_not_found'
  | 'unknown_label'
  | 'app_not_running'
  | 'read_failed'
  /** The meeting view is not visible, so the value cannot be trusted (minimized window, background tab, covered Safari window, and so on). */
  | 'meeting_hidden';
export type MeetingAudioState = 'unmuted' | 'muted' | 'telephone' | 'not_joined';

/** An app using the microphone, plus its app ID if it is a meeting app that can be synced. */
export interface MeetingCandidate extends MicActiveApp {
  appId?: MeetingAppId;
}

/** Meeting app mute item titles to add to the engine's default label table. Each list name is the meeting app state when that title is shown. */
export interface MeetingAudioLabels {
  unmuted?: string[];
  muted?: string[];
  telephone?: string[];
  notJoined?: string[];
}

export interface MeetingSyncOptions {
  mode: MeetingSyncMode;
  /** Required when mode is manual. */
  targetAppId?: MeetingAppId;
  /** 100 to 2000, default 250. */
  pollIntervalMs?: number;
  /** 0 to 60000, default 5000. */
  unknownGraceMs?: number;
  labels?: MeetingAudioLabels;
}

export interface MeetingSyncEvent {
  state: MeetingSyncStateName;
  mode: MeetingSyncMode;
  appId?: MeetingAppId;
  reason?: MeetingSyncReason;
  meetingAudio?: MeetingAudioState;
  /** Last mute item title read (for diagnostics). */
  controlTitle?: string;
  /** Microphone mute actually applied. */
  micMuted: boolean;
  /** True while the meeting app decides the microphone (synced or lost). setMicMuted then throws mic_sync_active. */
  micControlled: boolean;
  observedAtMs: number;
}

export type MeetingSyncCallback = (err: Error | null, event: MeetingSyncEvent) => unknown;

export interface AudioEngineDenoiseInitStatus {
  enabled: boolean;
  active: boolean;
  reused: boolean;
  model: string;
  /** Applied denoiseMode. */
  mode: string;
  modelDir?: string;
  sampleRateHz: number;
  preparedInstances: number;
  warmupMs: number;
}

export interface AudioEngineVadInitStatus {
  enabled: boolean;
  active: boolean;
  ready: boolean;
  reused: boolean;
  model: string;
  modelDir?: string;
  sampleRateHz: number;
  warmupMs: number;
}

export interface AudioEngineDspInitStatus {
  enabled: boolean;
  dcRemovalEnabled: boolean;
  hpfEnabled: boolean;
  micAgc2Enabled: boolean;
  limiterEnabled: boolean;
}

export interface AudioEngineInitStatus {
  initialized: boolean;
  reused: boolean;
  modelsPreloaded: boolean;
  processingSampleRate: number;
  chunkDurationMs: number;
  denoise: AudioEngineDenoiseInitStatus;
  vad: AudioEngineVadInitStatus;
  dsp: AudioEngineDspInitStatus;
}

export interface AudioEngineModelsPreloadStatus {
  denoise: AudioEngineDenoiseInitStatus;
  vad: AudioEngineVadInitStatus;
}

export interface AudioEngineInitOptions {
  preloadModels?: boolean;
}

export type CapturePermissionRequest = 'microphone' | 'speaker';
export type CapturePermissionScope = 'microphone' | 'system_audio' | 'screen_recording' | 'none';
export type CapturePermissionBackend =
  | 'cpal_microphone'
  | 'core_audio_tap'
  | 'screen_capture_kit'
  | 'wasapi_loopback'
  | 'pulseaudio_monitor'
  | 'unsupported';
export type CapturePermissionStatus =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown';

export interface CapturePermissionRawResult {
  api: string;
  value?: boolean | null;
  statusCode?: number | null;
  errorCode?: number | null;
  errorDomain?: string | null;
  errorMessage?: string | null;
}

export interface CapturePermissionCheckResult {
  granted: boolean;
  request: CapturePermissionRequest;
  permissionScope: CapturePermissionScope;
  trackSource?: AudioTrackSource | null;
  backend: CapturePermissionBackend;
  status: CapturePermissionStatus;
  message: string;
  error?: string;
  reason?: string;
  probeStage?: string;
  elapsedMs?: number;
  captureHealth?: 'ready' | 'silent' | 'failed' | 'not-run' | null;
  captureReady?: boolean;
  captureError?: string;
  rawStatus?: string;
  rawResult?: CapturePermissionRawResult;
  capabilityStatus?: string;
  capabilityResult?: CapturePermissionRawResult;
}

export interface PermissionOpenResult {
  opened: boolean;
  error?: string;
}

export interface MicrophonePermissionOpenResult extends PermissionOpenResult {}
export interface SystemAudioPermissionOpenResult extends PermissionOpenResult {}
export interface ScreenCapturePermissionOpenResult extends PermissionOpenResult {}
export interface AccessibilityPermissionOpenResult extends PermissionOpenResult {}

export interface CameraDeviceInfo {
  /** Pass this ID to a camera recording's source.deviceId. */
  id: string;
  name: string;
  isDefault: boolean;
}

export interface CameraPermissionCheckResult {
  granted: boolean;
  request: 'camera';
  permissionScope: 'camera';
  backend: 'av_capture' | 'media_capture' | 'unsupported';
  status: CapturePermissionStatus;
  message: string;
  error?: string;
  rawStatus?: string;
  rawResult?: CapturePermissionRawResult;
}

export interface CameraPermissionOpenResult extends PermissionOpenResult {}

/** Result of checking the Accessibility permission needed to read the meeting app's window. */
export interface AccessibilityPermissionCheckResult {
  /** True if the meeting app's window can be read. Also true on platforms that need no permission. */
  granted: boolean;
  /** Whether this platform needs the Accessibility permission (true only on macOS). */
  required: boolean;
  /** macOS cannot tell not-yet-granted from denied, so both are denied. */
  status: 'granted' | 'denied' | 'not-required';
  message: string;
}

export type ErrorCallback = (err: Error | null, arg: CaptureError) => unknown;
export type AudioChunkCallback = (err: Error | null, arg: AudioChunk) => unknown;
/** A terminal error is delivered once with no event. */
export type SpeechDetectionCallback = (err: Error | null, event?: SpeechDetectionEvent) => unknown;

const { nativeBinding } = prepareEngineRuntime();

const {
  AudioCapture: NativeAudioCapture,
  SpeechDetector: NativeSpeechDetector,
  listAudioDevices: nativeListAudioDevices,
  listMicDevices: nativeListMicDevices,
  listSpeakerDevices: nativeListSpeakerDevices,
  isSpeakerCaptureSupported: nativeIsSpeakerCaptureSupported,
  probeMicCapture: nativeProbeMicCapture,
  checkMicCapturePermission: nativeCheckMicCapturePermission,
  checkMicCapturePermissionInfo: nativeCheckMicCapturePermissionInfo,
  checkMicCapturePermissionInfoAsync: nativeCheckMicCapturePermissionInfoAsync,
  checkSpeakerCapturePermissionInfo: nativeCheckSpeakerCapturePermissionInfo,
  probeSpeakerCapturePermissionInfo: nativeProbeSpeakerCapturePermissionInfo,
  requestInitialMicrophonePermissionOpen: nativeRequestInitialMicrophonePermissionOpen,
  requestMicrophonePermission: nativeRequestMicrophonePermission,
  requestInitialSystemAudioPermissionOpen: nativeRequestInitialSystemAudioPermissionOpen,
  requestSystemAudioPermission: nativeRequestSystemAudioPermission,
  requestScreenCapturePermission: nativeRequestScreenCapturePermission,
  checkCameraCapturePermissionInfo: nativeCheckCameraCapturePermissionInfo,
  requestInitialCameraPermissionOpen: nativeRequestInitialCameraPermissionOpen,
  requestCameraPermission: nativeRequestCameraPermission,
  listCameraDevices: nativeListCameraDevices,
  checkAccessibilityPermissionInfo: nativeCheckAccessibilityPermissionInfo,
  requestAccessibilityPermission: nativeRequestAccessibilityPermission,
  getMicActiveApps: nativeGetMicActiveApps,
  getMeetingCandidates: nativeGetMeetingCandidates,
  getDefaultInputDevice: nativeGetDefaultInputDevice,
  getDefaultSpeakerDevice: nativeGetDefaultSpeakerDevice,
  isBuiltInSpeaker: nativeIsBuiltInSpeaker,
  init: nativeInit,
  initLogging: nativeInitLogging,
  configureLogging: nativeConfigureLogging,
} = nativeBinding;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeVadStatus(status: Record<string, unknown>): AudioEngineVadInitStatus {
  const vad = isRecord(status.vad) ? status.vad : {};
  const enabled = Boolean(vad.enabled ?? vad.ready ?? false);
  return {
    enabled,
    active: Boolean(vad.active ?? vad.ready ?? enabled),
    ready: Boolean(vad.ready ?? vad.active ?? false),
    reused: Boolean(vad.reused ?? false),
    model: typeof vad.model === 'string' ? vad.model : 'vad',
    modelDir: typeof vad.modelDir === 'string' ? vad.modelDir : undefined,
    sampleRateHz: typeof vad.sampleRateHz === 'number' ? vad.sampleRateHz : 16000,
    warmupMs: typeof vad.warmupMs === 'number' ? vad.warmupMs : 0,
  };
}

function normalizeInitStatus(status: AudioEngineInitStatus): AudioEngineInitStatus {
  const record = status as unknown as Record<string, unknown>;
  const denoise = isRecord(record.denoise) ? record.denoise : {};
  const vad = normalizeVadStatus(record);
  const modelsPreloaded =
    typeof record.modelsPreloaded === 'boolean'
      ? record.modelsPreloaded
      : Boolean(denoise.active ?? vad.ready ?? vad.active);

  return {
    ...status,
    modelsPreloaded,
    vad,
  };
}

function normalizeModelsPreloadStatus(status: AudioEngineModelsPreloadStatus): AudioEngineModelsPreloadStatus {
  const record = status as unknown as Record<string, unknown>;
  return {
    denoise: (isRecord(record.denoise) ? record.denoise : {}) as unknown as AudioEngineDenoiseInitStatus,
    vad: normalizeVadStatus(record),
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizePermissionOpenResult(value: unknown): PermissionOpenResult {
  if (isRecord(value) && typeof value.opened === 'boolean') {
    const result: PermissionOpenResult = { opened: value.opened };
    if (typeof value.error === 'string') {
      result.error = value.error;
    }
    return result;
  }

  return { opened: Boolean(value) };
}

function callPermissionOpen(request: () => unknown): PermissionOpenResult {
  try {
    return normalizePermissionOpenResult(request());
  } catch (error) {
    return {
      opened: false,
      error: errorText(error),
    };
  }
}

function darwinMajorVersion(): number {
  return Number.parseInt(osRelease().split('.')[0] ?? '', 10);
}

function speakerPermissionDetails(): {
  backend: CapturePermissionBackend;
  permissionScope: CapturePermissionScope;
  trackSource: AudioTrackSource | null;
} {
  if (process.platform === 'darwin') {
    const darwinMajor = darwinMajorVersion();
    if (Number.isFinite(darwinMajor) && darwinMajor >= 23) {
      return {
        backend: 'core_audio_tap',
        permissionScope: 'system_audio',
        trackSource: 'system_audio',
      };
    }
    return {
      backend: 'screen_capture_kit',
      permissionScope: 'screen_recording',
      trackSource: 'screen_share_audio',
    };
  }
  if (process.platform === 'win32') {
    return {
      backend: 'wasapi_loopback',
      permissionScope: 'none',
      trackSource: 'system_audio',
    };
  }
  if (process.platform === 'linux') {
    return {
      backend: 'pulseaudio_monitor',
      permissionScope: 'none',
      trackSource: 'system_audio',
    };
  }
  return {
    backend: 'unsupported',
    permissionScope: 'none',
    trackSource: null,
  };
}

function permissionStatus(
  granted: boolean,
  backend: CapturePermissionBackend,
): CapturePermissionStatus {
  if (granted) {
    return 'granted';
  }
  return backend === 'unsupported' ? 'unknown' : 'denied';
}

function speakerPermissionUnknownResult(
  message: string,
  reason: string,
  api: string,
): CapturePermissionCheckResult {
  const details = speakerPermissionDetails();
  return {
    granted: false,
    request: 'speaker',
    permissionScope: details.permissionScope,
    trackSource: null,
    backend: details.backend,
    status: 'unknown',
    message,
    reason,
    captureHealth: 'not-run',
    captureReady: false,
    rawStatus: 'Unavailable',
    rawResult: {
      api,
      value: null,
    },
  };
}

function normalizePermissionResult(
  request: CapturePermissionRequest,
  value: unknown,
): CapturePermissionCheckResult {
  if (isRecord(value) && typeof value.granted === 'boolean') {
    return value as unknown as CapturePermissionCheckResult;
  }

  const granted = Boolean(value);
  if (request === 'microphone') {
    const status = permissionStatus(granted, 'cpal_microphone');
    return {
      granted,
      request,
      permissionScope: 'microphone',
      trackSource: granted ? 'microphone' : null,
      backend: 'cpal_microphone',
      status,
      message: granted
        ? 'Microphone capture permission is granted and the microphone capture stream can be opened.'
        : 'Microphone capture permission is denied or the microphone capture stream cannot be opened.',
      rawStatus: granted ? 'BooleanTrue' : 'BooleanFalse',
      rawResult: {
        api: 'legacy.boolean_permission_check',
        value: granted,
      },
    };
  }

  return speakerPermissionUnknownResult(
    'The native speaker permission API returned an invalid structured result.',
    'invalid-structured-permission-result',
    'sdk.speaker.permission_check',
  );
}

function permissionFailureResult(
  request: CapturePermissionRequest,
  error: unknown,
): CapturePermissionCheckResult {
  const message = errorText(error);
  const lower = message.toLowerCase();
  const failedStatus: CapturePermissionStatus = lower.includes('stale')
    ? 'unknown'
    : lower.includes('unsupported') || lower.includes('not supported')
      ? 'unknown'
      : lower.includes('restricted')
        ? 'restricted'
        : lower.includes('not determined') || lower.includes('not-determined')
          ? 'not-determined'
          : lower.includes('denied')
            ? 'denied'
            : 'unknown';

  if (request === 'microphone') {
    return {
      granted: false,
      request,
      permissionScope: 'microphone',
      trackSource: null,
      backend: 'cpal_microphone',
      status: failedStatus,
      message: 'Microphone capture permission check failed.',
      error: message,
      rawStatus: 'Exception',
      rawResult: {
        api: 'sdk.microphone.permission_check',
        errorMessage: message,
      },
    };
  }

  const details = speakerPermissionDetails();
  return {
    granted: false,
    request,
    permissionScope: details.permissionScope,
    trackSource: null,
    backend: details.backend,
    status: failedStatus,
    message: 'Speaker capture permission check failed.',
    error: message,
    rawStatus: 'Exception',
    rawResult: {
      api: 'sdk.speaker.permission_check',
      errorMessage: message,
    },
  };
}

function callPermissionCheck(
  request: CapturePermissionRequest,
  check: () => unknown,
): CapturePermissionCheckResult {
  try {
    return normalizePermissionResult(request, check());
  } catch (error) {
    return permissionFailureResult(request, error);
  }
}

function callNativeMicPermissionCheck(): unknown {
  if (typeof nativeCheckMicCapturePermissionInfo === 'function') {
    return nativeCheckMicCapturePermissionInfo();
  }
  if (typeof nativeCheckMicCapturePermission === 'function') {
    return nativeCheckMicCapturePermission();
  }
  throw new Error('Native microphone permission check is not available.');
}

function callNativeSpeakerPermissionCheck(): unknown {
  if (typeof nativeCheckSpeakerCapturePermissionInfo === 'function') {
    return nativeCheckSpeakerCapturePermissionInfo();
  }
  return speakerPermissionUnknownResult(
    'The native structured speaker permission check API is not available.',
    'structured-permission-api-unavailable',
    'sdk.speaker.permission_check',
  );
}

function callNativeSpeakerPermissionProbe(): unknown {
  if (typeof nativeProbeSpeakerCapturePermissionInfo === 'function') {
    return nativeProbeSpeakerCapturePermissionInfo();
  }
  return speakerPermissionUnknownResult(
    'The native structured speaker permission probe API is not available.',
    'structured-permission-api-unavailable',
    'sdk.speaker.permission_probe',
  );
}

/** Delivers support failures as structured errors within the existing return contract. */
function validateDeviceSelection(config?: AudioCaptureConfig | null): void {
  if (config?.playbackDeviceId !== undefined || config?.iosOutputRoute !== undefined) {
    throw Object.assign(new Error('Desktop playback device selection is unsupported'), {
      deviceStatus: { source: 'playback', code: 'unsupported', requestedDeviceId: config.playbackDeviceId },
    });
  }
  const selected = config?.micDeviceId !== undefined ? { source: 'microphone', id: config.micDeviceId }
    : config?.systemAudioDeviceId !== undefined ? { source: 'system_audio', id: config.systemAudioDeviceId } : undefined;
  if (!selected) return;
  if (typeof nativeListAudioDevices !== 'function') {
    throw Object.assign(new Error('Native audio device selection is unsupported'), {
      deviceStatus: { source: selected.source, code: 'unsupported', requestedDeviceId: selected.id },
    });
  }
}

/** Distinguishes a failed listing from a valid empty list. */
export async function listAudioDevices(source: AudioDeviceSource): Promise<AudioDeviceListResult> {
  if (!['microphone', 'system_audio', 'playback'].includes(source)) throw new Error('Invalid audio device source');
  if (typeof nativeListAudioDevices !== 'function') return { status: { source, code: 'unsupported' }, devices: [] };
  return nativeListAudioDevices(source);
}

const MEETING_SYNC_UNSUPPORTED = 'meeting_sync_unsupported: install a native engine with meeting app sync support';

/** OS microphone input volume request: 0..1, or 'system' to keep the OS setting. */
export type MicInputVolume = number | 'system';

function validateMicInputVolume(volume: unknown): MicInputVolume {
  if (volume === 'system') return volume;
  if (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) {
    throw new Error('invalid_mic_input_volume');
  }
  return volume;
}

export class AudioCapture {
  #native: any;
  #transition = 0;
  #vadEnabled: boolean;
  readonly #aecEnabled: boolean;
  #fallback?: MicrophoneFallbackController;
  #errorCallback?: ErrorCallback;
  #fallbackErrorCallback?: ErrorCallback;
  // The engine releases the sync callback on stop, so it is kept here to register again before the next start.
  #meetingSyncCallback?: MeetingSyncCallback;

  constructor(config?: AudioCaptureConfig | null) {
    validateMicrophoneFallbackConfig(config);
    validateDeviceSelection(config);
    if (config?.micInputVolume !== undefined) validateMicInputVolume(config.micInputVolume);
    const gain = gainConfig(config ?? {});
    this.#native = new NativeAudioCapture({ ...config, ...gain });
    this.#vadEnabled = config?.vadEnabled ?? false;
    // The desktop engine has no echo-cancellation setting: it cancels echo when it captures both sources.
    this.#aecEnabled = (config?.micEnabled ?? true) && (config?.speakerEnabled ?? false);
    if (config?.micInputVolume !== undefined) this.#requireMicInputVolumeSupport();
    if (config?.micGainDb !== undefined || config?.speakerGainDb !== undefined || config?.autoGainControl !== undefined) this.#requireGainSupport();
    if (config?.closeTalkThresholdDb !== undefined) this.#requireCloseTalkThresholdSupport();
    if (config?.denoiseAttenuationLimitDb !== undefined) this.#requireDenoiseAttenuationLimitSupport();
    // null is the engine default (unlimited), so only a value requires the setter.
    if (config?.generalDenoiseAttenuationLimitDb != null) this.#requireGeneralDenoiseAttenuationLimitSupport();
    if (config?.closeTalkHoldMs !== undefined) this.#requireCloseTalkHoldSupport();
    if (config?.closeTalkKeepGapDb !== undefined) this.#requireCloseTalkKeepGapSupport();
    if (config?.closeTalkLevelMarginDb !== undefined) this.#requireCloseTalkLevelMarginSupport();
    // -20 is the engine default, so only another value requires the setter.
    if (config?.closeTalkLevelMinDbfs !== undefined && config.closeTalkLevelMinDbfs !== -20) this.#requireCloseTalkLevelMinSupport();
    // null is the engine default (no learned level), so only a value requires the setter.
    if (config?.closeTalkLearnedLevelDbfs != null) this.#requireCloseTalkLearnedLevelSupport();
    if (config?.deliveryBufferDurationMs !== undefined &&
        typeof this.#native.getStatus().deliveryQueueCapacityBytes !== 'number') {
      throw new Error('delivery_buffer_unsupported: install a native engine with configurable delivery retention');
    }
    if (config?.enableMicrophoneFallback) {
      if (typeof this.#native.prepareBrowserMicrophone !== 'function' ||
          typeof this.#native.pushBrowserMicrophonePcm !== 'function') {
        throw new Error('microphone_fallback_unsupported: install a browser-input-enabled native engine');
      }
      this.#fallback = new MicrophoneFallbackController(this.#native,
        (error, captureError) => this.#errorCallback?.(error, captureError));
      this.#fallbackErrorCallback = AudioCapture.#createFallbackErrorCallback(new WeakRef(this));
      this.#native.onError(this.#fallbackErrorCallback);
    }
  }

  static #createFallbackErrorCallback(reference: WeakRef<AudioCapture>): ErrorCallback {
    return (error, captureError) => {
      const capture = reference.deref();
      if (capture) capture.#fallback?.handleError(error, captureError);
    };
  }

  setMicrophoneFallbackDriver(driver: BrowserMicrophoneDriver): void {
    if (!this.#fallback) throw new Error('microphone_fallback_disabled: enable microphone fallback in capture configuration');
    this.#fallback.setDriver(driver);
  }

  pushBrowserMicrophonePcm(samples: Float32Array, sampleRate: number, timestampMs: number, inputGeneration: number): boolean {
    if (!this.#fallback?.acceptsGeneration(inputGeneration)) return false;
    return this.#native.pushBrowserMicrophonePcm(samples, sampleRate, timestampMs, inputGeneration);
  }

  reportBrowserMicrophoneError(error: BrowserMicrophoneError): void {
    this.#fallback?.reportBrowserError(error);
  }

  #requireAuthorizationSupport(): void {
    if (typeof this.#native.createAuthorizationRequest !== 'function' ||
        typeof this.#native.applyAuthorization !== 'function' ||
        typeof this.#native.getAuthorizationStatus !== 'function' ||
        typeof this.#native.invalidateAuthorization !== 'function') {
      throw new Error('engine_authorization_unsupported: install an authorization-enabled native engine');
    }
  }

  createAuthorizationRequest(conversationId: string): EngineAuthorizationRequest {
    this.#requireAuthorizationSupport();
    return this.#native.createAuthorizationRequest(conversationId);
  }

  applyAuthorization(token: string): EngineAuthorizationStatus {
    this.#requireAuthorizationSupport();
    return this.#native.applyAuthorization(token);
  }

  getAuthorizationStatus(): EngineAuthorizationStatus {
    this.#requireAuthorizationSupport();
    return this.#native.getAuthorizationStatus();
  }

  invalidateAuthorization(): void {
    this.#requireAuthorizationSupport();
    this.#transition++;
    this.#fallback?.cancel();
    this.#native.invalidateAuthorization();
  }

  #requireSourceMuteSupport(): void {
    if (typeof this.#native.setMicMuted !== 'function' ||
        typeof this.#native.setSpeakerMuted !== 'function') {
      throw new Error('source_mute_unsupported: install a native engine with source mute support');
    }
  }

  #requireMicInputVolumeSupport(): void {
    if (typeof this.#native.setMicInputVolume !== 'function' || typeof this.#native.getMicInputVolume !== 'function') {
      throw new Error('mic_input_volume_unsupported: install a native engine with OS input volume support');
    }
  }

  #requireGainSupport(): void {
    if (typeof this.#native.setMicGainDb !== 'function' || typeof this.#native.setSpeakerGainDb !== 'function') {
      throw new Error('audio_gain_unsupported: install a native engine with digital gain support');
    }
  }

  #requireCloseTalkThresholdSupport(): void {
    if (typeof this.#native.setCloseTalkThresholdDb !== 'function') {
      throw new Error('close_talk_threshold_unsupported: install a native engine with close-talk threshold support');
    }
  }

  #requireInputHoldSupport(): void {
    if (typeof this.#native.holdInput !== 'function' || typeof this.#native.releaseInput !== 'function') {
      throw new Error('input_hold_unsupported: install a native engine with input hold support');
    }
  }

  #requireDenoiseAttenuationLimitSupport(): void {
    if (typeof this.#native.setDenoiseAttenuationLimitDb !== 'function') {
      throw new Error('denoise_attenuation_limit_unsupported: install a native engine with denoise attenuation limit support');
    }
  }

  #requireGeneralDenoiseAttenuationLimitSupport(): void {
    if (typeof this.#native.setGeneralDenoiseAttenuationLimitDb !== 'function') {
      throw new Error('general_denoise_attenuation_limit_unsupported: install a native engine with general-mode attenuation limit support');
    }
  }

  #requireCloseTalkHoldSupport(): void {
    if (typeof this.#native.setCloseTalkHoldMs !== 'function') {
      throw new Error('close_talk_hold_unsupported: install a native engine with close-talk hold support');
    }
  }

  #requireCloseTalkKeepGapSupport(): void {
    if (typeof this.#native.setCloseTalkKeepGapDb !== 'function') {
      throw new Error('close_talk_keep_gap_unsupported: install a native engine with close-talk keep gap support');
    }
  }

  #requireCloseTalkLevelMarginSupport(): void {
    if (typeof this.#native.setCloseTalkLevelMarginDb !== 'function') {
      throw new Error('close_talk_level_margin_unsupported: install a native engine with close-talk level margin support');
    }
  }

  #requireCloseTalkLevelMinSupport(): void {
    if (typeof this.#native.setCloseTalkLevelMinDbfs !== 'function') {
      throw new Error('close_talk_level_min_unsupported: install a native engine with close-talk level minimum support');
    }
  }

  #requireCloseTalkLearnedLevelSupport(): void {
    if (typeof this.#native.setCloseTalkLearnedLevelDbfs !== 'function') {
      throw new Error('close_talk_learned_level_unsupported: install a native engine with close-talk learned level support');
    }
  }

  #requireDenoiseToggleSupport(): void {
    if (typeof this.#native.setDenoiseEnabled !== 'function') {
      throw new Error('denoise_toggle_unsupported: install a native engine with runtime denoise toggle support');
    }
  }

  /** Updates digital microphone gain without changing OS input volume or original raw PCM. */
  setMicGainDb(db: number): void {
    validateGainDb(db);
    this.#requireGainSupport();
    this.#native.setMicGainDb(db);
  }

  /** Changes the OS input volume used while the microphone is open. Applies immediately during capture; 'system' restores the original level. */
  setMicInputVolume(volume: MicInputVolume): void {
    validateMicInputVolume(volume);
    this.#requireMicInputVolumeSupport();
    this.#native.setMicInputVolume(volume);
  }

  /** Requested OS input volume (0..1) or 'system'. This is the request, not the level the device reports. */
  getMicInputVolume(): MicInputVolume {
    this.#requireMicInputVolumeSupport();
    return this.#native.getMicInputVolume();
  }

  /** Updates captured system audio gain; playback volume is unaffected. */
  setSpeakerGainDb(db: number): void {
    validateGainDb(db);
    this.#requireGainSupport();
    this.#native.setSpeakerGainDb(db);
  }

  /** Updates the close_talk gate open threshold from the next 10 ms hop. The native engine rejects values outside finite 0..=60. */
  setCloseTalkThresholdDb(db: number): void {
    this.#requireCloseTalkThresholdSupport();
    this.#native.setCloseTalkThresholdDb(db);
  }

  /** Stops all real-time chunks (microphone, system audio, mixed, raw) while the recording path continues with a silent microphone and the capture session stays alive (e.g. during TTS playback). Callable before start; the native engine keeps it idempotent. */
  holdInput(): void {
    this.#requireInputHoldSupport();
    this.#native.holdInput();
  }

  /** Resumes uplink input after holdInput(). Callable before start; the native engine keeps it idempotent. */
  releaseInput(): void {
    this.#requireInputHoldSupport();
    this.#native.releaseInput();
  }

  /**
   * Turns microphone denoise on or off without stopping the capture. Callable after construction, while recording or paused, and after stop;
   * a running capture applies it from the next microphone processing chunk. Turning it off flushes the audio the denoiser was holding, and turning it on
   * restarts only the denoiser, which adds a one-time latency (about 330 ms with close_talk, about 30 ms with general). Both boundaries crossfade over 5 ms.
   * The current value resolves without change and, when calls overlap, the last call wins. The value is kept for the next start of this instance;
   * until this is first called, each start follows config.denoiseEnabled. getStatus().denoiseActive reports the requested state.
   * Rejects with `model_required: <cause>` without changing state when the model cannot be used, and with denoise_toggle_unsupported on engines older than v0.4.12.
   */
  async setDenoiseEnabled(enabled: boolean): Promise<void> {
    this.#requireDenoiseToggleSupport();
    return this.#native.setDenoiseEnabled(enabled);
  }

  /** Updates the close_talk noise attenuation limit from the next 10 ms hop. The native engine rejects values outside finite 0..=60. */
  setDenoiseAttenuationLimitDb(db: number): void {
    this.#requireDenoiseAttenuationLimitSupport();
    this.#native.setDenoiseAttenuationLimitDb(db);
  }

  /**
   * Updates the general-mode noise attenuation limit from the next 10 ms hop. Finite 0..=60 mixes the noisy input back at 10^(-db/20); null restores unlimited.
   * Does not affect close_talk. The native engine rejects other values.
   */
  setGeneralDenoiseAttenuationLimitDb(db: number | null): void {
    // undefined or a missing argument would reach napi as None and silently clear the limit, so only null clears.
    if (db !== null && (typeof db !== 'number' || !Number.isFinite(db) || db < 0 || db > 60)) {
      throw new Error('invalid_general_denoise_attenuation_limit_db: expected a finite value within 0..=60 or null');
    }
    this.#requireGeneralDenoiseAttenuationLimitSupport();
    this.#native.setGeneralDenoiseAttenuationLimitDb(db);
  }

  /** Updates the close_talk hold time from the next 10 ms hop, keeping held audio and learning. The native engine rejects values outside finite 0..=2000. */
  setCloseTalkHoldMs(ms: number): void {
    this.#requireCloseTalkHoldSupport();
    this.#native.setCloseTalkHoldMs(ms);
  }

  /** Updates the close_talk keep gap from the next 10 ms hop, keeping held audio and learning. The native engine rejects values outside finite 0..=20. */
  setCloseTalkKeepGapDb(db: number): void {
    this.#requireCloseTalkKeepGapSupport();
    this.#native.setCloseTalkKeepGapDb(db);
  }

  /** Updates the close_talk level margin from the next 10 ms hop, keeping held audio and learning. The native engine rejects values outside finite 0..=20. */
  setCloseTalkLevelMarginDb(db: number): void {
    this.#requireCloseTalkLevelMarginSupport();
    this.#native.setCloseTalkLevelMarginDb(db);
  }

  /** Updates the close_talk level assist floor from the next 10 ms hop, keeping held audio and learning. The native engine rejects values outside finite -100..=0. */
  setCloseTalkLevelMinDbfs(dbfs: number): void {
    this.#requireCloseTalkLevelMinSupport();
    this.#native.setCloseTalkLevelMinDbfs(dbfs);
  }

  /**
   * Clears the close_talk learning history and sets the learned level to dbfs (finite -100..=0), or clears it with null.
   * Learning survives pause/resume, stop/start and microphone restarts within this capture, so pass null after switching the input device.
   * The native engine rejects other values.
   */
  setCloseTalkLearnedLevelDbfs(dbfs: number | null): void {
    // undefined or a missing argument would reach napi as None and silently clear the learning, so only null clears.
    if (dbfs !== null && (typeof dbfs !== 'number' || !Number.isFinite(dbfs) || dbfs < -100 || dbfs > 0)) {
      throw new Error('invalid_close_talk_learned_level_dbfs: expected a finite value within -100..=0 or null');
    }
    this.#requireCloseTalkLearnedLevelSupport();
    this.#native.setCloseTalkLearnedLevelDbfs(dbfs);
  }

  /** Mutes or unmutes the microphone from the next chunk. The device stays open and sound during mute is discarded. */
  setMicMuted(muted: boolean): void {
    this.#requireSourceMuteSupport();
    this.#native.setMicMuted(muted);
  }

  /** Mutes or unmutes the speaker from the next chunk. System audio capture stays open. */
  setSpeakerMuted(muted: boolean): void {
    this.#requireSourceMuteSupport();
    this.#native.setSpeakerMuted(muted);
  }

  #requireMeetingSyncSupport(): void {
    if (typeof this.#native.setMeetingSync !== 'function' ||
        typeof this.#native.getMeetingSyncState !== 'function' ||
        typeof this.#native.onMeetingSync !== 'function') {
      throw new Error(MEETING_SYNC_UNSUPPORTED);
    }
  }

  /**
   * Follows the meeting app's mute state for the microphone. Can be called any time, before start or during recording.
   * While the meeting app decides the microphone, setMicMuted is rejected with mic_sync_active.
   */
  setMeetingSync(options: MeetingSyncOptions): void {
    this.#requireMeetingSyncSupport();
    this.#native.setMeetingSync(options);
  }

  /** Current meeting app microphone sync state. Outside capture it is off or idle, reflecting only the settings. */
  getMeetingSyncState(): MeetingSyncEvent {
    this.#requireMeetingSyncSupport();
    return this.#native.getMeetingSyncState();
  }

  /** Callback invoked when the sync state changes. Once registered it survives stop() followed by start(). */
  onMeetingSync(callback: MeetingSyncCallback): void {
    this.#requireMeetingSyncSupport();
    this.#meetingSyncCallback = callback;
    this.#native.onMeetingSync(callback);
  }

  onError(callback: ErrorCallback): void {
    if (this.#fallback) this.#errorCallback = callback;
    else this.#native.onError(callback);
  }

  start(callback: AudioChunkCallback): void {
    if (this.#meetingSyncCallback) this.#native.onMeetingSync(this.#meetingSyncCallback);
    this.#transition++;
    if (this.#fallback) this.#native.onError(this.#fallbackErrorCallback);
    try {
      if (this.#fallback) this.#fallback.start(callback);
      else this.#native.start(callback);
    } catch (error) {
      const status = this.#native.getStatus().deviceStatus?.find((status: AudioDeviceStatus) =>
        status.code !== 'ready' && status.code !== 'pending');
      if (error instanceof Error && status) Object.assign(error, { deviceStatus: status });
      throw error;
    }
  }

  pause(): void {
    this.#native.pause();
    this.#fallback?.pause();
    this.#transition++;
  }

  resume(): void {
    this.#native.resume();
    this.#transition++;
    this.#fallback?.resume();
  }

  /** Resolve after native inputs close and retained DSP/codec tails are enqueued. */
  async pauseAndDrain(): Promise<void> {
    if (this.#fallback) throw new Error('capture_drain_requires_native_input');
    this.pause();
    const transition = this.#transition;
    await waitForCaptureTransition(() => this.getState(), 'paused',
      () => transition === this.#transition, () => this.stop());
  }

  /** Resolve after enabled native sources have supplied fresh PCM. */
  async resumeWhenReady(): Promise<void> {
    if (this.#fallback) throw new Error('capture_drain_requires_native_input');
    this.resume();
    const transition = this.#transition;
    await waitForCaptureTransition(() => this.getState(), 'recording',
      () => transition === this.#transition, () => this.stop());
  }

  stop(): void {
    this.#transition++;
    this.#fallback?.cancel();
    this.#native.stop();
  }

  getState(): string {
    return this.#native.getState();
  }

  getStatus(): CaptureStatus {
    return this.#native.getStatus();
  }

  /** The engine features that are on now. identifyClient sends them. */
  getEngineFeatures(): EngineFeature[] {
    return enabledFeatures({ denoise: this.getStatus().denoiseActive, vad: this.#vadEnabled, aec: this.#aecEnabled });
  }

  /** 실행 중인 native capture의 DSP 믹스를 화면 녹화에 연결한다. 공유 capture는 계속 caller 소유다. */
  createRecordingAudioSource(options?: import('../../../screen/desktop/electron/screen-capture-process.js').RecordingAudioSourceOptions): import('../../../screen/desktop/electron/screen-capture-process.js').RecordingAudioSource {
    this.#requireRecordingAudioSupport();
    return this.#native.createRecordingAudioSource(options);
  }

  /** 이 token의 녹화 sink만 종료한다. capture.stop()을 호출하지 않는다. */
  stopRecordingAudioSource(token: string): void {
    this.#requireRecordingAudioSupport();
    this.#native.stopRecordingAudioSource(token);
  }

  #requireRecordingAudioSupport(): void {
    if (typeof this.#native.createRecordingAudioSource !== 'function' || typeof this.#native.stopRecordingAudioSource !== 'function') {
      throw new Error('recording_audio_unsupported: install a mixed-recording-enabled native engine');
    }
  }

  /** Enable independent post-processing retention while the capture is idle. */
  enableRecordingBuffer(): void {
    this.#requireRecordingBufferSupport();
    this.#native.enableRecordingBuffer();
  }

  /** Read up to 32 retained chunks, including explicit overflow and sticky errors. */
  readRecordingBuffer(): RecordingBufferBatch {
    this.#requireRecordingBufferSupport();
    return this.#native.readRecordingBuffer();
  }

  #requireRecordingBufferSupport(): void {
    if (typeof this.#native.enableRecordingBuffer !== 'function' ||
        typeof this.#native.readRecordingBuffer !== 'function') {
      throw new Error('recording_buffer_unsupported: install a recording-buffer-enabled native engine');
    }
  }

  getMicDevices(): string[] {
    return this.#native.getMicDevices();
  }

  isSpeakerSupported(): boolean {
    return this.#native.isSpeakerSupported();
  }

  setVadEnabled(enabled: boolean): void {
    this.#native.setVadEnabled(enabled);
    this.#vadEnabled = enabled;
  }

  setVadConfig(config: VADConfig): void {
    this.#native.setVadConfig(config);
  }

  getVadConfig(): VADConfig {
    return this.#native.getVadConfig();
  }
}

export class AudioEngine {
  #config?: AudioCaptureConfig | null;
  #status: AudioEngineInitStatus;

  private constructor(config: AudioCaptureConfig | null | undefined, status: AudioEngineInitStatus) {
    this.#config = config;
    this.#status = status;
  }

  static async init(
    config?: AudioCaptureConfig | null,
    options?: AudioEngineInitOptions | null,
  ): Promise<AudioEngine> {
    const status = init(config, options);
    return new AudioEngine(config, status);
  }

  createCapture(): AudioCapture {
    return new AudioCapture(this.#config);
  }

  getStatus(): AudioEngineInitStatus {
    return this.#status;
  }
}

/** Detects speech from microphone input without a capture permit or AudioEngine initialization. */
export class SpeechDetector {
  #native: any;

  constructor() {
    if (typeof NativeSpeechDetector !== 'function') {
      throw new Error('speech_detection_unsupported: install a native engine with speech detection support');
    }
    this.#native = new NativeSpeechDetector();
  }

  /** Starts detection on the selected microphone, or on the default input when omitted. */
  start(callback: SpeechDetectionCallback, deviceId?: string | null): void {
    this.#native.start(callback, deviceId);
  }

  /** Stops detection and closes the microphone. */
  stop(): void {
    this.#native.stop();
  }
}

export const listMicDevices: () => string[] = nativeListMicDevices;
export const listSpeakerDevices: () => string[] = () =>
  typeof nativeListSpeakerDevices === 'function' ? nativeListSpeakerDevices() : [];
export const isSpeakerCaptureSupported: () => boolean = nativeIsSpeakerCaptureSupported;
export const probeMicCapture: () => boolean = () =>
  typeof nativeProbeMicCapture === 'function'
    ? nativeProbeMicCapture()
    : checkMicCapturePermissionInfo().granted;
export const checkMicCapturePermission: () => boolean = () =>
  checkMicCapturePermissionInfo().granted;
export const checkMicCapturePermissionInfo: () => CapturePermissionCheckResult = () =>
  callPermissionCheck('microphone', callNativeMicPermissionCheck);
/** 같은 점검을 작업 스레드에서 실행해 JS 스레드를 막지 않는다. 동기판과 같은 결과 형식으로 resolve한다. */
export const checkMicCapturePermissionInfoAsync: () => Promise<CapturePermissionCheckResult> =
  async () => {
    try {
      const raw =
        typeof nativeCheckMicCapturePermissionInfoAsync === 'function'
          ? await nativeCheckMicCapturePermissionInfoAsync()
          : callNativeMicPermissionCheck();
      return normalizePermissionResult('microphone', raw);
    } catch (error) {
      return permissionFailureResult('microphone', error);
    }
  };
export const checkSpeakerCapturePermissionInfo: () => CapturePermissionCheckResult = () =>
  callPermissionCheck('speaker', callNativeSpeakerPermissionCheck);
export const probeSpeakerCapturePermissionInfo: () => CapturePermissionCheckResult = () =>
  callPermissionCheck('speaker', callNativeSpeakerPermissionProbe);
export const requestInitialMicrophonePermissionOpen: () => MicrophonePermissionOpenResult = () =>
  callPermissionOpen(nativeRequestInitialMicrophonePermissionOpen);
export const requestMicrophonePermission: () => MicrophonePermissionOpenResult = () =>
  callPermissionOpen(nativeRequestMicrophonePermission);
export const requestInitialSystemAudioPermissionOpen: () => SystemAudioPermissionOpenResult = () =>
  callPermissionOpen(nativeRequestInitialSystemAudioPermissionOpen);
export const requestSystemAudioPermission: () => SystemAudioPermissionOpenResult = () =>
  callPermissionOpen(nativeRequestSystemAudioPermission);
export const requestScreenCapturePermission: () => ScreenCapturePermissionOpenResult = () =>
  callPermissionOpen(nativeRequestScreenCapturePermission);

const CAMERA_UNSUPPORTED = 'camera_unsupported: install a native engine with camera support';

/** Lists cameras without opening them or requesting permission. */
export function listCameraDevices(): CameraDeviceInfo[] {
  return typeof nativeListCameraDevices === 'function' ? nativeListCameraDevices() : [];
}

/** Checks the camera permission without showing a prompt. */
export function checkCameraCapturePermissionInfo(): CameraPermissionCheckResult {
  if (typeof nativeCheckCameraCapturePermissionInfo === 'function') return nativeCheckCameraCapturePermissionInfo();
  return {
    granted: false,
    request: 'camera',
    permissionScope: 'camera',
    backend: 'unsupported',
    status: 'unknown',
    message: CAMERA_UNSUPPORTED,
    error: CAMERA_UNSUPPORTED,
  };
}

/** Requests the initial camera prompt. Call from a user action and check the grant again afterward. */
export function requestInitialCameraPermissionOpen(): CameraPermissionOpenResult {
  if (typeof nativeRequestInitialCameraPermissionOpen !== 'function') return { opened: false, error: CAMERA_UNSUPPORTED };
  return callPermissionOpen(nativeRequestInitialCameraPermissionOpen);
}

/** Requests camera access or opens Settings. The result indicates whether the request opened. */
export function requestCameraPermission(): CameraPermissionOpenResult {
  if (typeof nativeRequestCameraPermission !== 'function') return { opened: false, error: CAMERA_UNSUPPORTED };
  return callPermissionOpen(nativeRequestCameraPermission);
}

const ACCESSIBILITY_PERMISSION_UNSUPPORTED =
  'accessibility_permission_unsupported: install a native engine with accessibility permission support';

/** Checks the macOS Accessibility permission meeting app sync needs, without showing a prompt. Other platforms return required: false. */
export function checkAccessibilityPermissionInfo(): AccessibilityPermissionCheckResult {
  if (typeof nativeCheckAccessibilityPermissionInfo !== 'function') throw new Error(ACCESSIBILITY_PERMISSION_UNSUPPORTED);
  return nativeCheckAccessibilityPermissionInfo();
}

/**
 * Opens the macOS permission prompt and Settings if the Accessibility permission is missing. Call only from a user action.
 * The return value is the result of opening them; check the grant again with checkAccessibilityPermissionInfo.
 */
export const requestAccessibilityPermission: () => AccessibilityPermissionOpenResult = () =>
  callPermissionOpen(() => {
    if (typeof nativeRequestAccessibilityPermission !== 'function') throw new Error(ACCESSIBILITY_PERMISSION_UNSUPPORTED);
    return nativeRequestAccessibilityPermission();
  });
export const getMicActiveApps: () => Promise<MicActiveApp[]> = nativeGetMicActiveApps;
/** Returns the apps using the microphone, with appId added when one is a meeting app that can be synced. */
export async function getMeetingCandidates(): Promise<MeetingCandidate[]> {
  if (typeof nativeGetMeetingCandidates !== 'function') throw new Error(MEETING_SYNC_UNSUPPORTED);
  return nativeGetMeetingCandidates();
}
export const getDefaultInputDevice: () => string | null = nativeGetDefaultInputDevice;
export const getDefaultSpeakerDevice: () => string | null = nativeGetDefaultSpeakerDevice;
export const isBuiltInSpeaker: () => boolean = nativeIsBuiltInSpeaker;
export const init: (
  config?: AudioCaptureConfig | null,
  options?: AudioEngineInitOptions | null,
) => AudioEngineInitStatus = (config, options) => {
  validateMicrophoneFallbackConfig(config);
  return normalizeInitStatus(nativeInit({ ...config, ...gainConfig(config ?? {}) }, options));
};
export const preloadModels: (config?: AudioCaptureConfig | null) => AudioEngineModelsPreloadStatus = (config) => {
  validateMicrophoneFallbackConfig(config);
  config = { ...config, ...gainConfig(config ?? {}) };
  const nativePreloadModels = nativeBinding.preloadModels;
  if (typeof nativePreloadModels === 'function') {
    return normalizeModelsPreloadStatus(nativePreloadModels(config));
  }
  const status = init(config, { preloadModels: true });
  return {
    denoise: status.denoise,
    vad: status.vad,
  };
};
/** One engine log entry. `message` is the event message followed by the remaining fields as `key=value`. */
export interface EngineLogEntry {
  level: 'error' | 'warn' | 'info' | 'debug' | 'trace';
  target: string;
  message: string;
  /** Unix epoch ms. */
  timestampMs: number;
}

/** Replaces the whole logging configuration on every call. In production, pass onLog and keep console off. */
export interface EngineLoggingOptions {
  /** EnvFilter syntax, for example `audio_capture=debug`. Defaults to `audio_capture=info`. */
  level?: string;
  /** When true, the engine also writes to process stdout. Defaults to false. */
  console?: boolean;
  /** Called asynchronously once per entry. Thrown exceptions are ignored. Omit it to stop host delivery. */
  onLog?: (entry: EngineLogEntry) => void;
}

/**
 * A string, null, or nothing keeps the legacy behavior (stdout console output). An options object replaces the logging configuration.
 * Logging failures, including closed stdout and stderr, never change any API result.
 *
 * Raises: `logging_level_invalid` for an invalid level; the previous configuration stays.
 */
export const initLogging: (levelOrOptions?: string | null | EngineLoggingOptions) => void = (levelOrOptions) => {
  if (levelOrOptions == null || typeof levelOrOptions === 'string') {
    nativeInitLogging(levelOrOptions);
    return;
  }
  const { level, console: consoleOutput, onLog } = levelOrOptions;
  const deliver = onLog && ((entries: EngineLogEntry[]) => {
    for (const entry of entries) {
      try {
        onLog(entry);
      } catch {
        // A failing host log handler must not affect the engine or the delivery of later entries.
      }
    }
  });
  nativeConfigureLogging({ level, console: consoleOutput }, deliver);
};

export { attachEngineAuthorization } from '../../../bindings/typescript/authorization/realtime.js';
export type {
  AuthorizableAudioCapture, EngineAuthorizationController, EngineAuthorizationOptions,
  EngineAuthorizationRequest, EngineAuthorizationSocket, EngineAuthorizationStatus,
} from '../../../bindings/typescript/authorization/contracts.js';

const OS_NAMES: Partial<Record<string, string>> = { darwin: 'macos', win32: 'windows', linux: 'linux' };
const ARCH_NAMES: Partial<Record<string, string>> = { arm64: 'aarch64', x64: 'x86_64' };

/**
 * Tells the server which app, device and user this `/v1/audio` connection belongs to. It sends one message when the
 * socket is open and the hardware values are read, needs no permit, and gets no answer. Call it once for each connection.
 * The message holds the serial number and the hardware UUID of this computer.
 */
export function identifyClient(socket: IdentifyClientSocket, options: IdentifyClientOptions = {}): void {
  // A socket that has closed in the meantime never opens again, so nothing is sent on it.
  void readHardware(osPlatform()).then(hardware => sendClientIdentity(
    socket, { os: OS_NAMES[osPlatform()], arch: ARCH_NAMES[osArch()], ...hardware }, options,
    // The running engine tells its own version. An object that is not an AudioCapture only tells its features.
    options.capture instanceof AudioCapture ? () => (options.capture as AudioCapture).getStatus().engineVersion : undefined,
  ));
}
