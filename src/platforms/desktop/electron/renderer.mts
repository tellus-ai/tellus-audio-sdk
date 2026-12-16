import type {
  BrowserMicrophoneError, BrowserMicrophoneFrame, BrowserMicrophoneOptions,
  BrowserMicrophoneRequest, BrowserMicrophoneSink,
} from './renderer-contracts.js';

export type {
  BrowserMicrophoneError, BrowserMicrophoneFrame, BrowserMicrophoneOptions,
  BrowserMicrophoneRequest, BrowserMicrophoneSink,
} from './renderer-contracts.js';

interface CaptureSession {
  readonly request: BrowserMicrophoneRequest;
  readonly sink: BrowserMicrophoneSink;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
  ready: boolean;
  running: boolean;
  pushing: boolean;
  timer?: ReturnType<typeof setTimeout>;
  stream?: MediaStream;
  context?: AudioContext;
  source?: MediaStreamAudioSourceNode;
  tap?: AudioWorkletNode;
  onEnded?: () => void;
  onStateChange?: () => void;
  onProcessorError?: () => void;
}

export class BrowserMicrophoneCapture {
  private readonly options: BrowserMicrophoneOptions;
  private session?: CaptureSession;
  private cleanup = Promise.resolve();
  private cleanupPending = false;
  private cleanupFailure?: Error & { code: string };

  constructor(options: BrowserMicrophoneOptions) {
    if (!options.workletUrl || (options.pcmTimeoutMs !== undefined
      && (!Number.isFinite(options.pcmTimeoutMs) || options.pcmTimeoutMs <= 0))) {
      throw new Error('browser_microphone_invalid_options');
    }
    this.options = { ...options };
  }

  async start(request: BrowserMicrophoneRequest, sink: BrowserMicrophoneSink): Promise<void> {
    if (this.session) throw new Error('browser_microphone_already_running');
    if (this.cleanupFailure) throw this.cleanupFailure;
    if (this.cleanupPending) throw captureError('browser_microphone_cleanup_pending', 'Wait for microphone cleanup before restarting');
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const ready = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
    const session: CaptureSession = {
      request: { ...request }, sink, resolve, reject, ready: false, running: false, pushing: false,
    };
    this.session = session;
    void this.open(session);
    await ready;
  }

  async stop(): Promise<void> {
    const session = this.session;
    if (session) {
      this.session = undefined;
      if (!session.ready) session.reject(captureError('browser_microphone_cancelled', 'Microphone capture was cancelled'));
      this.beginRelease(session);
    }
    await this.cleanup;
    if (this.cleanupFailure) throw this.cleanupFailure;
  }

  private async open(session: CaptureSession): Promise<void> {
    let code = 'browser_microphone_capture_failed';
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone requires a secure renderer context');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(this.options.deviceId !== undefined ? { deviceId: { exact: this.options.deviceId } } : {}),
        channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
      if (this.session !== session) { stream.getTracks().forEach((track) => track.stop()); return; }
      session.stream = stream;
      session.onEnded = () => this.fail(session, 'browser_microphone_track_ended', 'Microphone track ended');
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', session.onEnded);
      if (!stream.getAudioTracks().some((track) => track.readyState === 'live')) {
        this.fail(session, 'browser_microphone_track_ended', 'Microphone has no live audio track');
        return;
      }
      this.armTimeout(session);
      const context = session.context = new AudioContext();
      session.onStateChange = () => {
        if (session.running && context.state !== 'running') {
          this.fail(session, 'browser_microphone_context_suspended', `AudioContext is ${context.state}`);
        }
      };
      context.addEventListener('statechange', session.onStateChange);
      code = 'browser_microphone_worklet_failed';
      await context.audioWorklet.addModule(this.options.workletUrl);
      if (this.session !== session) return;
      this.connect(session, context, stream);
      code = 'browser_microphone_resume_failed';
      await context.resume();
      if (this.session !== session) return;
      if (context.state !== 'running') throw new Error(`AudioContext is ${context.state} after resume`);
      session.running = true;
    } catch (error) {
      if (this.session !== session) return;
      if (code === 'browser_microphone_capture_failed' && error instanceof Error) {
        if (error.name === 'NotAllowedError' || error.name === 'SecurityError') code = 'browser_microphone_permission_denied';
        if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') code = 'browser_microphone_device_unavailable';
      }
      this.fail(session, code, error instanceof Error ? error.message : String(error));
    }
  }

  private connect(session: CaptureSession, context: AudioContext, stream: MediaStream): void {
    const tap = session.tap = new AudioWorkletNode(context, 'tellus-browser-microphone', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      processorOptions: { inputGeneration: session.request.inputGeneration,
        timeOriginMs: Date.now() - context.currentTime * 1000 },
    });
    session.onProcessorError = () => this.fail(session, 'browser_microphone_processor_failed', 'Microphone worklet failed');
    tap.addEventListener('processorerror', session.onProcessorError);
    tap.port.onmessage = (event: MessageEvent<BrowserMicrophoneFrame & {
      kind: 'pcm' | 'error'; code?: string; message?: string;
    }>) => {
      if (this.session !== session || event.data.inputGeneration !== session.request.inputGeneration) return;
      if (event.data.kind === 'error') {
        this.fail(session, 'browser_microphone_backpressure', event.data.message ?? 'Microphone worklet queue is full');
        return;
      }
      void this.push(session, event.data);
    };
    session.source = context.createMediaStreamSource(stream);
    session.source.connect(tap);
    tap.connect(context.destination);
  }

  private async push(session: CaptureSession, frame: BrowserMicrophoneFrame): Promise<void> {
    if (session.pushing) {
      this.fail(session, 'browser_microphone_backpressure', 'More than one microphone frame is outstanding');
      return;
    }
    session.pushing = true;
    this.armTimeout(session);
    try {
      const accepted = await session.sink.pushPcm({ samples: frame.samples, sampleRate: frame.sampleRate,
        timestampMs: frame.timestampMs, inputGeneration: frame.inputGeneration });
      if (this.session !== session) return;
      if (!accepted) { this.fail(session, 'browser_microphone_pcm_rejected', 'Native microphone queue rejected PCM'); return; }
      session.pushing = false;
      session.tap?.port.postMessage({ kind: 'ack', inputGeneration: session.request.inputGeneration });
      if (!session.ready) { session.ready = true; session.resolve(); }
    } catch (error) {
      this.fail(session, 'browser_microphone_pcm_rejected', error instanceof Error ? error.message : String(error));
    }
  }

  private armTimeout(session: CaptureSession): void {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      this.fail(session, 'browser_microphone_pcm_timeout', 'Microphone PCM did not arrive before the deadline');
    }, this.options.pcmTimeoutMs ?? 5000);
  }

  private fail(session: CaptureSession, code: string, message: string): void {
    if (this.session !== session) return;
    this.session = undefined;
    if (!session.ready) session.reject(captureError(code, message));
    this.beginRelease(session);
    const error: BrowserMicrophoneError = { code, message, inputGeneration: session.request.inputGeneration };
    session.sink.onError(error);
  }

  private beginRelease(session: CaptureSession): void {
    this.cleanupPending = true;
    this.cleanup = this.release(session).then(() => {
      this.cleanupPending = false;
    }, (error: unknown) => {
      this.cleanupPending = false;
      this.cleanupFailure = captureError('browser_microphone_cleanup_failed', error instanceof Error ? error.message : String(error));
    });
  }

  private async release(session: CaptureSession): Promise<void> {
    session.running = false;
    clearTimeout(session.timer);
    if (session.onEnded) {
      for (const track of session.stream?.getAudioTracks() ?? []) track.removeEventListener('ended', session.onEnded);
    }
    session.stream?.getTracks().forEach((track) => track.stop());
    if (session.tap) {
      session.tap.port.onmessage = null;
      if (session.onProcessorError) session.tap.removeEventListener('processorerror', session.onProcessorError);
      session.tap.port.postMessage({ kind: 'stop' });
      session.source?.disconnect();
      session.tap.disconnect();
      session.tap.port.close();
    }
    if (session.context) {
      if (session.onStateChange) session.context.removeEventListener('statechange', session.onStateChange);
      if (session.context.state !== 'closed') await session.context.close();
    }
  }
}

function captureError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}
