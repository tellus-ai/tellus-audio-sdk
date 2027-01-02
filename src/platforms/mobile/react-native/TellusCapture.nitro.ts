import type { HybridObject, UInt64 } from 'react-native-nitro-modules';

/** Connects the authorized Rust session to the OS microphone. PCM processing and model inference run only on the native worker. */
export interface TellusCapture extends HybridObject<{ ios: 'c++'; android: 'c++' }> {
  configure(json: string, processingRate: number): Promise<void>;
  configureAudioDevices(micDeviceId: string, playbackDeviceId: string, iosOutputRoute: string): Promise<void>;
  listAudioDevices(source: string): Promise<string>;
  getAudioDeviceStatus(): Promise<string>;
  createAuthorizationRequest(conversationId: string): Promise<string>;
  applyAuthorization(token: string): Promise<string>;
  getAuthorizationStatus(): Promise<string>;
  /** JSON { os, arch, engine_version, device_id } the engine reports for the server identity payload. */
  getDeviceIdentity(): Promise<string>;
  invalidateAuthorization(): void;
  createModelKeyRequest(): Promise<string>;
  inspectModelFile(path: string): Promise<string>;
  applyModelKey(modelId: string, keyId: string, wrappedKey: ArrayBuffer): Promise<void>;
  loadModelFile(path: string): Promise<void>;
  start(
    onChunk: (payload: ArrayBuffer, metadata: string, epoch: UInt64, generation: UInt64) => void,
    /** message is the engine's failure explanation, or an empty string when there is none. */
    onError: (code: string, message: string) => void,
  ): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  close(): Promise<void>;
  reset(): Promise<void>;
  getStatus(): Promise<string>;
  setDenoiseEnabled(enabled: boolean): Promise<void>;
  setMicGainDb(db: number): Promise<void>;
  setCloseTalkThresholdDb(db: number): Promise<void>;
  setCloseTalkHoldMs(ms: number): Promise<void>;
  setCloseTalkKeepGapDb(db: number): Promise<void>;
  setCloseTalkLevelMarginDb(db: number): Promise<void>;
  setCloseTalkLevelMinDbfs(dbfs: number): Promise<void>;
  setCloseTalkLearnedLevelDbfs(dbfs: number | null): Promise<void>;
  setDenoiseAttenuationLimitDb(db: number): Promise<void>;
  setGeneralDenoiseAttenuationLimitDb(db: number | null): Promise<void>;
  holdInput(): Promise<void>;
  releaseInput(): Promise<void>;
  setRecordingNotification(title: string, contentText: string, pauseAction: boolean, resumeAction: boolean,
    onAction: (action: string) => void): Promise<void>;
  playback(samples: ArrayBuffer, rate: number): Promise<void>;
  playbackEncoded(encoded: ArrayBuffer): Promise<void>;
  cancelPlayback(): Promise<void>;
  canDeliver(epoch: UInt64, generation: UInt64): boolean;
  acknowledgeChunk(): void;
}
