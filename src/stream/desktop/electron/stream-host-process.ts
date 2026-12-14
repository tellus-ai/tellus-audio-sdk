import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { resolveStreamHostExecutable } from '../../../platforms/desktop/electron/runtime/engine-runtime.js';
import { connectDubSocket, encodeDubSegment, writeDubFrame, type DubEndpoint } from './dub-link.js';
import {
  StreamHostError,
  type StreamCamera, type StreamDubSegment, type StreamErrorInfo, type StreamEvent,
  type StreamHostLaunchOptions, type StreamOutputConfig, type StreamSessionConfig, type StreamStatus,
} from './types.js';

export * from './types.js';

export const STREAM_HOST_PROTOCOL_VERSION = 1;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_PENDING = 16;
const MAX_LINE_BYTES = 64 * 1024;
const SHUTDOWN_TIMEOUT_MS = 4000;

type Reply = { status: 'ok' } | { status: 'error'; error: StreamErrorInfo };
type Envelope = {
  hello?: { protocolVersion?: number; capabilities?: { commands?: string[] } };
  response?: { id: string; result: Reply };
  event?: Exclude<StreamEvent, { type: 'process_exited' }>;
};
type Pending = {
  resolve: (reply: Reply) => void;
  reject: (error: StreamHostError) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Listener = (event: StreamEvent) => void;

/** Controls one native camera and dubbing stream host from Electron main. */
export class StreamHostProcess {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<Listener>();
  readonly #ready: Promise<void>;
  readonly #exited: Promise<void>;
  #readyResolve!: () => void;
  #readyReject!: (error: StreamHostError) => void;
  #nextId = 0;
  #closed = false;
  #closing = false;
  #connected = false;
  #supportsSyncOffset = false;
  #dubSocket?: Socket;
  #openingDub?: Promise<Socket>;

  private constructor(child: ChildProcessWithoutNullStreams, timeoutMs: number) {
    this.#child = child;
    this.#timeoutMs = timeoutMs;
    this.#ready = new Promise((resolve, reject) => { this.#readyResolve = resolve; this.#readyReject = reject; });
    this.#exited = new Promise(resolve => child.once('close', (exitCode, signal) => {
      this.#close('stream host exited');
      resolve();
      this.#emit({ type: 'process_exited', exitCode, signal });
    }));
    child.once('error', () => this.#close('failed to launch stream host'));
    child.stdin.on('error', () => this.#terminate('stream host control input failed'));
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', line => this.#receive(line));
  }

  /** Finds the installed desktop stream host and checks its protocol version. */
  static async launch(options: StreamHostLaunchOptions = {}): Promise<StreamHostProcess> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 0x7fffffff) {
      throw new StreamHostError('invalid_request', 'stream host timeout is invalid');
    }
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(options.executablePath ?? resolveStreamHostExecutable(), [], { stdio: 'pipe', windowsHide: true });
    } catch (error) {
      throw new StreamHostError('process_unavailable', String(error));
    }
    const host = new StreamHostProcess(child, timeoutMs);
    const timer = setTimeout(() => host.#terminate('stream host hello timed out'), timeoutMs);
    try { await host.#ready; }
    finally { clearTimeout(timer); }
    return host;
  }

  async listCameras(): Promise<StreamCamera[]> {
    return (await this.#request<{ cameras: StreamCamera[] }>('list_cameras')).cameras;
  }
  async createSession(config: StreamSessionConfig): Promise<void> { await this.#request('create_session', config); }
  async start(): Promise<void> { await this.#request('start'); }
  /** Stops capture and removes all outputs. Add outputs again before restarting. */
  async stop(): Promise<void> { await this.#request('stop'); }
  async addOutput(config: StreamOutputConfig): Promise<void> { await this.#request('add_output', config); }
  async removeOutput(outputId: string): Promise<void> { await this.#request('remove_output', { outputId }); }
  /** Sets the session's dubbing offset for newly scheduled segments across all outputs. */
  async setSyncOffset(offsetMs: number): Promise<void> {
    if (!Number.isInteger(offsetMs) || offsetMs < -1000 || offsetMs > 1000) {
      throw new StreamHostError('invalid_request', 'stream sync offset must be an integer from -1000 to 1000 ms');
    }
    if (!this.#supportsSyncOffset) {
      throw new StreamHostError('unsupported_command', 'stream sync offset requires engine 0.5.2 or later');
    }
    await this.#request('set_sync_offset', { offsetMs });
  }
  async getStatus(): Promise<StreamStatus> {
    const { session, outputs, syncOffsetMs } = await this.#request<StreamStatus>('get_status');
    return typeof syncOffsetMs === 'number' ? { session, outputs, syncOffsetMs } : { session, outputs };
  }
  async getClock(): Promise<bigint> {
    const { monotonicNow } = await this.#request<{ monotonicNow: string }>('get_clock');
    if (typeof monotonicNow !== 'string' || !/^\d+$/.test(monotonicNow)) {
      throw new StreamHostError('protocol_error', 'invalid stream host clock');
    }
    return BigInt(monotonicNow);
  }
  onEvent(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
  /** Sends one PCM frame. The host reports scheduling errors through onEvent. */
  async sendDubSegment(segment: StreamDubSegment): Promise<void> {
    const frame = encodeDubSegment(segment);
    await writeDubFrame(await this.#getDubSocket(), frame);
  }
  shutdown(): Promise<void> {
    if (!this.#closing && !this.#closed) {
      this.#closing = true;
      this.#dubSocket?.destroy();
      const timer = setTimeout(() => this.#child.kill('SIGKILL'), SHUTDOWN_TIMEOUT_MS);
      void this.#exited.then(() => clearTimeout(timer));
      void this.#request('shutdown').catch(() => {});
    }
    return this.#exited;
  }

  async #getDubSocket(): Promise<Socket> {
    if (this.#closing || this.#closed) throw new StreamHostError('process_unavailable', 'stream host is closing');
    if (this.#dubSocket && !this.#dubSocket.destroyed) return this.#dubSocket;
    this.#openingDub ??= this.#connectDub().finally(() => { this.#openingDub = undefined; });
    return this.#openingDub;
  }

  async #connectDub(): Promise<Socket> {
    const endpoint = await this.#request<DubEndpoint>('open_dub_link');
    const socket = await connectDubSocket(endpoint);
    if (this.#closing || this.#closed) {
      socket.destroy();
      throw new StreamHostError('process_unavailable', 'stream host is closing');
    }
    this.#dubSocket = socket;
    return socket;
  }

  async #request<T = void>(type: string, fields: object = {}): Promise<T> {
    if (this.#closed || (this.#closing && type !== 'shutdown')) {
      throw new StreamHostError('process_unavailable', 'stream host is closing');
    }
    if (type !== 'shutdown' && this.#pending.size >= MAX_PENDING) {
      throw new StreamHostError('invalid_state', 'too many pending stream host commands');
    }
    const id = String(++this.#nextId);
    const line = JSON.stringify({ id, command: { ...fields, type } });
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
      throw new StreamHostError('invalid_request', 'stream host command exceeds the line limit');
    }
    const result = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new StreamHostError('timeout', `stream host command timed out: ${type}`));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#child.stdin.write(line + '\n');
    });
    if (result.status === 'error') throw new StreamHostError(result.error.code, result.error.message);
    return result as T;
  }

  #receive(line: string): void {
    if (this.#closed) return;
    let envelope: Envelope;
    try { envelope = JSON.parse(line); }
    catch { return this.#terminate('stream host sent invalid JSON'); }
    if (!this.#connected) {
      if (envelope?.hello?.protocolVersion !== STREAM_HOST_PROTOCOL_VERSION) {
        return this.#terminate('stream host protocol version is unsupported');
      }
      const commands = envelope.hello.capabilities?.commands;
      this.#supportsSyncOffset = Array.isArray(commands) && commands.includes('set_sync_offset');
      this.#connected = true;
      this.#readyResolve();
    } else if (envelope?.response) {
      const { id, result } = envelope.response;
      const pending = this.#pending.get(id);
      if (!pending) return;
      if (result?.status !== 'ok' && (result?.status !== 'error' ||
          typeof result.error?.code !== 'string' || typeof result.error?.message !== 'string')) {
        return this.#terminate('stream host sent an invalid response');
      }
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(result);
    } else if (envelope?.event && typeof envelope.event.type === 'string') {
      this.#emit(envelope.event);
    } else this.#terminate('stream host sent an invalid message');
  }

  #emit(event: StreamEvent): void { for (const listener of this.#listeners) listener(event); }

  #terminate(message: string): void {
    this.#close(message);
    this.#child.kill();
  }

  #close(message: string): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#dubSocket?.destroy();
    const error = new StreamHostError('process_unavailable', message);
    this.#readyReject(error);
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}
