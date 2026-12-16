export interface BrowserMicrophoneOptions {
  readonly workletUrl: string;
  readonly deviceId?: string;
  readonly pcmTimeoutMs?: number;
}

export interface BrowserMicrophoneRequest {
  readonly inputGeneration: number;
  readonly reason: string;
}

export interface BrowserMicrophoneFrame {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly timestampMs: number;
  readonly inputGeneration: number;
}

export interface BrowserMicrophoneError {
  readonly code: string;
  readonly message: string;
  readonly inputGeneration: number;
}

export interface BrowserMicrophoneSink {
  pushPcm(frame: BrowserMicrophoneFrame): Promise<boolean>;
  onError(error: BrowserMicrophoneError): void;
}
