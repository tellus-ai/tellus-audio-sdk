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
  /** Current dubbing offset in milliseconds. Engines before 0.5.2 omit this field. */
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
  /** Largest arrival latency in this stats interval, measured from the original speech start. */
  dubLatencyMs?: number;
  queueMs: number;
  queueBytes: number;
  reconnects: number;
}

export interface StreamVideoTiming {
  type: 'video_timing';
  /** Newly encoded camera frames with a capture timestamp in this interval. */
  cameraFrames: number;
  captureToArrivalMs?: number;
  arrivalToSlotMs?: number;
  slotToEncodedMs: number;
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
