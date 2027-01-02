import { sendClientIdentity, type IdentifyClientOptions, type IdentifyClientSocket } from '../../bindings/typescript/client-identity.js';

/** The OS the browser reports, or undefined when it is not one of the names the server knows. */
function browserOs(): string | undefined {
  const { userAgentData } = navigator as Navigator & { userAgentData?: { platform: string } };
  const platform = userAgentData?.platform ?? navigator.userAgent;
  if (/iPhone|iPad/.test(platform)) return 'ios';
  if (/Android/.test(platform)) return 'android';
  // Safari on iPad calls itself a Mac. A Mac has no touch screen.
  if (/mac/i.test(platform)) return navigator.maxTouchPoints > 1 ? 'ios' : 'macos';
  if (/Windows/.test(platform)) return 'windows';
  if (/Linux/.test(platform)) return 'linux';
  return undefined;
}

/**
 * Tells the server which app, device and user this `/v1/audio` connection belongs to. It sends one message when the
 * socket is open, needs no permit, and gets no answer. Call it once for each connection.
 * A browser does not tell the CPU architecture, so the message has none.
 */
export function identifyClient(socket: IdentifyClientSocket, options: IdentifyClientOptions = {}): void {
  sendClientIdentity(socket, { os: browserOs() }, options);
}
