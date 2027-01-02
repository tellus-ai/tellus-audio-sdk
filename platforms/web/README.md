# Tellus Audio SDK — Web

브라우저 설치 패키지입니다. 구현 원본은 이 SDK 저장소의 `src/platforms/web`에 있으며 ORT Web 의존성은 이 패키지만 설치합니다.

```sh
npm install @tellus-ai/audio-sdk-web
```

설치 토큰 `TELLUS_AUDIO_ENGINE_TOKEN`과 HTTPS 다운로드 서비스 `TELLUS_AUDIO_DOWNLOAD_BASE_URL`을 설정하면 postinstall이 호스트 OS와 관계없이 웹 엔진을 설치합니다.

```ts
import { AudioEngine } from '@tellus-ai/audio-sdk-web';
import { attachEngineAuthorization } from '@tellus-ai/audio-sdk-web/authorization';
```

앱 빌드의 Node 스크립트에서 정적 자산을 복사합니다.

```js
const { copyWebAssets } = require('@tellus-ai/audio-sdk-web/installer');
copyWebAssets('./public/tellus-audio');
```

WASM·캡처용 암호화 모델·감지용 평문 모델·Worker·Worklet·ORT·라이선스를 함께 복사합니다. 암호화 모델은 `models/denoise.temc`, `models/vad.temc`이며 `BrowserEngineAssets.encryptedModels`에 이 경로를 넘깁니다. Worker 진입점은 `tellus-audio/platforms/web/worker.js`, Worklet은 `tellus-audio/platforms/web/worklet.js`입니다. SDK 기본 옵션의 자산 경로와 맞춰 제공해야 합니다. HTTPS 또는 localhost에서 마이크 권한을 허용하고 서버의 실행 승인·모델 키를 적용합니다. 기존 Promise 기반 캡처·승인·TTS API를 유지합니다.

## 연결할 때 앱 알리기

`identifyClient`는 어떤 앱과 기기, 사용자가 연결했는지 서버에 알립니다. `/v1/audio` 소켓이 열리면 한 번 보내고, 이미 열려 있으면 바로 보냅니다. 실행 승인이 필요 없고 `attachEngineAuthorization`을 쓰지 않아도 됩니다. 연결할 때마다 한 번 호출하세요.

```ts
import { identifyClient } from '@tellus-ai/audio-sdk-web';

identifyClient(socket, {
  appName: 'My App',
  appVersion: '1.0.0',
  deviceId,                                             // 앱이 만들어 둔 기기 ID
  endUser: { subject: userId, displayName: userName },
  capture,                                              // 이 연결로 소리를 보내는 캡처
});
```

- 모든 값은 생략할 수 있습니다. 서버는 답하지 않습니다.
- `deviceId`는 앱이 넘길 때만 보냅니다. SDK는 기기 ID를 만들거나 저장하지 않습니다. 일련번호 같은 하드웨어 정보는 읽거나 보내지 않으므로, 기기를 구분하는 값은 `deviceId`뿐입니다.
- OS는 SDK가 브라우저에서 읽어 채웁니다. 알 수 없으면 생략합니다. 브라우저는 CPU 종류를 알려 주지 않으므로 `arch`는 보내지 않습니다.
- `capture`를 넘기면 엔진 버전과 그때 켜져 있는 기능(`capture.getEngineFeatures()`: `denoise`, `vad`, `aec`)을 보냅니다. 엔진을 쓰지 않는 앱은 생략하세요.

## 발화 감지

엔진 v0.4.10을 설치한 뒤 위의 `copyWebAssets('./public/tellus-audio')`를 실행합니다. 헬퍼는 엔진 JS·WASM, 평문 Silero 모델과 고지, ORT와 고지, SDK Worker·Worklet 및 상대 경로 import를 복사합니다. 예시는 `public`을 사이트 루트에서 제공하는 앱의 경로입니다. `platforms/web/speech-detection-worker.js`와 그 상대 경로 import, `platforms/web/worklet.js`를 원래 구조대로 제공하세요. 번들러로 SDK를 가져올 때는 Worker·Worklet URL과 관련 모듈이 함께 배포되도록 설정하세요.

감지만 사용할 때는 서버 캡처 permit·모델 키·암호화 모델 경로·`AudioEngine.init()`이 필요 없습니다. HTTPS 또는 localhost에서 마이크 권한을 허용하세요. `init`은 자산을 준비하고 마이크는 `start`에서 엽니다.

```ts
import { SpeechDetector } from '@tellus-ai/audio-sdk-web';
import type { BrowserSpeechDetectorAssets, SpeechDetectionCallback } from '@tellus-ai/audio-sdk-web';

const assets: BrowserSpeechDetectorAssets = {
  engineModuleUrl: '/tellus-audio/tellus-audio-engine.mjs',
  wasmUrl: '/tellus-audio/tellus-audio-engine.wasm',
  ortWasmBaseUrl: '/tellus-audio/ort/',
  ortModuleUrl: '/tellus-audio/ort/ort.wasm.bundle.min.mjs', // 생략 가능
  speechDetectionModelUrl: '/tellus-audio/speech-detection/silero_vad_v6.2.onnx',
};
const detector = await SpeechDetector.init(assets);
const onSpeech: SpeechDetectionCallback = (error, event) => {
  if (error) {
    console.error('감지 종료', error.message);
    return;
  }
  if (event) console.log(event.speaking, event.timestampMs);
};

// 클릭 등 사용자 제스처에서 호출합니다.
async function startDetection(deviceId?: string) {
  try {
    await detector.start(onSpeech, deviceId); // 생략하면 기본 마이크
  } catch (error) {
    console.error('감지 시작 실패', error);
  }
}

// 감지만 멈출 때 await detector.stop(), 객체를 닫을 때 await detector.dispose()
```

`ortModuleUrl`을 생략하면 `ortWasmBaseUrl` 아래의 `ort.wasm.bundle.min.mjs`를 불러옵니다. `ortWasmBaseUrl`은 끝에 `/`가 있는 디렉터리 URL입니다. 자산을 불러오지 못하면 `init`이 거부될 수 있습니다.

`speaking`과 `timestampMs`만 전달합니다. `timestampMs`는 이번 시작 이후 처리된 마이크 오디오 길이(ms)입니다. 첫 완전한 1.024초 창이 끝날 때, 이후에는 발화 상태가 바뀔 때 이벤트를 받습니다.

승인·설정이 유효한 캡처는 감지를 종료하고 마이크를 넘겨받습니다. 승인이나 설정 검증에 실패하면 감지를 계속합니다. 실행 중 선점은 이벤트 없이 callback에 `speech_detection_preempted_by_capture`를 한 번 전달합니다. 시작 대기 중 선점되거나 캡처가 이미 우선권을 가진 경우 callback 호출 없이 같은 오류로 `start()` Promise가 거부됩니다.

캡처가 일시정지되어도 우선권을 유지합니다. 캡처 종료 후 사용자 제스처에서 `startDetection()`을 다시 호출하세요. `stop()`·`dispose()` 이후 도착한 이벤트는 버립니다.

## 장치 선택

```ts
import { AudioEngine, listAudioDevices } from '@tellus-ai/audio-sdk-web';
import type { BrowserEngineAssets } from '@tellus-ai/audio-sdk-web';

const microphones = await listAudioDevices('microphone');
const outputs = await listAudioDevices('playback');
// 앱 선택 UI가 목록의 ID를 넘긴다. 출력 권한은 사용자 클릭 경계에서 앱이 얻는다.
async function createEngine(micDeviceId: string, playbackDeviceId: string, assets: BrowserEngineAssets) {
  return AudioEngine.init({ micDeviceId, playbackDeviceId }, assets);
}
```

마이크는 `getUserMedia`의 exact `deviceId`로 선택합니다. 재생 출력은 엔진이 공유하는 `AudioContext`에 적용되며 그 엔진의 PCM·encoded 재생 모두에 적용됩니다. 브라우저의 `setSinkId` 지원과 출력 권한이 필요합니다. 앱은 지원되는 경우 사용자 클릭에서 `selectAudioOutput()`으로 출력 권한을 얻고 반환된 ID를 전달할 수 있습니다. 다른 앱의 출력이나 OS 기본 장치는 변경하지 않습니다.

조회는 브라우저가 공개한 ID와 label을 그대로 반환하며 권한 전에는 label이 비어 있을 수 있습니다. 시스템 오디오 캡처 선택은 `unsupported`입니다. 출력 선택 실패 시 init 오류에 `deviceStatus`가 포함되며 AudioContext와 Worker를 정리합니다. 기존 capture의 stop/start는 같은 설정을 다시 사용하므로 장치를 바꾸려면 새 엔진을 생성합니다.

## 마이크 게인

```ts
const engine = await AudioEngine.init({
  micGainDb: -3,
  autoGainControl: { enabled: true, maxGainDb: 8 },
}, assets);
const capture = engine.createCapture();
await capture.setMicGainDb(0);
```

브라우저 AGC는 `getUserMedia`에서 꺼 두며 OS 입력 볼륨은 조절하지 않습니다. 위 자동 보정은 Worker의 denoise 이후 마이크 처리에만 적용됩니다. `micGainDb` 기본값은 0 dB, 범위는 -60..+12 dB입니다. 자동 보정은 기본 꺼짐이며 `autoGainControl`은 deprecated `micAgc2Enabled`보다 우선합니다. 시스템 오디오 캡처는 지원하지 않으므로 0이 아닌 `speakerGainDb`와 모든 `setSpeakerGainDb()` 호출은 `tellus_speaker_gain_unsupported`로 실패합니다. `playback()` 출력 볼륨은 영향을 받지 않습니다. [공통 한계값과 검증 안내](../../README.md#디지털-게인과-자동-보정)를 확인하고 대응하는 엔진 WASM과 정적 자산을 함께 배포하세요.

## close_talk 임계값과 소음 저감 상한

```ts
const engine = await AudioEngine.init({
  denoiseMode: 'close_talk',
  closeTalkThresholdDb: 30,        // 게이트 열림 임계값, 기본 30
  denoiseAttenuationLimitDb: 12,   // 소음 저감 상한, 기본 12
}, assets);
const capture = engine.createCapture();
await capture.setCloseTalkThresholdDb(24);
await capture.setDenoiseAttenuationLimitDb(9);
```

`closeTalkThresholdDb`는 close_talk 게이트가 열리는 임계값(유한한 0..60 dB, 엔진 기본 30)입니다. 낮추면 작은 소리도 통과해 멀리 있는 말소리가 더 들어오고, 높이면 입에 가까운 큰 소리만 통과해 먼 소리와 소음은 줄지만 작은 목소리가 잘릴 수 있습니다. `denoiseAttenuationLimitDb`는 close_talk의 소음 저감 상한을 양수 dB 크기로 지정합니다(유한한 0..60 dB, 엔진 기본 12). 엔진이 입력을 10^(-dB/20)만큼 되섞어 저감폭을 제한합니다. 상한을 키우면 소음은 더 줄지만 작은 목소리도 함께 지워질 수 있다. 일반(general) 모드는 상한이 없습니다. 두 setter는 다음 10 ms hop부터 적용되며 보관 중인 오디오와 학습된 레벨은 유지합니다. 엔진 기본값을 SDK가 주입하지 않으며, 모바일·웹은 configure 뒤에 설정값을 setter로 적용합니다.

`getStatus()`의 `closeTalkThresholdDb`·`denoiseAttenuationLimitDb`는 선택 필드이며, 지원하지 않는 엔진에서는 없습니다(`undefined`). 범위를 벗어나거나 유한하지 않은 값은 `tellus_close_talk_threshold_db_invalid`·`tellus_denoise_attenuation_limit_db_invalid`. 이 API는 엔진 v0.4.5 이상이 필요하며, 구형 kit에서는 `tellus_close_talk_threshold_unsupported`·`tellus_denoise_attenuation_limit_unsupported`로 거부합니다. WASM export가 없으면 호출 전에 확인합니다.

general 모드는 `generalDenoiseAttenuationLimitDb`를 지정하지 않으면 소음 저감 상한이 없는 무제한입니다. 유한한 0..60 dB를 주면 general 모드에서 입력을 10^(-db/20) 비율로 되섞어 저감을 제한하고(close_talk에는 영향 없음), `await capture.setGeneralDenoiseAttenuationLimitDb(9)`로 런타임에 바꾸며 `null`은 무제한으로 되돌립니다. `getStatus().generalDenoiseAttenuationLimitDb`는 선택 필드입니다. 범위를 벗어난 값은 `invalid_general_denoise_attenuation_limit_db`, 구버전 엔진은 `tellus_general_denoise_attenuation_limit_unsupported`입니다. 엔진 v0.4.8 이상이 필요합니다.

## close_talk 튜닝 (유지 시간·유지 간격·레벨 마진·학습 레벨)

```ts
const engine = await AudioEngine.init({
  closeTalkHoldMs: 250,             // 열린 게이트 유지 시간, 기본 250 (0..=2000 ms)
  closeTalkKeepGapDb: 4,            // 열린 뒤 유지 문턱 간격, 기본 4 (0..=20 dB)
  closeTalkLevelMarginDb: 2,        // 학습 레벨 마진, 기본 2 (0..=20 dB)
  closeTalkLevelMinDbfs: -20,       // 학습 레벨이 이 값 이상일 때만 크기 보조 사용, 기본 -20 (-100..=0 dBFS)
  closeTalkLearnedLevelDbfs: null,  // 학습 레벨 주입, 기본 null (-100..=0 dBFS)
}, assets);
const capture = engine.createCapture();
await capture.setCloseTalkHoldMs(300);
await capture.setCloseTalkKeepGapDb(6);
await capture.setCloseTalkLevelMarginDb(3);
await capture.setCloseTalkLevelMinDbfs(-32);
await capture.setCloseTalkLearnedLevelDbfs(-40);   // 값을 주입
await capture.setCloseTalkLearnedLevelDbfs(null);  // 학습을 지움
```

setter는 `setCloseTalkThresholdDb`와 같이 다음 10 ms hop부터 적용되고 보관 중인 오디오와 학습값을 버리지 않습니다. 시작 전에 정한 값은 첫 `start()`에서 한 번 적용되며 더 새로운 런타임 값을 덮어쓰지 않습니다. 범위를 벗어난 값은 `invalid_close_talk_hold_ms: expected a finite value within 0..=2000`(`..._keep_gap_db`·`..._level_margin_db`는 0..=20, `invalid_close_talk_learned_level_dbfs`는 `-100..=0 or null`)로 거부합니다. 이 API가 없는 구형 kit에서는 `tellus_close_talk_hold_unsupported`·`tellus_close_talk_keep_gap_unsupported`·`tellus_close_talk_level_margin_unsupported`·`tellus_close_talk_learned_level_unsupported`로 거부합니다. 이 API는 엔진 v0.4.8 이상이 필요합니다.

학습 레벨은 denoise 토글, stop/start, pause/resume, reset을 지나 capture 객체 수명 동안 남습니다. 지우는 것은 `setCloseTalkLearnedLevelDbfs(null)`과 새 capture 객체뿐이므로 **입력 장치를 바꾸는 앱은 null로 호출해야 합니다.** 새 capture로 이어 가려면 앞 객체의 `getStatus().closeTalkLearnedLevelDbfs`를 새 `closeTalkLearnedLevelDbfs`로 넘기십시오(기록은 넘어가지 않고 주입값으로 시작합니다).

`setCloseTalkLevelMinDbfs(dbfs)`는 Promise를 반환하며, 구형 엔진에서는 `tellus_close_talk_level_min_unsupported`로 거부됩니다. `closeTalkLevelMinDbfs`(유한한 -100..0 dBFS, 기본 -20)는 크기 보조(학습 레벨 - 여유 이상이면 열림)를 쓰는 하한으로, 학습한 레벨이 이 값 이상일 때만 크기 보조가 동작합니다. 15-30 cm에서 쓰면 학습 레벨이 -20보다 낮아 크기 보조가 꺼지므로 -32처럼 낮추면 더 작은 학습 음성에서도 동작합니다. 대신 멀거나 작은 목소리, 12 dB 감쇠 한도를 통과한 큰 소음이 게이트를 열 수 있습니다. 엔진 v0.4.9+가 필요하며 구형 엔진에서는 기본값(-20)이 아닌 값을 설정하면 unsupported 오류가 납니다.

`getStatus()`는 `closeTalkHoldMs`·`closeTalkKeepGapDb`·`closeTalkLevelMarginDb`·`closeTalkLevelMinDbfs`·`closeTalkLearnedLevelDbfs`(`number | null`)·`closeTalkLevelLearned`(자체 학습 완료 여부)를 보고하며, 지원하지 않는 엔진에서는 없습니다. 청크의 `closeTalkGate`는 게이트가 처리한 청크에서 `{ open, openRatio, lsnrDb, levelDbfs, learnedLevelDbfs }`, 아니면 `null`입니다.

## 입력 hold

앱의 업링크를 끄는 동안(예: TTS 재생) 입력을 보류합니다. 업링크를 끌 때 `holdInput()`, 다시 켤 때 `releaseInput()`을 호출하며, 지금까지 이 시점에 호출하던 `reset()`을 대체합니다.

```ts
await capture.holdInput();     // 업링크 끔
await capture.releaseInput();  // 업링크 켬
```

두 메서드는 `Promise<void>`를 반환합니다.

- 멱등입니다. 이미 hold 중인 `holdInput()`과 hold 중이 아닌 `releaseInput()`은 아무것도 하지 않고 성공합니다.
- 시작 전에 호출해도 되고, 상태는 `pause()`/`resume()`, `stop()`/`start()` 뒤에도 유지됩니다.
- hold 동안 엔진은 소음 추정치, close_talk 학습 레벨, AGC 같은 적응 상태를 얼려 두고 출력 청크를 내지 않으며 VAD도 돌지 않습니다. 그래서 TTS 소리가 학습에 섞이지 않습니다.
- `releaseInput()`은 엔진 안에 보류된 오디오(denoise 모델이 가진 오디오 이력 포함)를 버리고 VAD 게이트를 이벤트 없이 닫힌 상태로 되돌립니다. `speech_gate_opened`는 release 뒤 다음 발화에서 나옵니다. 실제로 hold가 있었던 뒤라면 다음 청크의 `discontinuity`가 reason `input_held`입니다(hold 중이 아닐 때의 release는 아무것도 하지 않습니다).
- release는 적응 상태(DFN3 소음 추정치·close_talk 학습값·AGC)를 hold 직전 값 그대로 이어 갑니다. `reset()`은 처리 이력을 모두 지우고 AEC 필터까지 초기화하므로 같은 효과가 아닙니다.
- `getStatus().inputHeld`는 선택 필드이며, 입력 hold를 지원하지 않는 엔진에서는 없습니다(`undefined`).
- `releaseInput()`은 엔진 재생을 멈추지 않고, 앞서 `await` 없이 부른 설정 setter(`setMicGainDb()` 등)와 진행 중인 `start`·`pause`·`stop`·재생도 거부하지 않습니다.
- release 뒤에는 hold 이전·도중의 소리가 출력되지 않습니다. 단 release 때 AEC가 실제로 처리 중이면(엔진 재생(`playback()`·`playbackEncoded()`)이 진행 중이라 render reference가 들어오고 있을 때) release 뒤 AEC 출력 앞 25 ms가 무음이 되고 그 뒤 hold 중 소리의 잔향이 1e-3 peak(약 −60 dBFS) 아래로 감쇠하며 남을 수 있습니다(250 ms 안에 정확히 0). AEC가 처리 중이 아니면 경계는 정확히 0입니다. 엔진 재생이 끝나면 엔진이 AEC를 새로 만들므로, 보통 흐름(TTS를 엔진 재생으로 틀고 재생이 끝난 뒤 release)에서는 이 구간이 없습니다. 앱이 TTS를 자체 플레이어로 틀면 모바일·웹 AEC는 켜지지 않습니다.
- hold·release는 호출한 순서대로 적용되며, 이후의 reset/pause/stop으로 취소되지 않습니다. `setDenoiseEnabled()`는 SDK 0.3.12(엔진 v0.4.12)부터 epoch를 끊지 않고 호출 순서대로 적용되므로, 진행 중인 캡처와 hold 중 캡처를 버리지 않습니다.
- hold 중에도 `reset()`과 `setDenoiseEnabled()`는 기존 동작 그대로이며 hold를 풀지 않습니다. hold를 푸는 것은 `releaseInput()`뿐입니다.
- 이 API는 엔진 v0.4.6 이상이 필요하며, 구형 kit에서는 `tellus_input_hold_unsupported`로 거부합니다. WASM export가 없으면 호출 전에 확인합니다.

## 장치 입력 결함과 실패 원인

엔진은 장치 입력 결함으로 캡처를 멈추지 않습니다. [-1, 1] 밖 유한값은 ±1로 자르고 NaN·±inf는 0으로 바꾸며 샘플 수·샘플 시계는 그대로입니다. 같은 스트림에서 직전보다 이른 timestamp도 받으며 청크 `timestamp`는 뒤로 가지 않습니다. 지원하지 않는 장치 레이트는 계속 실패하며 `invalid_argument`입니다.

정규화 수는 `getStatus()`의 누적 `inputClippedSamples`·`inputNonFiniteSamples`·`inputTimestampRegressions`(reset·pause/resume·stop/start·hold로 지우지 않음)와 같은 이름의 청크 필드(앞 청크 뒤 이 청크까지의 수, 없으면 0)로 봅니다. 엔진 실패 오류의 `message`는 기존 오류 코드로 시작하고 엔진 설명을 `코드: 설명`으로 붙입니다(예: `invalid_argument: native sample rate 44101 Hz is unsupported: ...`). 코드를 비교할 때는 `startsWith`를 씁니다. `getStatus().lastErrorMessage`는 마지막으로 실패한 엔진 호출의 설명이고 없으면 `null`입니다. 이 동작은 엔진 v0.4.9 이상이 필요하고, 그 전 엔진에서는 오류가 코드만이고 `lastErrorMessage`는 `null`, 누적 수 필드는 없습니다.
