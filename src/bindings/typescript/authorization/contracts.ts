/** Return shape shared by synchronous desktop and asynchronous native/web calls. */
export type MaybePromise<T> = T | Promise<T>;

/** A fresh challenge generated inside a native capture instance. */
export interface EngineAuthorizationRequest {
  nativeInstanceId: string;
  nonce: string;
  sequence: number;
}

export interface EngineAuthorizationStatus {
  state: 'unapproved' | 'authorized' | 'expired';
  remainingMs: number;
  expiresAtMs?: number | null;
  conversationId?: string | null;
  connectionId?: string | null;
}

export interface EngineModelKeyRequest {
  modelId: string;
  keyId: string;
  publicKey: string;
}

export interface EngineModelKey {
  modelId: string;
  keyId: string;
  /** Unpadded base64url form of the 80-byte HPKE wrapped key. */
  wrappedKey: string;
}

/** Device identity the engine reports. The SDK copies these into the identity payload's device fields. */
export interface EngineDeviceIdentity {
  os: string;
  arch: string;
  engineVersion: string;
  deviceId: string;
}

/**
 * Identity the app supplies for the server. The SDK combines it with the engine device identity and
 * sends the fixed identity payload in the audio.authenticate frame when connecting to a server.
 * Every field is optional; existing consumers that pass nothing keep their behavior.
 */
export interface CaptureIdentity {
  appName?: string;
  appVersion?: string;
  endUser?: { subject: string; displayName?: string };
  serverContext?: { deployment: 'public' | 'onprem'; serverId?: string };
}

/**
 * Authorization is optional: capture starts and delivers without a server permit. The adapter stays
 * available for when the app connects to a server. Native authorization is the final authority; the
 * transport never verifies a permit itself.
 */
export interface AuthorizableAudioCapture {
  createAuthorizationRequest(conversationId: string): MaybePromise<EngineAuthorizationRequest>;
  applyAuthorization(token: string): MaybePromise<EngineAuthorizationStatus>;
  getAuthorizationStatus(): MaybePromise<EngineAuthorizationStatus>;
  invalidateAuthorization(): MaybePromise<void>;
  createModelKeyRequests?(): MaybePromise<EngineModelKeyRequest[]>;
  applyModelKeys?(keys: EngineModelKey[]): MaybePromise<void>;
  /** Engine-reported device identity. When present, the adapter sends an identity payload to the server. */
  getDeviceIdentity?(): MaybePromise<EngineDeviceIdentity>;
}

export interface EngineAuthorizationSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

export interface EngineAuthorizationOptions {
  conversationId: string;
  /** Obtain current login credentials again for each renewal. Keep partner secrets on your backend. */
  getAccessToken: () => MaybePromise<string>;
  /** Timeout for the request and for applying authorization to native. Defaults to 10 seconds. */
  requestTimeoutMs?: number;
  onError?: (error: Error) => void;
  /**
   * Optional identity the app supplies. The adapter combines it with the engine device identity and
   * sends the identity payload in the audio.authenticate frame. Identity needs the capture to expose
   * getDeviceIdentity; without it no identity is sent even when this is set.
   */
  identity?: CaptureIdentity;
}

export interface EngineAuthorizationController {
  /** Completes after native has applied the first permit and every requested model key. */
  ready: Promise<void>;
  /** Stops renewal, invalidates native permission, and stops capture. The caller owns the socket. */
  dispose(): void;
}
