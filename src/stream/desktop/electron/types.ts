export interface StreamCamera {
  deviceId: string;
  name: string;
  isDefault: boolean;
}

export interface StreamSessionConfig {
  camera: { deviceId?: string; width?: number; height?: number; fps?: number };
  video?: { bitrateKbps?: number; keyframeIntervalSec?: number };
}

export interface StreamOutputConfig {
  outputId: string;
  language: string;
  /** RTMP(S) publish URL. It contains a stream key and should be kept on the main process. */
  url: string;
  delayMs: number;
  audio?: { sampleRate?: 44100 | 48000; channels?: 1 | 2; bitrateKbps?: number };
}

export type StreamSessionState = 'idle' | 'running' | 'stopped' | 'failed';
export type StreamOutputState = 'connecting' | 'live' | 'reconnecting' | 'failed' | 'stopped';

export interface StreamStatus {
  session: 'none' | StreamSessionState;
  outputs: {
    outputId: string;
    language: string;
    state: StreamOutputState;
    delayMs: number;
  }[];
  /**
   * Session-wide sync offset set by `setSyncOffset`, in ms. 0 when unset or without a session.
   * Absent from a stream host that predates `setSyncOffset`.
   */
  syncOffsetMs?: number;
}

export interface StreamDubSegment {
  outputId: string;
  /** Strictly increasing per output. Use safe integers for exact correlation with JSON events. */
  seq: bigint;
  /** Original speech start on the host monotonic clock, in nanoseconds. */
  sourceStartNs: bigint;
  sampleRate: number;
  channels: 1 | 2;
  format: 'f32le' | 's16le';
  /** Interleaved little-endian PCM. */
  pcm: Uint8Array;
}

export interface StreamStats {
  type: 'stats';
  outputId: string;
  bitrateBps: number;
  videoFramesSent: number;
  videoFramesDropped: number;
  audioFramesSent: number;
  lateSegments: number;
  pushedMs: number;
  /**
   * Slowest dub arrival in this one-second period: arrival time minus `sourceStartNs`, in ms.
   * Absent when no segment arrived. Above `delayMs + syncOffsetMs - 60` the segment was late.
   */
  dubLatencyMs?: number;
  queueMs: number;
  queueBytes: number;
  reconnects: number;
}

/**
 * Where the camera video spends its time, as medians (ms) over about one second. Sent while the camera is open.
 * Camera spans are absent when the driver gives no capture time (and on macOS).
 */
export interface StreamVideoTiming {
  type: 'video_timing';
  /** New camera images encoded in this period that carried a capture time. */
  cameraFrames: number;
  /** Camera driver capture time to the engine taking the image. */
  captureToArrivalMs?: number;
  /** Engine taking the image to its encoder slot (0 to one slot). */
  arrivalToSlotMs?: number;
  /** Encoder slot to the compressed frame. */
  slotToEncodedMs: number;
  /** How far the video time is moved back from the slot toward the capture time. 0 means not corrected. */
  correctionMs: number;
}

export interface StreamErrorInfo { code: string; message: string }

export type StreamEvent =
  | { type: 'session_state'; state: StreamSessionState; error?: StreamErrorInfo }
  | { type: 'output_state'; outputId: string; state: StreamOutputState; detail?: string }
  | StreamStats
  | StreamVideoTiming
  | { type: 'late_segment'; outputId: string; seq: number; lateByMs: number }
  | ({ type: 'error'; outputId?: string; seq?: number } & StreamErrorInfo)
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { type: 'invalid_request'; message: string }
  | { type: 'process_exited'; exitCode: number | null; signal: NodeJS.Signals | null };

export interface StreamHostLaunchOptions {
  executablePath?: string;
  /** Maximum wait for hello and command replies, in milliseconds. Defaults to 30000. */
  timeoutMs?: number;
}

export class StreamHostError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'StreamHostError';
  }
}
