import type { EngineAuthorizationSocket } from './authorization/contracts.js';
import { ENGINE_VERSION } from './engine-version.js';

/** An engine processing step that a capture can turn on. */
export type EngineFeature = 'denoise' | 'vad' | 'aec';

/** What an app tells the server about itself when it connects. Every field is optional. */
export interface IdentifyClientOptions {
  appName?: string;
  appVersion?: string;
  /** The app's own ID for this device. The SDK neither creates nor stores one. */
  deviceId?: string;
  endUser?: { subject?: string; displayName?: string };
  /** The capture whose sound goes to this connection. Leave it out when the app does not use the engine. */
  capture?: { getEngineFeatures(): EngineFeature[] };
}

/** The part of a WebSocket that identifyClient uses. */
export type IdentifyClientSocket = Pick<EngineAuthorizationSocket, 'readyState' | 'send' | 'addEventListener' | 'removeEventListener'>;

/** The hardware values of a computer. Only the desktop SDK reads them. */
export interface ClientHardware {
  serial_number?: string;
  hardware_uuid?: string;
  manufacturer?: string;
  model?: string;
}

export function enabledFeatures(enabled: Record<EngineFeature, boolean>): EngineFeature[] {
  return (['denoise', 'vad', 'aec'] as const).filter(feature => enabled[feature]);
}

/** Sends client.identify once, when the socket is open. JSON.stringify leaves out what is undefined. */
export function sendClientIdentity(
  socket: IdentifyClientSocket,
  system: { os?: string; arch?: string } & ClientHardware,
  options: IdentifyClientOptions,
  engineVersion = () => ENGINE_VERSION,
): void {
  const send = () => {
    socket.removeEventListener('open', send);
    socket.send(JSON.stringify({
      type: 'client.identify',
      version: 1,
      device: {
        device_id: options.deviceId, ...system,
        app_name: options.appName, app_version: options.appVersion,
      },
      end_user: options.endUser && { subject: options.endUser.subject, display_name: options.endUser.displayName },
      engine: options.capture && { version: engineVersion(), features: options.capture.getEngineFeatures() },
    }));
  };
  if (socket.readyState === 1) send();
  else socket.addEventListener('open', send);
}
