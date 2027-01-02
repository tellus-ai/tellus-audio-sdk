import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolveScreenCaptureExecutable } from '../../../platforms/desktop/electron/runtime/engine-runtime.js';

import type { CaptureError, CaptureResult, PixelSize, SourceRequest } from '../../client/types.js';

export interface ScreenImagesConfig {
  source: Extract<SourceRequest, { type: 'display_at' }>;
  /** 긴 변의 최대 픽셀(16 이상). 비율을 유지해 줄이고 키우지 않는다. 생략하면 원본 크기다. */
  maxLongEdge?: number;
  /** 초당 최대 장수(1~60). */
  frameRate: number;
  /** 생략하면 PNG이며 v0.5.4보다 새로운 엔진이 필요하다. 1~100을 주면 그 품질의 JPEG다. */
  jpegQuality?: number;
  captureCursor: boolean;
}

export interface ScreenImage {
  /** 이번 실행에서 받은 이미지 번호. 0부터 시작한다. */
  sequence: number;
  /** 화면이 바뀐 시각. `process.hrtime.bigint()`와 같은 OS 단조 시계다. */
  capturedAtNs: bigint;
  format: 'png' | 'jpeg';
  data: Buffer;
}

export interface ScreenImageLaunchOptions extends ScreenImagesConfig {
  executablePath?: string;
  /** 첫 이벤트와 종료를 기다리는 시간. 기본 30초. */
  timeoutMs?: number;
  /** 화면이 바뀔 때마다 부른다. 첫 장은 시작할 때의 화면이다. */
  onImage: (image: ScreenImage) => void;
  /** stop()을 부르지 않았는데 끝났을 때 한 번 부른다. 스스로 다시 시작하지 않는다. */
  onEnd?: (error: CaptureError) => void;
  /** 실행 파일의 표준 오류 한 줄. 앱 로그로 보낸다. */
  onLog?: (line: string) => void;
}

type ImageEvent =
  | { type: 'started'; engineVersion: string; size: PixelSize }
  | { type: 'image'; sequence: number; capturedAt: string; png: string }
  | { type: 'image'; sequence: number; capturedAt: string; jpeg: string }
  | { type: 'failed'; error: CaptureError };

/** 디스플레이 화면을 PNG나 JPEG로 계속 받는다. 파일을 만들지 않으며 녹화와 별개의 프로세스다. Electron main에서 쓴다. */
export class ScreenImageProcess {
  /** 이미지 크기. 실행 중에는 바뀌지 않는다. */
  readonly size: PixelSize;
  readonly engineVersion: string;
  readonly #child: ChildProcess;
  readonly #closed: Promise<void>;
  readonly #timeoutMs: number;
  readonly #markStopping: () => void;

  private constructor(
    started: Extract<ImageEvent, { type: 'started' }>,
    child: ChildProcess,
    closed: Promise<void>,
    timeoutMs: number,
    markStopping: () => void,
  ) {
    this.size = started.size;
    this.engineVersion = started.engineVersion;
    this.#child = child;
    this.#closed = closed;
    this.#timeoutMs = timeoutMs;
    this.#markStopping = markStopping;
  }

  /** 실행 파일을 띄우고 시작을 기다린다. 이 기능이 없는 구형 엔진이면 process_unavailable이다. */
  static launch(options: ScreenImageLaunchOptions): Promise<CaptureResult<ScreenImageProcess>> {
    const { executablePath, timeoutMs = 30_000, onImage, onEnd, onLog, ...config } = options;
    const unavailable = (detail: string): CaptureError => ({ code: 'process_unavailable', detail });
    let executable: string;
    try { executable = executablePath ?? resolveScreenCaptureExecutable(); }
    catch (error) { return Promise.resolve({ ok: false, error: unavailable(String(error)) }); }
    const child = spawn(executable, ['--images', JSON.stringify(config)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdin!.on('error', () => {});
    if (onLog) createInterface({ input: child.stderr! }).on('line', onLog);
    else child.stderr!.resume();

    return new Promise(resolve => {
      let started = false;
      let stopping = false;
      let ended = false;
      let failure: CaptureError | null = null;
      let markClosed: () => void = () => {};
      const closed = new Promise<void>(done => { markClosed = done; });
      const finish = (error: CaptureError) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        markClosed();
        if (!started) resolve({ ok: false, error });
        else if (!stopping) onEnd?.(error);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(unavailable(`screen images did not start within ${timeoutMs} ms`));
      }, timeoutMs);
      createInterface({ input: child.stdout! }).on('line', line => {
        if (ended || stopping) return;
        let event: ImageEvent;
        try { ({ event } = JSON.parse(line) as { event: ImageEvent }); }
        catch {
          // 실행 파일이 줄을 쓰다 죽으면 마지막 줄이 잘린다. 종료 이벤트가 이유를 알린다.
          return;
        }
        if (event.type === 'started') {
          clearTimeout(timer);
          started = true;
          resolve({ ok: true, value: new ScreenImageProcess(event, child, closed, timeoutMs, () => { stopping = true; }) });
        } else if (event.type === 'image') {
          const [format, data] = 'png' in event ? ['png', event.png] as const : ['jpeg', event.jpeg] as const;
          onImage({ sequence: event.sequence, capturedAtNs: BigInt(event.capturedAt), format, data: Buffer.from(data, 'base64') });
        } else {
          failure = event.error;
        }
      });
      child.on('error', error => finish(unavailable(error.message)));
      child.on('close', (exitCode, signal) => finish(failure ?? unavailable(
        !started && exitCode === 2
          ? 'this engine does not support screen images'
          : `screen image process exited (code ${exitCode}, signal ${signal})`,
      )));
    });
  }

  /** 캡처를 끝낸다. 부른 뒤에는 onImage와 onEnd를 부르지 않는다. 시간 안에 끝나지 않으면 강제로 끝낸다. */
  async stop(): Promise<void> {
    this.#markStopping();
    this.#child.stdin!.end();
    const timer = setTimeout(() => this.#child.kill('SIGKILL'), this.#timeoutMs);
    await this.#closed;
    clearTimeout(timer);
  }
}
