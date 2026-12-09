// 화면 캡처 제어 프로토콜의 값. 엔진(screen-core·screen-host)의 JSON 모양과 같다.

export type CaptureErrorCode =
  | 'permission_denied'
  /** 웹 선택 창이나 iOS 허용 창에서 사용자가 거부했다. */
  | 'consent_denied'
  | 'source_not_found'
  | 'source_ended'
  /** 사용자가 브라우저의 공유 중지로 끝냈다. */
  | 'stopped_by_user'
  /** OS가 캡처를 끝냈다(iOS). */
  | 'stopped_by_system'
  | 'capture_unavailable'
  | 'encoder_unavailable'
  | 'encoder_failed'
  | 'output_failed'
  | 'session_active'
  | 'invalid_state'
  | 'invalid_request'
  /** 클라이언트 전용: 대기 요청 64개를 넘었다. 이 요청은 보내지 않았으며 다른 요청이 끝난 뒤 다시 보낼 수 있다. */
  | 'request_queue_full'
  /** 클라이언트 전용: 엔진(실행 파일·Worker·네이티브 모듈)을 시작하지 못했거나 연결이 끊겼거나 응답이 늦었다. 다시 연결해야 한다. */
  | 'process_unavailable';

/** code로 분기하고 detail은 로그에만 쓴다. 사용자 문구는 앱이 code로 만든다. */
export interface CaptureError {
  code: CaptureErrorCode;
  detail: string;
  /** 실패 전 기록한 partial의 경로. 마지막 조각은 불완전할 수 있다. */
  recoveryFile?: string;
}

export type CaptureResult<T> = { ok: true; value: T } | { ok: false; error: CaptureError };

/** display: 디스플레이(데스크톱)·선택한 화면(웹)·기기 전체 화면(모바일), application: 앱 자신의 화면(모바일), window·tab: 웹에서 고른 창·탭. */
export type SourceKind = 'display' | 'application' | 'window' | 'tab' | 'camera';

export interface CaptureCapabilities {
  platform: 'windows' | 'macos' | 'ios' | 'android' | 'web';
  /** programmatic: 앱이 소스를 정한다. system_picker: 사용자가 브라우저 선택 창에서 고른다. */
  selection: 'programmatic' | 'system_picker';
  /** per_session: 세션마다 선택 창(웹)이나 허용 창(iOS, Android 기기 전체 화면)이 뜬다. 소스에 따라 다르면 가장 강한 방식이다. */
  consent: 'not_required' | 'system_permission' | 'per_session';
  sourceKinds: SourceKind[];
}

export interface EncoderSupport {
  kind: 'hardware' | 'software' | 'unavailable';
  qualityMode: boolean;
}

export interface PixelSize {
  width: number;
  height: number;
}

/**
 * display_at: 그 지점의 디스플레이(데스크톱). Windows는 물리 픽셀(`screen.dipToScreenPoint` 결과), macOS는 좌상단 원점의 전역 point다.
 * current_application: 앱 자신의 화면(모바일). system_picker: start 전에 사용자가 선택 창에서 고른 소스(웹).
 * device_screen: 기기 화면 전체(모바일). 다른 앱과 홈 화면도 찍히며 start에서 시스템 허용 창이 뜬다.
 * camera: macOS 또는 Windows 카메라. deviceId가 없으면 시스템 기본 카메라를 쓴다.
 */
export type SourceRequest =
  | { type: 'display_at'; point: { x: number; y: number } }
  | { type: 'current_application' }
  | { type: 'system_picker' }
  | { type: 'device_screen' }
  | { type: 'camera'; deviceId?: string };

/** file: 녹화 루트 아래 파일(데스크톱·모바일). label은 영문 소문자·숫자·`-` 1~32자. fragments: fMP4 조각을 차례로 받는다(웹). */
export type OutputTarget = { type: 'file'; label: string } | { type: 'fragments' };

export interface SessionConfig {
  /** 상담 conversation ID 같은 호출자 상관관계 ID(1~200자). 같은 ID로 다시 start하면 진행 중인 세션을 돌려준다. */
  captureId: string;
  source: SourceRequest;
  output: OutputTarget;
  captureCursor: boolean;
  /** 기본 false. desktop file 녹화에서 처리된 microphone/system mix를 AAC로 보관한다. */
  includeAudio?: boolean;
  /** 내부 native endpoint. 고수준 API에서는 audioCapture를 전달한다. */
  audioInput?: RecordingAudioInput;
  /**
   * keepalive 녹화 오디오 링크가 녹화 중에 끊겼을 때의 처리. 기본 `'end'`(그때까지를 interruption으로 게시).
   * `'continue'`는 녹화를 이어 가며 끊긴 동안을 무음으로 채우고 `attachAudio`로 새 링크를 붙일 수 있다.
   * `recordingAudioAttachSupported`(hello `audioRecordingAttach`)인 엔진에만 보낸다. 이전 엔진은 모르는 필드로 start를 거절한다.
   */
  audioLinkLoss?: 'end' | 'continue';
}

/** 녹화 오디오 링크의 native endpoint. */
export interface RecordingAudioInput {
  port: number;
  token: string;
}

export type RateControl =
  /** Windows 녹화용 고정 QP(0~51). 비트레이트 상한 없음. */
  | { mode: 'constant_qp'; qp: number }
  /** 녹화용 품질 목표. 비트레이트 상한 없음. */
  | { mode: 'constant_quality'; quality: number }
  | { mode: 'quality'; quality: number; maxBitrateBps: number }
  | { mode: 'average_vbr'; bitrateBps: number };

export interface EncodingProfile {
  codec: 'h264';
  size: PixelSize;
  frameRate: number;
  rateControl: RateControl;
  keyframeIntervalMs: number;
}

export interface ResolvedSource {
  kind: SourceKind;
  nativeSize: PixelSize;
  scaleFactor: number;
  rotation: 'deg0' | 'deg90' | 'deg180' | 'deg270';
}

export interface CaptureStats {
  captured: number;
  /** 새 화면 부재·짧은 처리 지연을 마지막 인코딩 화면으로 채운 프레임 수. */
  repeated: number;
  /** 버린 프레임·슬롯의 합. 아래 원인별 수를 모두 더한 값이다. */
  dropped: number;
  encoded: number;
  bytesWritten: number;
  /** 이하 `dropped`의 원인별 내역. 이전 엔진은 보내지 않는다. 인코더가 받을 수 없어 버린 슬롯. */
  droppedBusy?: number;
  /** 늦게 깨어나거나 인코더 역압 뒤 따라잡으며 건너뛴 슬롯. */
  droppedSkipped?: number;
  /** 인코더·플랫폼이 넘겨받은 프레임을 버린 수. */
  droppedEncoder?: number;
  /** 파일의 첫 키프레임 전에 와서 버린 프레임. */
  droppedBeforeKeyframe?: number;
  /** 게이트가 닫힌 시각이거나 표시 순서가 어긋나 버린 프레임. */
  droppedOutsideGate?: number;
}

/** 단조 시각은 ns 10진수 문자열이다. JavaScript 숫자는 2^53 ns를 넘으면 정밀도를 잃는다. */
export interface ClockAnchor {
  monotonic: string;
  unixMs: number;
}

export interface GateInterval {
  closedAt: string;
  openedAt: string;
}

export interface RecordingAudioMetadata {
  codec: 'aac_lc';
  sampleRate: 48000;
  channels: 1;
  samples: number;
  /** 무음으로 채운 샘플 수(48 kHz). gap 횟수가 아니다. 오디오 cutoff 뒤 영상 길이까지 붙인 무음은 `paddingSamples`이며 여기에 포함되지 않는다. 마이크 재연결 동안과 스피커 유휴 구간에 덮은 무음도 PCM으로 들어가 포함되지 않는다. */
  gaps: number;
  paddingSamples: number;
  queueHighWaterSamples: number;
  /** 오디오가 영상보다 1.5초 넘게 늦어 시간 기준 무음으로 채운 자리에 뒤늦게 도착해 버린 PCM 샘플 수(48 kHz). 그 무음은 `gaps`에 들어 있다. 이전 엔진은 보내지 않는다. */
  lateSamples?: number;
  /** 녹화 오디오 생산자가 시각 이상(격자 오류)이나 연결 대기열 초과로 구간을 다시 시작한 수(keepalive 연결만). 이전 엔진은 보내지 않는다. */
  restarts?: number;
  /** keepalive 링크가 녹화 중에 끊긴 횟수. 이전 엔진은 보내지 않는다. */
  linkLosses?: number;
  /** 링크가 끊긴 동안 엔진이 채운 무음 샘플 수(48 kHz, `gaps`에도 들어 있다). 이전 엔진은 보내지 않는다. */
  detachedSamples?: number;
  /** keepalive 링크에서 엔진이 영상을 기다리며 쓰지 못해 예산(10초)을 넘긴 가장 오래된 PCM을 버린 샘플 수. 버린 자리는 gap이다. 이전 엔진은 보내지 않는다. */
  overflowSamples?: number;
}

export interface RecordingOutput {
  /**
   * 네이티브 녹화의 절대 경로. 기록한 프레임이 없으면 null이다. 웹 조각 출력은 항상 null이다.
   * 긴 Windows 경로는 Chromium file:// 재생에 실패할 수 있다. 앱에서 파일 스트림으로 제공해야 한다.
   * 후처리로 새 파일을 만들면 원본의 비공개 ACL이 복제되지 않는다. 쓰기 전에 비공개 출력을 준비한다.
   */
  file: string | null;
  mediaDurationUs: number;
  firstFrame: ClockAnchor | null;
  pauses: GateInterval[];
  stats: CaptureStats;
  /** 소스 소멸·공유 중지처럼 더 이어갈 수 없는 사건으로 끝났으면 그 원인이다. 녹화는 그 순간까지 게시한다. */
  interruption: CaptureError | null;
  audio?: RecordingAudioMetadata;
}

/** 녹화는 이어지지만 앱이 알아야 하는 일. */
export type CaptureIssue =
  /** 소스 모드가 바뀌거나 화면이 대체됐다. macOS는 내장 우선(없으면 주 화면), Windows는 주 화면으로 대체하며 출력 크기·비율을 유지한다. */
  | { type: 'source_changed'; source: ResolvedSource }
  /** Windows: UAC 창·잠금·모드 변경으로 끊긴 화면 복제를 다시 만들어 같은 디스플레이를 이어 녹화한다.
   * macOS: 오류 없이 멈춘 스트림을 같은 디스플레이로 다시 열었거나 `access_lost` 뒤 다시 열렸다. 오류 없이 멈춘 스트림을
   * 첫 시도에 다시 열면 그동안 마지막 화면을 이어 쓰고, 첫 시도가 실패하면 다시 열 때까지 영상은 일시정지처럼 빠진다. */
  | { type: 'access_lost_recovered' }
  /** macOS: 멈춘 화면 캡처를 빠른 재시도(20회) 안에 다시 열지 못해 5초 간격으로 계속 다시 시도한다. 공유할 디스플레이가
   * 하나도 없는 경우(잠금·절전 직후)도 같이 센다. 세션은 이어지고 그동안 영상은 일시정지처럼 빠진다. 다시 열리면
   * `access_lost_recovered`가 온다. 화면 기록 권한이 없어지면 재시도 없이 permission_denied로 끝난다.
   * 그동안 녹화 오디오는 쓰이지 못한다. keepalive 녹화 오디오 링크는 가장 오래된 PCM을 버리며 이어 가지만(`overflowSamples`),
   * v1(abort) 녹화 오디오 링크는 suspended가 10초를 넘으면 오디오 예산 초과 interruption으로 끝난다. */
  | { type: 'access_lost' }
  /**
   * 녹화 오디오 생산자가 시각 이상이나 대기열 초과로 구간을 다시 시작했다(keepalive 연결만). 빈 곳은 무음이고 녹화는 이어진다.
   * 첫 재시작에 오고, 재시작이 이어지는 동안은 마지막 알림 뒤 10초가 지난 재시작마다 다시 온다. `restarts`는 세션 누계, `reason`은 마지막 원인이다.
   */
  | { type: 'recording_audio_restarted'; reason: string; restarts: number }
  /**
   * `audioLinkLoss: 'continue'` 세션의 keepalive 녹화 오디오 링크가 끊겼다. 녹화는 이어지고 끊긴 동안은 무음이다.
   * 새 녹화 소스의 `{ port, token }`을 `attachAudio`로 붙이면 소리가 다시 들어간다. `detail`은 진단용 문장이며 분기 값이 아니다.
   */
  | { type: 'recording_audio_link_lost'; detail: string }
  /** 녹화 중 1초 창에서 슬롯의 10% 이상을 버렸다(인코더 밀림·늦은 깨어남). 녹화는 이어진다. 해제 전에는 다시 오지 않는다. */
  | { type: 'capture_overloaded'; droppedPercent: number }
  /** 과부하 뒤 버린 슬롯이 1% 미만인 1초 창이 5번 이어졌다. */
  | { type: 'capture_overload_cleared' };

export type SessionState =
  | { phase: 'arming' | 'armed' | 'recording' | 'paused' | 'sealed' }
  | { phase: 'finished'; output: RecordingOutput }
  | { phase: 'failed'; error: CaptureError };

export interface SessionSnapshot {
  sessionId: string;
  captureId: string;
  state: SessionState;
  source: ResolvedSource | null;
  profile: EncodingProfile | null;
}

/** 엔진이 요청과 관계없이 알리는 일. */
export type CaptureEvent =
  | { type: 'state'; snapshot: SessionSnapshot }
  | { type: 'stats'; sessionId: string; stats: CaptureStats }
  | { type: 'issue'; sessionId: string; issue: CaptureIssue };
