export const PROTOCOL_VERSION = 1;
export const HEADER_SIZE = 20;
export const MAX_PAYLOAD = 8 * 1024 * 1024;
export const FLAG_KEY_FRAME = 1;
export const FLAG_WINDOWS_ORIGIN_PING = 1;
export const MESSAGE = {
  HELLO: 1,
  ACCEPT: 2,
  REJECT: 3,
  CONFIG: 4,
  VIDEO: 5,
  AUDIO: 6,
  PING: 7,
  PONG: 8,
  DISCONNECT: 9,
  ERROR: 10,
} as const;

export interface Packet {
  type: number;
  flags: number;
  timestampUs: number;
  payload: Uint8Array;
}

export function encodePacket(packet: Packet): Uint8Array {
  if (!Number.isInteger(packet.type) || packet.type < 0 || packet.type > 255) throw new RangeError("Invalid message type");
  if (!Number.isInteger(packet.flags) || packet.flags < 0 || packet.flags > 0xffff) throw new RangeError("Invalid packet flags");
  if (!Number.isSafeInteger(packet.timestampUs) || packet.timestampUs < 0) throw new RangeError("Invalid packet timestamp");
  if (packet.payload.byteLength > MAX_PAYLOAD) throw new RangeError("Packet payload exceeds 8 MiB");
  const bytes = new Uint8Array(HEADER_SIZE + packet.payload.byteLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x4c435354, false); // LCST
  view.setUint8(4, PROTOCOL_VERSION);
  view.setUint8(5, packet.type);
  view.setUint16(6, packet.flags & 0xffff, false);
  view.setBigUint64(8, BigInt(packet.timestampUs), false);
  view.setUint32(16, packet.payload.byteLength, false);
  bytes.set(packet.payload, HEADER_SIZE);
  return bytes;
}

export function parsePackets(input: Uint8Array): { packets: Packet[]; remainder: Uint8Array } {
  const packets: Packet[] = [];
  let offset = 0;
  while (input.byteLength - offset >= HEADER_SIZE) {
    const view = new DataView(input.buffer, input.byteOffset + offset, HEADER_SIZE);
    if (view.getUint32(0, false) !== 0x4c435354) throw new Error("Invalid LanCast packet signature");
    if (view.getUint8(4) !== PROTOCOL_VERSION) throw new Error("Unsupported LanCast protocol version");
    const type = view.getUint8(5);
    const flags = view.getUint16(6, false);
    const timestampValue = view.getBigUint64(8, false);
    if (timestampValue > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Packet timestamp exceeds the safe range");
    const timestamp = Number(timestampValue);
    const length = view.getUint32(16, false);
    if (length > MAX_PAYLOAD) throw new Error("Packet exceeds the configured size limit");
    if (input.byteLength - offset - HEADER_SIZE < length) break;
    const start = offset + HEADER_SIZE;
    packets.push({ type, flags, timestampUs: timestamp, payload: input.slice(start, start + length) });
    offset = start + length;
  }
  return { packets, remainder: input.slice(offset) };
}

export function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const result = new Uint8Array(left.byteLength + right.byteLength);
  result.set(left, 0);
  result.set(right, left.byteLength);
  return result;
}
