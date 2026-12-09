import { createConnection, type Socket } from 'node:net';
import { StreamHostError, type StreamDubSegment } from './types.js';

const CONNECT_TIMEOUT_MS = 5000;
const MAX_U64 = (1n << 64n) - 1n;
const MAX_BODY = 32 * 1024 * 1024;

export interface DubEndpoint { port: number; token: string }

export function encodeDubSegment(segment: StreamDubSegment): Buffer {
  if (typeof segment.outputId !== 'string' || !(segment.pcm instanceof Uint8Array)) {
    throw new StreamHostError('invalid_request', 'invalid dubbing segment');
  }
  const id = Buffer.from(segment.outputId, 'utf8');
  const { format, pcm, sampleRate, channels, seq, sourceStartNs } = segment;
  const sampleBytes = format === 'f32le' ? 4 : 2;
  const frameBytes = sampleBytes * channels;
  const bodySize = 24 + id.length + pcm.byteLength;
  if (
    id.length < 1 || id.length > 65535 ||
    (format !== 'f32le' && format !== 's16le') ||
    (channels !== 1 && channels !== 2) ||
    !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000 ||
    pcm.byteLength === 0 || pcm.byteLength % frameBytes !== 0 ||
    pcm.byteLength / frameBytes > 60 * sampleRate || bodySize > MAX_BODY ||
    typeof seq !== 'bigint' || seq < 0n || seq > MAX_U64 ||
    typeof sourceStartNs !== 'bigint' || sourceStartNs < 0n || sourceStartNs > MAX_U64
  ) throw new StreamHostError('invalid_request', 'invalid dubbing segment');

  const frame = Buffer.allocUnsafe(4 + bodySize);
  frame.writeUInt32LE(bodySize, 0);
  frame.writeUInt16LE(id.length, 4);
  id.copy(frame, 6);
  const offset = 6 + id.length;
  frame.writeBigUInt64LE(seq, offset);
  frame.writeBigUInt64LE(sourceStartNs, offset + 8);
  frame.writeUInt32LE(sampleRate, offset + 16);
  frame.writeUInt8(channels, offset + 20);
  frame.writeUInt8(format === 'f32le' ? 1 : 2, offset + 21);
  frame.set(pcm, offset + 22);
  return frame;
}

function unavailable(): StreamHostError {
  return new StreamHostError('dub_link_unavailable', 'dubbing link is unavailable');
}

export function writeDubFrame(socket: Socket, frame: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!socket.writable || socket.destroyed) return reject(unavailable());
    const cleanup = () => socket.off('close', onClose);
    const timer = setTimeout(() => socket.destroy(), CONNECT_TIMEOUT_MS);
    const onClose = () => { clearTimeout(timer); reject(unavailable()); };
    socket.once('close', onClose);
    socket.write(frame, error => {
      clearTimeout(timer);
      cleanup();
      if (error) reject(unavailable());
      else resolve();
    });
  });
}

export async function connectDubSocket(endpoint: DubEndpoint): Promise<Socket> {
  if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535 ||
      typeof endpoint.token !== 'string' || !/^[0-9a-f]{64}$/.test(endpoint.token)) throw unavailable();
  const socket = createConnection({ host: '127.0.0.1', port: endpoint.port });
  socket.on('error', () => socket.destroy());
  try {
    // The host sends no acknowledgement. A rejected handshake closes the socket.
    await writeDubFrame(socket, Buffer.from('TLDUB001' + endpoint.token, 'ascii'));
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}
