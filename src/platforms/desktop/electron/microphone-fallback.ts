import type { AudioCaptureConfig, AudioChunkCallback, CaptureError, CaptureStatus, ErrorCallback } from './index.js';
import type { BrowserMicrophoneError, BrowserMicrophoneRequest } from './renderer-contracts.js';

export interface BrowserMicrophoneDriver {
  start(request: BrowserMicrophoneRequest): Promise<void>;
  stop(): void | Promise<void>;
}

interface NativeMicrophoneCapture {
  start(callback: AudioChunkCallback): void;
  stop(): void;
  getStatus(): CaptureStatus;
  prepareBrowserMicrophone(): { generation: number };
}

export function validateMicrophoneFallbackConfig(config?: AudioCaptureConfig | null): void {
  if (!config?.enableMicrophoneFallback) return;
  if (config.micDeviceId !== undefined) {
    throw new Error('microphone_fallback_config_invalid: an explicit microphone requires native input');
  }
  if (!(config.micEnabled ?? true) || (config.speakerEnabled ?? false) || (config.transport?.codec ?? 'opus') !== 'opus') {
    throw new Error('microphone_fallback_config_invalid: browser fallback requires microphone-only capture with Opus');
  }
}

export class MicrophoneFallbackController {
  #driver?: BrowserMicrophoneDriver;
  #active = false;
  #usingBrowser = false;
  #driverStarted = false;
  #epoch = 0;
  #generation?: number;
  #cleanup = Promise.resolve();
  #cleanupFailed = false;

  constructor(private readonly native: NativeMicrophoneCapture, private readonly emit: ErrorCallback) {}

  setDriver(driver: BrowserMicrophoneDriver): void {
    if (typeof driver?.start !== 'function' || typeof driver.stop !== 'function') {
      throw new Error('microphone_fallback_driver_invalid: provide start and stop functions');
    }
    if (this.#active) throw new Error('microphone_fallback_driver_busy: configure the Renderer driver before starting capture');
    this.#driver = driver;
  }

  start(callback: AudioChunkCallback): void {
    if (this.#cleanupFailed) throw new Error('browser_microphone_cleanup_failed: create a new capture after resolving Renderer cleanup');
    if (!this.#driver) throw new Error('microphone_fallback_driver_missing: configure a Renderer microphone driver before capture');
    if (this.#active) throw new Error('microphone_fallback_capture_busy: stop capture before starting another session');
    this.#active = true;
    this.#usingBrowser = false;
    this.#generation = undefined;
    this.#epoch++;
    try {
      this.native.start(callback);
    } catch (error) {
      const structured = error as Partial<CaptureError>;
      const status = this.native.getStatus();
      if (structured?.code === 'microphone_fallback_required' && structured.stage === 'capture' &&
          status.microphoneBackend === 'browser_pending' && structured.inputGeneration === status.microphoneInputGeneration) {
        this.handleError(null, structured as CaptureError);
        return;
      }
      this.cancel();
      throw error;
    }
  }

  handleError(error: Error | null, captureError: CaptureError): void {
    const status = this.native.getStatus();
    if (captureError.inputGeneration !== undefined && captureError.inputGeneration !== status.microphoneInputGeneration) return;
    if (captureError.code === 'microphone_fallback_required' && captureError.stage === 'capture') {
      if (this.#active && !this.#usingBrowser && status.microphoneBackend === 'browser_pending' &&
          captureError.inputGeneration === status.microphoneInputGeneration) {
        this.#usingBrowser = true;
        this.beginBrowserInput();
        this.emit(error, captureError);
      }
      return;
    }
    if (this.#active && (!captureError.recoverable || captureError.stage === 'authorization')) {
      this.cancel();
      this.stopNativeCapture();
    }
    this.emit(error, captureError);
  }

  resume(): void {
    if (!this.#active) return;
    const backend = this.native.getStatus().microphoneBackend;
    if (backend === 'browser_pending' || backend === 'browser') {
      this.#usingBrowser = true;
      this.beginBrowserInput();
    }
  }

  pause(): void {
    this.#epoch++;
    this.#generation = undefined;
    this.closeDriver();
  }

  cancel(): void {
    this.#active = false;
    this.pause();
  }

  acceptsGeneration(generation: number): boolean {
    return this.#active && this.#driverStarted && this.#generation !== undefined && this.#generation === generation;
  }

  reportBrowserError(error: BrowserMicrophoneError): void {
    if (!this.acceptsGeneration(error.inputGeneration)) return;
    this.failBrowserInput(error);
  }

  private beginBrowserInput(): void {
    const epoch = ++this.#epoch;
    let generation: number;
    try {
      generation = this.native.prepareBrowserMicrophone().generation;
      this.#generation = generation;
    } catch (error) {
      this.failBrowserInput({ code: 'browser_microphone_transition_failed', message: String(error) });
      return;
    }
    const request: BrowserMicrophoneRequest = { inputGeneration: generation,
      reason: this.native.getStatus().microphoneFallbackReason ?? 'native_capture_failed' };
    void this.#cleanup.then(async () => {
      if (epoch !== this.#epoch || !this.#active) return;
      this.#driverStarted = true;
      await this.#driver!.start(request);
    }).catch((error: unknown) => {
      if (epoch !== this.#epoch || !this.#active) return;
      const failure = error as Partial<BrowserMicrophoneError>;
      this.reportBrowserError({ code: failure?.code ?? 'browser_microphone_capture_failed',
        message: failure?.message ?? String(error), inputGeneration: generation });
    });
  }

  private failBrowserInput(error: Pick<BrowserMicrophoneError, 'code' | 'message'>): void {
    this.cancel();
    this.stopNativeCapture();
    this.emit(null, { source: 'mic', stage: 'capture', code: error.code, message: error.message, recoverable: false });
  }

  private stopNativeCapture(): void {
    try {
      this.native.stop();
    } catch (error) {
      this.emit(error instanceof Error ? error : null, { source: 'mic', stage: 'capture',
        code: 'capture_shutdown_timeout', message: String(error), recoverable: false });
    }
  }

  private closeDriver(): void {
    if (!this.#driverStarted || !this.#driver) return;
    this.#driverStarted = false;
    try {
      this.#cleanup = Promise.resolve(this.#driver.stop()).catch((error: unknown) => this.failCleanup(error));
    } catch (error) {
      this.failCleanup(error);
    }
  }

  private failCleanup(error: unknown): void {
    if (this.#cleanupFailed) return;
    this.#cleanupFailed = true;
    this.#active = false;
    this.#generation = undefined;
    this.#epoch++;
    this.stopNativeCapture();
    this.emit(null, { source: 'mic', stage: 'capture', code: 'browser_microphone_cleanup_failed',
      message: String(error), recoverable: false });
  }
}
