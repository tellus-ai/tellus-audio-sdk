# Tellus Audio SDK — Desktop

Electron용 설치 패키지입니다. 실행 래퍼 원본은 이 SDK 저장소의 `src/platforms/desktop/electron`에 있습니다.

```sh
npm install @tellus-ai/audio-sdk-desktop
```

고객 설치 토큰 `TELLUS_AUDIO_ENGINE_TOKEN`과 HTTPS 다운로드 서비스 `TELLUS_AUDIO_DOWNLOAD_BASE_URL`을 설정하면 postinstall이 현재 OS·CPU용 엔진을 설치합니다. macOS는 universal binary, Windows는 x64 MSVC, Linux는 x64 GNU를 지원합니다. 모델과 ORT native runtime은 엔진 archive에 포함되며 `vendor/<platform>`에 설치됩니다.

```ts
import { AudioEngine } from '@tellus-ai/audio-sdk-desktop';
import { attachEngineAuthorization } from '@tellus-ai/audio-sdk-desktop/authorization';
```

기존 Electron 캡처·장치 조회·권한·승인 API를 유지합니다. Electron 앱의 마이크·시스템 오디오 권한 안내는 앱 번들 설정에 선언합니다. 캡처는 시작 전에 서버 실행 승인을 적용합니다.

엔진을 다시 설치하려면 `npm run install:binary --prefix node_modules/@tellus-ai/audio-sdk-desktop`를 실행하고, 로딩 검증은 같은 prefix의 `npm run check:binary`로 실행합니다. 고객 설치에는 엔진 소스 저장소가 필요하지 않습니다.

## 연결할 때 앱 알리기

`identifyClient`는 어떤 앱과 기기, 사용자가 연결했는지 서버에 알립니다. `/v1/audio` 소켓이 열리고 하드웨어 정보를 다 읽으면 한 번 보냅니다. 읽는 동안 앱을 멈추지 않으며, 그 사이 소켓이 닫히면 보내지 않습니다. 실행 승인이 필요 없고 `attachEngineAuthorization`을 쓰지 않아도 됩니다. 연결할 때마다 한 번 호출하세요.

```ts
import { identifyClient } from '@tellus-ai/audio-sdk-desktop';

identifyClient(socket, {
  appName: 'My App',
  appVersion: '1.0.0',
  deviceId,                                             // 앱이 만들어 둔 기기 ID
  endUser: { subject: userId, displayName: userName },
  capture,                                              // 이 연결로 소리를 보내는 캡처
});
```

- 모든 값은 생략할 수 있습니다. 서버는 답하지 않습니다.
- `deviceId`는 앱이 넘길 때만 보냅니다. SDK는 기기 ID를 만들거나 저장하지 않습니다.
- OS와 CPU 종류, 아래의 하드웨어 정보는 SDK가 채웁니다.
- `capture`를 넘기면 엔진 버전과 그때 켜져 있는 기능(`capture.getEngineFeatures()`: `denoise`, `vad`, `aec`)을 보냅니다. 엔진을 쓰지 않는 앱은 생략하세요. 데스크톱 엔진은 마이크와 시스템 오디오를 함께 캡처할 때 에코를 제거하므로, 그때만 `aec`가 들어갑니다.

서버가 컴퓨터를 구분할 수 있도록 SDK가 아래 값을 읽어 메시지의 `device`에 넣습니다. `identifyClient`에 넘긴 소켓의 서버로만 보냅니다. 값은 해시하거나 바꾸지 않고 읽은 그대로 보냅니다.

| 값 | macOS (`ioreg`, `sysctl`) | Windows (`Win32_ComputerSystemProduct`) |
| --- | --- | --- |
| `serial_number` 일련번호 | `IOPlatformSerialNumber` | `IdentifyingNumber` |
| `hardware_uuid` 하드웨어 UUID | `IOPlatformUUID` | `UUID` |
| `manufacturer` 제조사 | `Apple` | `Vendor` |
| `model` 모델 | `hw.model` | `Name` |

- 관리자 권한이 필요 없습니다. 읽지 못한 값만 빼고 나머지는 보냅니다. Linux에서는 읽지 않습니다.
- 조립 PC의 일련번호는 `To be filled by O.E.M.` 같은 값일 수 있습니다. 그대로 보내므로 그때는 `hardware_uuid`로 구분하세요.
- SDK는 이 값을 로그에 남기지 않습니다. 소켓으로 보낸 메시지를 앱 로그에 남긴다면 일련번호와 UUID를 빼세요.

## 발화 감지

엔진 v0.4.10을 설치하고 앱에 OS 마이크 권한을 허용하세요. 서버 캡처 permit·모델 키·`AudioEngine.init()` 없이 동기 API로 감지합니다.

```ts
import { SpeechDetector } from '@tellus-ai/audio-sdk-desktop';
import type { SpeechDetectionCallback } from '@tellus-ai/audio-sdk-desktop';

const detector = new SpeechDetector();
const onSpeech: SpeechDetectionCallback = (error, event) => {
  if (error) {
    console.error('감지 종료', error.message);
    return;
  }
  if (event) console.log(event.speaking, event.timestampMs);
};

function startDetection(deviceId?: string) {
  try {
    detector.start(onSpeech, deviceId); // 생략하면 기본 마이크
  } catch (error) {
    console.error('감지 시작 실패', error);
  }
}

startDetection();
// 감지를 멈출 때 detector.stop()을 호출합니다.
```

`speaking`과 `timestampMs`만 전달합니다. `timestampMs`는 이번 시작 이후 처리된 마이크 오디오 길이(ms)입니다. 첫 완전한 1.024초 창이 끝날 때, 이후에는 발화 상태가 바뀔 때 이벤트를 받습니다.

승인·설정이 유효한 캡처는 감지를 종료하고 마이크를 넘겨받습니다. 승인이나 설정 검증에 실패하면 감지를 계속합니다. 실행 중 선점은 이벤트 없이 callback에 `speech_detection_preempted_by_capture`를 한 번 전달합니다. 시작 대기 중 선점되거나 캡처가 이미 우선권을 가진 경우 `start()`가 callback 호출 없이 같은 오류를 던집니다.

캡처가 일시정지되어도 우선권을 유지합니다. 캡처 종료 후 `startDetection()`을 다시 호출하세요. `stop()` 이후 도착한 이벤트는 버립니다.

## 엔진 로그

엔진 v0.4.11이 필요합니다. 엔진 로그를 어디에 남길지는 앱이 정합니다. 로그 출력이 실패해도(앱을 띄운 쪽이 stdout·stderr를 닫은 경우 포함) 어떤 API 결과도 바뀌지 않습니다. 운영에서는 `onLog`로 받아 앱 로그에 남기고 콘솔 출력은 끄세요.

```ts
import { initLogging } from '@tellus-ai/audio-sdk-desktop';
import type { EngineLogEntry } from '@tellus-ai/audio-sdk-desktop';

initLogging({
  level: 'audio_capture=info', // EnvFilter 문법. 기본값 'audio_capture=info'
  console: false,              // 기본값 false. true면 프로세스 stdout에도 씁니다
  onLog: (entry: EngineLogEntry) => appLogger.log(entry.level, `[engine] ${entry.target} ${entry.message}`),
});
```

- 호출할 때마다 레벨·콘솔 출력·`onLog` 설정 전체를 바꿉니다. `onLog`를 생략하면 앱으로 전달하지 않습니다.
- `entry`는 `{ level, target, message, timestampMs }`입니다. `message`는 이벤트 메시지 뒤에 나머지 필드를 `key=value`로 붙인 문자열이고 `timestampMs`는 Unix epoch ms입니다.
- `onLog`는 JS 스레드에서 비동기로 한 건씩 호출됩니다. 엔진 스레드는 앱을 기다리지 않습니다. 전달 대기 로그가 1024건을 넘으면 새 로그를 버리고 다음 전달에 `N engine log entries dropped` 경고 항목을 붙입니다.
- `onLog`가 던진 예외는 무시하며 로그 전달은 Node 이벤트 루프를 붙잡지 않습니다.
- 잘못된 레벨은 `logging_level_invalid`를 던지고 기존 설정을 유지합니다.
- `initLogging('audio_capture=debug')`처럼 문자열로 부르면 기존처럼 stdout 콘솔 출력을 켭니다.

## 장치 선택

```ts
import { AudioEngine, listAudioDevices } from '@tellus-ai/audio-sdk-desktop';

const microphones = await listAudioDevices('microphone');
const systemAudio = await listAudioDevices('system_audio');
// 앱 선택 UI가 목록의 ID를 넘긴다.
async function createEngine(micDeviceId: string, systemAudioDeviceId: string) {
  return AudioEngine.init({ micEnabled: true, speakerEnabled: true, micDeviceId, systemAudioDeviceId });
}
```

`speakerEnabled`와 `systemAudioDeviceId`는 시스템 소리 녹음 대상입니다. SDK 재생 출력 선택은 Desktop에서 지원하지 않습니다. Windows는 CPAL 출력 ID, macOS는 14.2+ CoreAudio Tap 출력 UID, Linux는 PulseAudio sink ID를 사용합니다. Linux의 ALSA 기본 경로 alias와 macOS ScreenCaptureKit의 명시 출력 선택은 `unsupported`로 거부합니다. OS 입력 볼륨은 유지하며 게인은 해당 캡처의 처리된 신호에만 적용합니다.

## Electron에서 브라우저 마이크로 전환

기본값은 꺼짐입니다. 기본 마이크만 Opus로 캡처할 때 `enableMicrophoneFallback: true`를 지정하면 엔진이 입력 장치를 열지 못하거나 PCM 수신이 끊겼을 때 렌더러의 마이크로 한 번 전환할 수 있습니다. 마이크 권한 거부, 엔진 승인 만료, 모델 오류로는 전환하지 않습니다. 네이티브 `micDeviceId` 지정, 시스템 오디오 캡처, 녹화용 오디오 소스, `pauseAndDrain()`과 `resumeWhenReady()`는 이 모드와 함께 쓸 수 없습니다.

메인 프로세스에서 캡처를 시작하기 전에 앱의 IPC로 렌더러를 제어할 드라이버를 등록합니다. 아래 `bridge`는 앱에서 구현합니다. `start`는 첫 PCM을 엔진이 수락했을 때, `stop`은 렌더러 리소스 해제 후에 완료돼야 합니다.

```ts
import { AudioEngine } from '@tellus-ai/audio-sdk-desktop';
import type { BrowserMicrophoneDriver, BrowserMicrophoneFrame } from '@tellus-ai/audio-sdk-desktop';

async function prepareCapture(bridge: BrowserMicrophoneDriver) {
  const engine = await AudioEngine.init({
    micEnabled: true, speakerEnabled: false, transport: { codec: 'opus' },
    enableMicrophoneFallback: true,
  });
  const capture = engine.createCapture();
  capture.setMicrophoneFallbackDriver(bridge);
  const pushPcm = (frame: BrowserMicrophoneFrame) => capture.pushBrowserMicrophonePcm(
    frame.samples, frame.sampleRate, frame.timestampMs, frame.inputGeneration,
  );
  return { capture, pushPcm };
}
```

기존 서버 승인 절차를 완료한 후 `capture.start()`를 호출합니다. 메인 프로세스에서 IPC 발신 창과 최상위 프레임, 캡처 세션을 검증한 뒤 PCM은 위의 `pushPcm`으로, 오류는 `capture.reportBrowserMicrophoneError(error)`로 전달하세요. `getStatus()`의 `microphoneBackend`, `microphoneFallbackReason`, `microphoneInputGeneration`으로 전환 상태를 확인할 수 있습니다. 일시정지나 종료 후 이전 세대에서 늦게 도착한 PCM은 `false`로 거부합니다.

렌더러에서는 별도 ESM을 가져옵니다. 패키징할 때 `require.resolve('@tellus-ai/audio-sdk-desktop/microphone-worklet.js')`로 찾은 파일을 앱의 정적 리소스로 복사합니다. `workletUrl`에는 해당 파일을 렌더러에서 불러올 수 있는 URL을 지정하세요.

```ts
import { BrowserMicrophoneCapture } from '@tellus-ai/audio-sdk-desktop/renderer';
import type { BrowserMicrophoneRequest, BrowserMicrophoneSink } from '@tellus-ai/audio-sdk-desktop/renderer';

const browser = new BrowserMicrophoneCapture({ workletUrl: '/audio/microphone-worklet.js' });
export const start = (request: BrowserMicrophoneRequest, sink: BrowserMicrophoneSink) =>
  browser.start(request, sink);
export const stop = () => browser.stop();
```

앱의 preload를 통해 `sink.pushPcm`은 메인 프로세스의 수락 여부를 반환하고 `sink.onError`는 오류를 전달해야 합니다. 브라우저 마이크 권한은 전환 요청을 받은 신뢰할 수 있는 창에만 허용하세요. [엔진의 Electron 연동 예제](https://github.com/tellus-ai/Tellus-audio-engine/blob/v0.5.4/docs/desktop-api.md)

## 카메라 녹화

macOS와 Windows에서 엔진 v0.5.0 이상을 사용합니다. 장치 목록과 권한 상태는 카메라를 열지 않고 조회할 수 있습니다. 사용자가 접근을 요청하면 `requestInitialCameraPermissionOpen()` 또는 `requestCameraPermission()`을 호출한 뒤 `checkCameraCapturePermissionInfo().granted`를 다시 확인합니다. 권한 요청의 `opened`는 창을 열었는지 알려 줍니다.

```ts
import {
  ScreenCaptureProcess, checkCameraCapturePermissionInfo, listCameraDevices,
} from '@tellus-ai/audio-sdk-desktop';

if (!checkCameraCapturePermissionInfo().granted) throw new Error('Camera access is required');
const device = listCameraDevices().find(camera => camera.isDefault);
const launched = await ScreenCaptureProcess.launch({ root: recordingsDirectory });
if (!launched.ok) throw new Error(launched.error.detail);
const recorder = launched.value;
try {
  const started = await recorder.start({
    captureId: conversationId,
    source: { type: 'camera', deviceId: device?.id },
    output: { type: 'file', label: 'camera' },
    captureCursor: false,
  });
  if (!started.ok) throw new Error(started.error.detail);
  const opened = await recorder.openGate();
  if (!opened.ok) throw new Error(opened.error.detail);
  await waitForUserToStop();
  const stopped = await recorder.stop();
  if (!stopped.ok) throw new Error(stopped.error.detail);
  console.log(stopped.value.file);
} finally {
  await recorder.shutdown();
}
```

`deviceId`를 생략하면 시스템 기본 카메라를 사용합니다. 카메라 녹화는 영상으로 MP4를 만들며 `includeAudio`의 기본값은 `false`입니다.

## 실시간 더빙 송출

Electron 메인 프로세스에서 `@tellus-ai/audio-sdk-desktop/stream`의 `StreamHostProcess`를 사용합니다. 엔진 v0.5.4는 macOS의 `bin/stream-host`와 Windows의 `bin/stream-host.exe`를 제공합니다. Electron 패키징 시 실행 파일이 `app.asar.unpacked`에 포함되도록 설정합니다. RTMP(S) 주소의 스트림 키는 메인 프로세스에서 관리합니다.

```ts
import { StreamHostProcess } from '@tellus-ai/audio-sdk-desktop/stream';

const host = await StreamHostProcess.launch();
const unsubscribe = host.onEvent(handleStreamEvent);
try {
  await host.createSession({ camera: {} });
  await host.addOutput({ outputId: 'en', language: 'en', url: publishUrl, delayMs: 5000 });
  await host.start(); // 여기서 카메라를 엽니다.
  for await (const segment of translatedSpeech) {
    await host.sendDubSegment({
      outputId: 'en',
      seq: segment.seq,
      sourceStartNs: segment.originalSpeechStartNs,
      sampleRate: 48000,
      channels: 1,
      format: 's16le',
      pcm: segment.pcm,
    });
  }
  await host.stop();
} finally {
  unsubscribe();
  await host.shutdown();
}
```

`sourceStartNs`는 원본 발화가 시작된 시각을 엔진의 단조 시계 기준으로 나타낸 `bigint`입니다. 앱의 시계가 다르면 `getClock()` 요청 전후의 앱 시각과 엔진 시각으로 기준을 맞춥니다. `seq`는 출력별로 엄격히 증가하는 `bigint`입니다. `sendDubSegment`는 PCM을 로컬 연결에 쓴 뒤 반환합니다. 예약 오류와 늦은 구간은 `onEvent`로 받습니다. 출력은 세션당 최대 다섯 개이고, `stop()`은 출력을 모두 제거합니다. 재시작 전 같은 출력을 다시 추가합니다.

엔진 v0.5.2부터 세션을 만든 뒤 `setSyncOffset(offsetMs)`로 다음 더빙 구간부터 모든 출력에 적용할 싱크 오프셋을 정할 수 있습니다. 범위는 −1000~1000ms의 정수입니다. 양수는 더빙을 늦추고 음수는 앞당깁니다. 현재 값은 `getStatus().syncOffsetMs`로 읽습니다.

`onEvent`의 `video_timing`으로 카메라 촬영부터 인코딩까지의 구간별 지연과 보정량을 받을 수 있습니다. `stats.dubLatencyMs`는 해당 통계 구간에서 받은 더빙 중 가장 큰 도착 지연입니다. [엔진 송출 프로토콜](https://github.com/tellus-ai/Tellus-audio-engine/blob/v0.5.4/docs/stream-host-protocol.md)

## 실시간 화면 이미지

macOS와 Windows에서 디스플레이 화면을 JPEG로 계속 받습니다. 화면을 AI 모델에 보내는 용도이며 파일을 만들지 않습니다. 엔진 v0.5.4 이상이 필요하며, v0.5.3 이하에서는 `launch`가 `process_unavailable`을 돌려줍니다. macOS는 앱에 화면 기록 권한이 필요합니다.

```ts
import { ScreenImageProcess } from '@tellus-ai/audio-sdk-desktop';
import type { ScreenImage } from '@tellus-ai/audio-sdk-desktop';

let latest: ScreenImage | undefined;
const launched = await ScreenImageProcess.launch({
  source: { type: 'display_at', point: { x: 100, y: 100 } },
  maxLongEdge: 1920,
  frameRate: 10,
  jpegQuality: 80,
  captureCursor: true,
  onImage: image => { latest = image; },
  onEnd: error => console.error('화면 캡처 종료', error.code, error.detail),
});
if (!launched.ok) throw new Error(launched.error.detail);
// 모델에 보낼 때 latest.jpeg(Buffer)를 씁니다.
await launched.value.stop();
```

- 화면이 바뀔 때만 `onImage`를 부릅니다. `frameRate`는 초당 최대 장수입니다.
- 앱이 느리면 엔진이 밀린 화면을 버리고 최신 화면을 보냅니다. 앱도 마지막 한 장만 보관하는 것을 권장합니다.
- 디스플레이 분리 등으로 멈추면 `onEnd`를 한 번 부르고 끝납니다. Windows는 화면 잠금, UAC 창, 해상도 변경 때도 끝날 수 있습니다. 계속 받으려면 앱이 간격을 두고 다시 `launch`합니다.
- 녹화(`ScreenCaptureProcess`)와 별개의 프로세스입니다. `@tellus-ai/audio-sdk-desktop/screen`에서도 가져올 수 있습니다.

## DSP mixed 오디오를 포함한 MP4

macOS·Windows에서 `ScreenCaptureProcess`를 desktop 진입점 또는 `@tellus-ai/audio-sdk-desktop/screen`으로 가져옵니다. 이 API를 포함한 native kit가 필요하며, 구형 실행 파일이나 오디오 기능이 없는 엔진은 요청을 명시적으로 거부합니다.

```ts
import { ScreenCaptureProcess } from '@tellus-ai/audio-sdk-desktop';

const launched = await ScreenCaptureProcess.launch({ root: recordingsDirectory });
if (!launched.ok) throw new Error(launched.error.detail);
const recorder = launched.value;
const started = await recorder.start({
  captureId: conversationId,
  source: { type: 'display_at', point: { x: 100, y: 100 } },
  output: { type: 'file', label: 'meeting' },
  captureCursor: true,
  includeAudio: true,
  audioCapture: existingRunningAudioCapture,
});
if (!started.ok) throw new Error(started.error.detail);
const opened = await recorder.openGate();
if (!opened.ok) throw new Error(opened.error.detail);
// closeGate/openGate로 일시정지/재개한다.
const stopped = await recorder.stop();
if (!stopped.ok) throw new Error(stopped.error.detail);
console.log(stopped.value.file, stopped.value.audio);
await recorder.shutdown();
```

`includeAudio` 기본값은 false입니다. true이면 기존 캡처의 활성 마이크·시스템 오디오를 소스별 DSP 처리 후 녹화 시각에 맞춰 혼합하고 AAC-LC/48kHz/mono/128kbps 한 트랙으로 저장합니다. raw PCM을 대신 저장하지 않습니다. 기본16kHz mix는 녹화 작업자에서48kHz로 변환하며 이미 제거된 주파수 대역을 복원하지 않습니다. 게인·음소거·잡음 제거는 기존 캡처 설정을 따릅니다.

화면 프로세스가 오디오 장치를 다시 열지 않으며, MP4 종료는 해당 녹화 연결만 해제합니다. 기존 AudioCapture는 호출자가 계속 소유합니다. 하나의 AudioCapture에는 녹화 연결 하나만 허용합니다. 장치를 막 시작했다면 실제 PCM 콜백 수신을 확인한 뒤 gate를 여세요. 입력 준비 전 공백은 `audio.gaps`로 보고됩니다. `audio.paddingSamples`는 마지막 영상 표시 구간을 맞추기 위한 끝 무음입니다. 분수 샘플 경계의 반올림도 gaps에 포함할 수 있어 모든 gaps를 장치 손실로 해석하지 않습니다.

웹·모바일의 소리 포함 MP4는 이번 desktop API의 지원 범위에 포함되지 않습니다.

Windows 시험용 엔진·SDK checkout과 로컬 native kit 연결, 장치·재시작·복합 부하·실제 player 검증은 [Windows mixed MP4 인수인계](https://github.com/tellus-ai/Tellus-audio-engine/blob/feat/mp4-mixed-audio-handoff/docs/windows-mp4-mixed-audio-handoff.md)를 따릅니다. 이 소스 PR은 기존 release manifest를 갱신하지 않으므로, 새 SDK 소스만 설치하고 기존0.4.3 native archive로 새 기능을 검증했다고 판정하지 않습니다.

### 일시정지 중 녹화 오디오 연결 유지 (`audioPauseMode`)

기본값은 `'abort'`로, 일시정지 때 녹화 오디오 연결을 끊고 재개하려면 새 연결이 필요합니다. `'keepalive'`는 같은 연결을 유지합니다. 엔진 v0.4.6 이상의 native kit가 필요하며, 지원 여부는 `recorder.recordingAudioPauseKeepaliveSupported`로 확인합니다.

```ts
if (recorder.recordingAudioPauseKeepaliveSupported) {
  await recorder.start({ /* ... */ includeAudio: true, audioCapture, audioPauseMode: 'keepalive' });
}
```

`AudioCapture`를 직접 연결할 때는 `capture.createRecordingAudioSource({ pauseMode: 'keepalive' })`를 씁니다. 방식은 소스를 만들 때 정하며 세션 중에는 바꿀 수 없습니다. `audioPauseMode`는 화면 실행 파일로 전달하지 않습니다.

- 닫힌 게이트 중 일시정지를 허용합니다. 엔진은 일시정지 중과 재개 뒤 첫 PCM 전에만 500ms마다 Keepalive를 보냅니다. 녹화 중에는 보내지 않으므로 오디오가 2초 넘게 멈추면 화면 실행 파일이 `recording audio link idle timeout`으로 실패시킵니다.
- 열린 게이트 중 일시정지한 구간은 무음으로 기록합니다.
- `RecordingOutput.pauses`는 정상 결과이며 오류가 아닙니다.
- 재개 뒤 `resumeWhenReady()`가 끝나면 게이트를 엽니다.
- 일시정지 중이나 재개 직후 첫 PCM 전에 stop해도 정상 종료합니다.
- 네이티브 입력 전용입니다. 브라우저 마이크나 마이크 대체 경로는 `recording_audio_requires_native_input`으로 거부합니다.
- 지원하지 않는 실행 파일에 `'keepalive'`를 요청하면 `start`가 invalid로 거절합니다 (`audioPauseMode must be abort or keepalive`, `audioPauseMode keepalive requires recording audio pause keepalive support`).

새 실패 코드: `recording_audio_invalid_pause_mode`(`pauseMode`가 `'abort'`·`'keepalive'`가 아님), `recording_audio_generation_unavailable`(재개 때 믹서 녹화 세대를 새로 받지 못함). 기존 코드는 바뀌지 않았습니다. 엔진 v0.4.6 전의 구버전 native에서는 `'keepalive'`가 무시되거나 거부될 수 있습니다.

### 입력 지연·오류에도 녹화 이어 가기 (엔진 v0.4.16, SDK 0.3.16)

엔진 v0.4.16부터 화면 녹화는 인코더 정체, 입력 지연, 일시적 오류로 바로 끝나지 않고 이어 가며 원인을 이벤트와 결과에 남깁니다.

- `onEvent`의 `issue`에 다음이 추가됐습니다. 모두 녹화가 이어지는 동안 오는 알림입니다.
  - `access_lost`: macOS 화면 캡처를 빠른 재시도 안에 다시 열지 못해 5초 간격으로 계속 시도합니다. 다시 열리면 `access_lost_recovered`가 옵니다.
  - `recording_audio_restarted`: keepalive 녹화 오디오가 시각 이상이나 대기열 초과로 구간을 다시 시작했습니다.
  - `recording_audio_link_lost`: `audioLinkLoss: 'continue'` 세션의 녹화 오디오 연결이 끊겼습니다.
  - `capture_overloaded`·`capture_overload_cleared`: 1초 창에서 슬롯의 10% 이상을 버렸거나, 그 상태가 풀렸습니다.
- `stats`의 `dropped`는 원인별 필드(`droppedBusy`·`droppedSkipped`·`droppedEncoder`·`droppedBeforeKeyframe`·`droppedOutsideGate`)로도 옵니다.
- 결과 `audio`에 선택 필드 `lateSamples`·`restarts`·`linkLosses`·`detachedSamples`·`overflowSamples`가 붙습니다. 오디오가 영상보다 1.5초 넘게 늦으면 그 구간을 무음(`gaps`)으로 채우고, 뒤늦게 온 PCM은 `lateSamples`로 셉니다.
- `start`의 `audioLinkLoss`는 keepalive 녹화 오디오 연결이 녹화 중에 끊겼을 때의 처리입니다. 기본 `'end'`는 그때까지를 interruption으로 게시하며 이전과 같습니다. `'continue'`는 녹화를 이어 가고 끊긴 뒤를 무음으로 채웁니다.
  - `ScreenCaptureProcess`에는 끊긴 연결을 다시 붙이는 API가 아직 없습니다. `'continue'`를 쓰면 끊긴 뒤 나머지가 무음으로 남습니다.
  - 엔진 v0.4.16 전의 실행 파일은 이 필드를 몰라 `start`를 거절합니다.

## 디지털 게인

```ts
const engine = await AudioEngine.init({
  micEnabled: true, speakerEnabled: true,
  micGainDb: -3, speakerGainDb: -6,
  autoGainControl: { enabled: false }, // 자동 보정은 명시적으로 켤 때만 사용
});
const capture = engine.createCapture();
capture.setMicGainDb(0);
capture.setSpeakerGainDb(-3);
```

게인 기본값은 0 dB, 범위는 -60..+12 dB입니다. `speakerGainDb`는 캡처한 시스템 오디오를 조절하며 재생 볼륨을 바꾸지 않습니다. `rawAudio.mic`·`rawAudio.speaker`는 게인 적용 전 원본입니다. 시작·재개 시 마이크 입력을 100%로 올리던 동작은 제거되었고 OS 수준을 그대로 둡니다. 자동 보정은 `autoGainControl: { enabled: true }`로 선택합니다. 한계값·이전 API 호환·배포 요건은 [공통 안내](../../README.md#디지털-게인과-자동-보정)를 참고하세요. 구형 엔진에서 명시 설정과 setter는 `audio_gain_unsupported`입니다.

신규 native API를 포함한 엔진 빌드가 필요합니다. 현재 고정된 release artifact의 갱신 정책은 [저장소 README](../../README.md#유지보수-빌드)를 확인하세요. 기존 `listMicDevices()`와 `listSpeakerDevices()`의 이름 목록 계약은 유지합니다.

비동기 캡처 오류는 기존 `onError(error, captureError)` 계약을 유지하며 장치 상태를 `captureError.deviceStatus`로 제공합니다. 캡처 시작이 throw한 장치 실패는 오류의 `deviceStatus`, 이후 상태는 `capture.getStatus().deviceStatus`에서 읽습니다.

## 소음 제거 켜고 끄기

캡처를 멈추지 않고 마이크 소음 제거를 켜거나 끕니다.

```ts
await capture.setDenoiseEnabled(false); // 다음 마이크 처리 청크부터 소음 제거를 건너뜀
await capture.setDenoiseEnabled(true);  // 생성 때 정한 denoiseMode로 다시 켬
```

- `Promise<void>`를 반환합니다. 생성 직후, 녹음·일시정지 중, `stop()` 뒤에 언제든 부를 수 있습니다. 실행 중이면 다음 마이크 처리 청크부터 반영하며 세션은 `recording`을 유지하고 불연속도 보고하지 않습니다.
- 끄면 소음 제거기가 보류하던 오디오를 처리해 한 번에 내보낸 뒤 원본으로 잇습니다. 켜면 소음 제거기만 새로 시작하므로 출력 지연이 한 번 늘어납니다(`close_talk` 약 330 ms, `general` 약 30 ms). 두 경계는 5 ms 크로스페이드로 잇습니다.
- 같은 값은 아무것도 하지 않고 resolve합니다. 호출이 겹치면 마지막 호출이 이깁니다.
- 바꾼 값은 같은 인스턴스의 다음 `start()`에도 씁니다. 처음 `setDenoiseEnabled`를 부르기 전까지는 매 `start()`가 설정의 `denoiseEnabled`를 따릅니다.
- `getStatus().denoiseActive`는 원하는 상태를 보고합니다. 끄기는 부른 즉시 `false`, 켜기는 resolve한 뒤 `true`이고, `start()`에서 모델을 올리지 못하면 `false`입니다.
- 모델을 쓸 수 없으면 상태를 바꾸지 않고 엔진의 `model_required: <원인>`으로 reject합니다.
- 이 API는 엔진 v0.4.12 이상이 필요하며(SDK 0.3.12부터 고정), 구형 kit에서는 `denoise_toggle_unsupported: install a native engine with runtime denoise toggle support`로 reject합니다(동기로 던지지 않습니다).

## 마이크 권한 확인을 JS 스레드 밖에서 하기

`checkMicCapturePermissionInfo()`는 Windows에서 마이크 stream을 실제로 열어 보므로 JS 스레드를 수십 ms 막을 수 있습니다. UI나 이벤트 루프 스레드에서는 같은 점검을 작업 스레드에서 실행하는 비동기판을 씁니다.

```ts
import { checkMicCapturePermissionInfoAsync } from '@tellus-ai/audio-sdk-desktop';

const result = await checkMicCapturePermissionInfoAsync();
// 동기판과 같은 형식: { granted, status, backend, permissionScope, message, error?, rawStatus, rawResult, ... }
```

- 결과 형식과 실패 처리는 동기판과 같습니다. 점검이 실패해도 reject하지 않고 `granted: false`와 `error`를 담은 결과로 resolve합니다.
- 동기판 `checkMicCapturePermissionInfo()`는 그대로 있습니다.
- 작업 스레드 실행은 엔진 v0.4.14 이상이 필요합니다(SDK 0.3.14부터 고정). 그 전 kit에서는 같은 동기 점검을 실행한 뒤 resolve하므로 호출은 그대로 동작하지만 JS 스레드는 막힙니다.

## close_talk 임계값과 소음 저감 상한

```ts
const engine = await AudioEngine.init({
  denoiseMode: 'close_talk',
  closeTalkThresholdDb: 30,        // 게이트 열림 임계값, 기본 30
  denoiseAttenuationLimitDb: 12,   // 소음 저감 상한, 기본 12
});
const capture = engine.createCapture();
capture.setCloseTalkThresholdDb(24);
capture.setDenoiseAttenuationLimitDb(9);
```

`closeTalkThresholdDb`는 close_talk 게이트가 열리는 임계값(유한한 0..60 dB, 엔진 기본 30)입니다. 낮추면 작은 소리도 통과해 멀리 있는 말소리가 더 들어오고, 높이면 입에 가까운 큰 소리만 통과해 먼 소리와 소음은 줄지만 작은 목소리가 잘릴 수 있습니다. `denoiseAttenuationLimitDb`는 close_talk의 소음 저감 상한을 양수 dB 크기로 지정합니다(유한한 0..60 dB, 엔진 기본 12). 엔진이 입력을 10^(-dB/20)만큼 되섞어 저감폭을 제한합니다. 상한을 키우면 소음은 더 줄지만 작은 목소리도 함께 지워질 수 있다. 일반(general) 모드는 상한이 없습니다. 두 setter는 다음 10 ms hop부터 적용되며 보관 중인 오디오와 학습된 레벨은 유지합니다. SDK는 엔진 기본값을 주입하지 않습니다.

`getStatus()`의 `closeTalkThresholdDb`·`denoiseAttenuationLimitDb`는 선택 필드이며, 지원하지 않는 엔진에서는 없습니다(`undefined`). 범위를 벗어나거나 유한하지 않은 값은 native가 던지는 `invalid_close_talk_threshold_db...`·`invalid_denoise_attenuation_limit_db...` 오류를 그대로 전달합니다. 이 API는 엔진 v0.4.5 이상이 필요하며, 구형 kit에서는 `close_talk_threshold_unsupported: install a native engine with close-talk threshold support`·`denoise_attenuation_limit_unsupported: install a native engine with denoise attenuation limit support` 오류를 던집니다. 설정을 명시하면 생성자에서, setter는 호출 시점에 던집니다.

general 모드는 `generalDenoiseAttenuationLimitDb`를 지정하지 않으면 소음 저감 상한이 없는 무제한입니다. 유한한 0..60 dB를 주면 general 모드에서 입력을 10^(-db/20) 비율로 되섞어 저감을 제한하고(close_talk에는 영향 없음), `capture.setGeneralDenoiseAttenuationLimitDb(9)`로 런타임에 바꾸며 `null`은 무제한으로 되돌립니다(`undefined`는 거부됩니다). `getStatus().generalDenoiseAttenuationLimitDb`는 선택 필드입니다. 범위를 벗어난 값은 `invalid_general_denoise_attenuation_limit_db`, 구버전 엔진은 `general_denoise_attenuation_limit_unsupported`입니다. 엔진 v0.4.8 이상이 필요합니다.

## close_talk 튜닝과 학습 레벨

```ts
const engine = await AudioEngine.init({
  denoiseMode: 'close_talk',
  closeTalkHoldMs: 250,            // 열림 근거가 끊긴 뒤 더 여는 시간, 기본 250
  closeTalkKeepGapDb: 4,           // 열린 게이트 유지 기준 = 열림 임계값 - 이 값, 기본 4
  closeTalkLevelMarginDb: 2,       // 학습 레벨 - 이 값 이상이면 열림 근거, 기본 2
  closeTalkLevelMinDbfs: -20,      // 학습 레벨이 이 값 이상일 때만 크기 보조 사용, 기본 -20 (-100..=0 dBFS)
  closeTalkLearnedLevelDbfs: null, // 앞 capture에서 받은 학습 레벨, 기본 null
});
const capture = engine.createCapture();
capture.setCloseTalkHoldMs(400);
capture.setCloseTalkLearnedLevelDbfs(null); // 학습 레벨을 직접 지울 때
```

`closeTalkHoldMs`(유한한 0..2000 ms, 엔진 기본 250)는 열림 근거가 끊긴 뒤 게이트를 더 열어 두는 시간입니다. 늘리면 말끝이 덜 잘리지만 말 뒤의 소음도 더 남습니다. 닫힌 게이트는 값을 늘려도 새 근거 없이 다시 열리지 않습니다. `closeTalkKeepGapDb`(유한한 0..20 dB, 엔진 기본 4)는 열린 게이트를 유지하는 기준이 열림 임계값보다 낮은 폭이고, `closeTalkLevelMarginDb`(유한한 0..20 dB, 엔진 기본 2)는 학습한 내 말소리 레벨에서 이만큼 낮은 소리까지 열림 근거로 인정하는 폭입니다. 세 setter는 동기이고 다음 10 ms hop부터 적용되며 보관 중인 오디오와 학습 레벨은 유지합니다. SDK는 엔진 기본값을 주입하지 않습니다.

학습 레벨은 capture 객체에 속합니다. pause/resume, stop/start, 음소거, hold, 마이크 재시작을 지나도 남고, general·denoise 꺼짐 중에 넣은 값은 저장해 두었다가 다음 close_talk 게이트가 이어 씁니다. `setCloseTalkLearnedLevelDbfs(dbfs)`는 학습 기록을 비우고 학습 레벨을 `dbfs`(유한한 -100..0 dBFS)로 두며, `null`이면 학습 레벨도 지웁니다. 이것과 새 capture 외에는, 앞서 연 마이크와 장치 id가 다른 마이크가 열릴 때(`micDeviceId` 변경이나 OS 기본 입력 변경) 엔진이 학습을 스스로 지웁니다. 다른 마이크에서 배운 레벨은 맞지 않기 때문입니다. 새 capture에서 학습을 이어 가려면 앞 capture의 `getStatus().closeTalkLearnedLevelDbfs`를 `closeTalkLearnedLevelDbfs` 설정으로 넘깁니다(기록은 넘어가지 않고 주입값으로 시작합니다).

`closeTalkLevelMinDbfs`는 동기 setter `setCloseTalkLevelMinDbfs(dbfs)`로도 바꿉니다. `closeTalkLevelMinDbfs`(유한한 -100..0 dBFS, 기본 -20)는 크기 보조(학습 레벨 - 여유 이상이면 열림)를 쓰는 하한으로, 학습한 레벨이 이 값 이상일 때만 크기 보조가 동작합니다. 15-30 cm에서 쓰면 학습 레벨이 -20보다 낮아 크기 보조가 꺼지므로 -32처럼 낮추면 더 작은 학습 음성에서도 동작합니다. 대신 멀거나 작은 목소리, 12 dB 감쇠 한도를 통과한 큰 소음이 게이트를 열 수 있습니다. 엔진 v0.4.9+가 필요하며 구형 엔진에서는 기본값(-20)이 아닌 값을 설정하면 unsupported 오류가 납니다.

`getStatus()`는 `closeTalkHoldMs`·`closeTalkKeepGapDb`·`closeTalkLevelMarginDb`·`closeTalkLevelMinDbfs`(저장값), `closeTalkLearnedLevelDbfs`(게이트가 쓰는 학습 레벨, 게이트가 없으면 저장된 주입값, 없으면 `null`, stop 뒤에도 마지막 값), `closeTalkLevelLearned`(자체 학습 값일 때만 `true`)를 보고합니다. 출력 청크의 `closeTalkGate`는 그 청크의 마이크 오디오를 close_talk 게이트가 처리했을 때 `{ open, openRatio, lsnrDb, levelDbfs, learnedLevelDbfs }`이고 그 밖(general·denoise 꺼짐·음소거·hold·스피커 전용)에는 `null`입니다. 값은 청크 오디오를 낸 10 ms hop의 판정이라 게이트 보류(300 ms)가 반영되어 있습니다. 모든 상태 필드와 `closeTalkGate`는 선택 필드이고 지원하지 않는 엔진에서는 없습니다(`undefined`).

범위를 벗어나거나 유한하지 않은 값은 native가 던지는 `invalid_close_talk_hold_ms: expected a finite value within 0..=2000`, `invalid_close_talk_keep_gap_db: ...0..=20`, `invalid_close_talk_level_margin_db: ...0..=20`, `invalid_close_talk_learned_level_dbfs: expected a finite value within -100..=0 or null` 오류를 그대로 전달합니다. 구형 kit에서는 setter마다 `close_talk_hold_unsupported: install a native engine with close-talk hold support`, `close_talk_keep_gap_unsupported: install a native engine with close-talk keep gap support`, `close_talk_level_margin_unsupported: install a native engine with close-talk level margin support`, `close_talk_learned_level_unsupported: install a native engine with close-talk learned level support`를 던집니다. 설정을 명시하면 생성자에서, setter는 호출 시점에 던집니다. `closeTalkLearnedLevelDbfs: null`은 엔진 기본값이라 구형 kit에서도 던지지 않습니다.

## 입력 hold

앱의 업링크를 끄는 동안(예: TTS 재생) 마이크 입력이 적응 상태를 오염시키지 않도록 입력을 보류합니다.

```ts
// 업링크를 끌 때
capture.holdInput();
// 업링크를 다시 켤 때
capture.releaseInput();
```

두 메서드는 `void`를 반환하며 동기로 실행됩니다. 데스크톱 캡처에는 `reset()`이 없으므로 release 뒤에 따로 호출할 것은 없습니다.

- 멱등입니다. 이미 hold 중인 `holdInput()`과 hold 중이 아닌 `releaseInput()`은 아무것도 하지 않고 성공합니다.
- 시작 전에 호출해도 되고, 상태는 `pause()`/`resume()`, `stop()`/`start()` 뒤에도 유지됩니다.
- hold 동안 엔진은 소음 추정치, close_talk 학습 레벨, AGC 같은 적응 상태를 얼려 두고 출력 청크를 내지 않으며 VAD도 돌지 않습니다. 그래서 TTS 소리가 학습에 섞이지 않습니다.
- `releaseInput()`은 엔진 안에 보류된 오디오(denoise 모델이 가진 오디오 이력 포함)를 버리고 VAD 게이트를 이벤트 없이 닫힌 상태로 되돌립니다. `speech_gate_opened`는 release 뒤 다음 발화에서 나옵니다. 실제로 hold가 있었던 뒤라면 다음 청크의 `discontinuity`가 reason `input_held`입니다(hold 중이 아닐 때의 release는 아무것도 하지 않습니다).
- release는 적응 상태(DFN3 소음 추정치·close_talk 학습값·AGC)를 hold 직전 값 그대로 이어 갑니다. 캡처를 새로 만들면 처리 이력이 모두 사라지므로 같은 효과가 아닙니다.
- `getStatus().inputHeld`는 선택 필드이며, 입력 hold를 지원하지 않는 엔진에서는 없습니다(`undefined`).
- release 뒤에는 hold 이전·도중의 마이크 소리가 출력되지 않습니다. 단 release 때 AEC가 실제로 처리 중이면(스피커 캡처가 켜져 있고 출력이 귀 착용형이 아닐 때, `aecActive`가 `true`) release 뒤 AEC 출력 앞 25 ms가 무음이 되고 그 뒤 hold 중 소리의 잔향이 1e-3 peak(약 −60 dBFS) 아래로 감쇠하며 남을 수 있습니다(250 ms 안에 정확히 0). AEC가 처리 중이 아니면 경계는 정확히 0입니다.
- 실시간 전달은 믹서 청크 단위로 멈춥니다. release 뒤 첫 청크에는 release 직전의 시스템 오디오가 들어 있을 수 있습니다.
- hold 중 마이크는 녹음 경로에서도 무음이며, `enableRawAudio`의 `rawAudio.mic`도 음소거(`setMicMuted()`)와 같게 무음입니다(처리된 마이크와 같은 장치 청크 경계). 녹음 경로(화면 녹화 믹스 오디오·녹음 버퍼)는 청크 간격과 시스템 오디오(스피커 소리)를 그대로 유지합니다.
- hold 중에는 VAD가 돌지 않으므로 `vadGateState`·`vadIsSpeech`는 hold 직전 값을 유지합니다. hold 시점에 버려진 청크는 `deliveryDroppedChunks`·`deliveryDroppedSamples`에 집계됩니다.
- 녹음 버퍼를 붙여 둔 경우 release 뒤 첫 실시간 패킷에 작은 잔여(최대 약 −43 dBFS)가 실릴 수 있고, 믹서 청크 약 2개보다 짧은 hold는 녹음용 인코더를 다시 만들어 녹음 인코더가 재시작됩니다(엔진 `docs/desktop-api.md` 참고).
- 이 API는 엔진 v0.4.6 이상이 필요하며, 구형 kit에서는 `input_hold_unsupported: install a native engine with input hold support` 오류를 던집니다.

## 마이크·스피커 따로 음소거

`pause()`는 마이크와 스피커를 모두 멈춥니다. 한쪽만 녹음에서 빼려면 해당 소스를 음소거합니다.

```ts
capture.setMicMuted(true);      // 다음 청크부터 스피커 소리만 전달
capture.setMicMuted(false);     // 마이크 소리를 다시 섞음
capture.setSpeakerMuted(true);  // 다음 청크부터 마이크 소리만 전달
```

- 장치와 시스템 오디오 캡처는 열린 채로 둡니다. 그래서 음소거 중에도 OS의 마이크 사용 표시는 켜져 있습니다.
- 음소거 중 들어온 소리는 버립니다. 해제해도 그 소리가 뒤늦게 나가지 않습니다.
- 청크는 같은 간격으로 계속 나옵니다. 음소거한 소스는 `data.mixed`, 소스별 payload, `rawAudio` 프레임에서 무음이 되며, 원본 프레임은 길이와 `sample` 위치를 유지합니다.
- AEC는 믹서보다 앞단에서 처리되므로, 스피커를 음소거해도 마이크의 에코 제거는 계속 동작합니다.
- 시작 전에 호출해도 되고, 같은 캡처 인스턴스의 `pause()`/`resume()`, `stop()`/`start()` 뒤에도 유지됩니다. 새 캡처 인스턴스는 음소거가 풀린 상태로 시작합니다.
- 엔진 `0.3.6`부터 지원합니다. 그보다 오래된 엔진에서는 `source_mute_unsupported` 오류를 던집니다.

## 회의 앱 음소거 따라가기

`setMeetingSync()`를 켜면 엔진이 회의 앱의 음소거 상태를 읽어 마이크에 적용합니다. 회의 앱이 마이크를 정하는 동안 `setMicMuted()`는 `mic_sync_active`로 거부됩니다.

```ts
capture.onMeetingSync((error, event) => {
  if (error) return;
  // event.state: 'off' | 'idle' | 'needs_link' | 'synced' | 'lost'
  showMicSyncBadge(event.state, event.reason, event.micMuted);
});
capture.setMeetingSync({ mode: 'auto' });
// capture.setMeetingSync({ mode: 'manual', targetAppId: 'discord' });
// capture.setMeetingSync({ mode: 'off' });
capture.start(onChunk);

const candidates = await getMeetingCandidates(); // 동기화할 수 있는 앱에는 appId가 들어갑니다.
```

macOS와 Windows의 `manual` 모드에서는 아래 앱을 `targetAppId`에 지정할 수 있습니다. `auto` 모드에서는 엔진이 활성 회의를 찾습니다.

| 앱 | 앱 ID | 최소 엔진 버전 |
| --- | --- | --- |
| Zoom | `zoom` | 0.4.0 |
| Google Meet | `google_meet` | 0.4.0 |
| Discord | `discord` | 0.5.0 |
| Webex | `webex` | 0.5.0 |
| Slack 허들 | `slack` | 0.5.0 |

| 상태 | 뜻 | 마이크 |
| --- | --- | --- |
| `off` | 동기화를 끔 | 수동 |
| `idle` | 회의 중인 회의 앱이 없음 | 수동 |
| `needs_link` | 회의 중으로 보이지만 상태를 못 읽음. `reason`: `accessibility_permission`, `control_not_found`, `unknown_label`, `app_not_running`, `read_failed`, `meeting_hidden`(Meet 통화 화면이 보이지 않음: 뒤쪽 탭, 최소화된 창 등) | 수동 |
| `synced` | 회의 앱 상태를 따르는 중 | 회의 앱이 정함 |
| `lost` | 동기화 중 상태를 놓침. `unknownGraceMs`(기본 5000) 동안 마지막 값 유지. `reason`은 `needs_link`와 같은 값 | 회의 앱이 정함 |

- Google Meet은 macOS의 Chrome·Arc·Dia·Edge·Whale·Brave·Safari와 Windows의 Chrome·Edge·Whale·Brave에서 읽습니다.
- Discord·Webex·Slack 허들은 `lost` 상태의 유예 시간 동안 새 상태를 읽을 때까지 마이크를 음소거합니다. Webex가 컴퓨터 오디오에 연결되지 않은 상태도 `not_joined`로 표시하고 마이크를 음소거합니다.
- macOS는 앱에 손쉬운 사용 권한이 필요합니다(회의 앱이 아니라 엔진을 실행하는 앱의 권한). Windows는 권한이 필요 없습니다. 그 밖의 플랫폼은 `mode: 'off'`만 받고, 다른 모드는 `meeting_sync_unsupported_platform`으로 거부합니다.
- 손쉬운 사용 권한은 아래 API로 확인하고 요청합니다. 요청은 사용자 동작에서만 부르고, 결과와 상관없이 확인 API로 다시 확인합니다.

```ts
const accessibility = checkAccessibilityPermissionInfo(); // { granted, required, status, message }
if (accessibility.required && !accessibility.granted) {
  requestAccessibilityPermission(); // 권한 창(앱을 목록에 올림)과 손쉬운 사용 설정창을 엶
}
```

  `status`는 `granted`·`denied`·`not-required`입니다. macOS는 허용 전과 거부를 구분할 수 없어 둘 다 `denied`입니다. Windows·Linux는 이 권한이 없어 `required: false`, `status: 'not-required'`입니다. 이미 허용돼 있으면 요청은 아무것도 열지 않고 `{ opened: false }`를 돌려줍니다.
- 녹음 중에만 판단합니다(일시정지 포함). 마이크를 열기 전에 첫 판단을 마치므로, 회의 앱이 음소거면 첫 청크부터 마이크가 빠집니다.
- 음소거 항목 문구는 회의 앱 UI 언어를 따릅니다(Zoom 메뉴·툴바 항목, Meet 마이크 버튼 설명). 엔진에는 영어·한국어 문구가 들어 있고, 다른 언어는 `labels`로 더합니다. 더한 문구는 모든 회의 앱에 적용됩니다. 읽은 문구는 `event.controlTitle`로 확인합니다.
- `onMeetingSync()`는 한 번 등록하면 같은 캡처 인스턴스의 `stop()`/`start()` 뒤에도 유지됩니다. 설정(`setMeetingSync`)도 같은 인스턴스 안에서 유지되지만, 새 캡처 인스턴스에는 다시 적용해야 합니다.
- 엔진 `0.4.0` 이전 버전에서 회의 앱 연동을 요청하면 `meeting_sync_unsupported` 오류가 발생합니다. 손쉬운 사용 확인은 `accessibility_permission_unsupported` 오류를 던지고, 요청은 `{ opened: false, error }`를 돌려줍니다.
