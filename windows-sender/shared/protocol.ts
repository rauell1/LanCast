/**
 * LanCast LAN protocol, versions 2 and 3. See PROTOCOL.md at the repository root.
 *
 * Every packet is a 20-byte big-endian header followed by its payload. After the
 * SPAKE2 handshake every payload is sealed with AES-256-GCM and the header is
 * authenticated as additional data, so the payload length in the header always
 * describes the bytes on the wire (ciphertext plus the 16-byte tag).
 *
 * Protocol 3 extends version 2 backwards-compatibly with:
 * - UDP_NEGOTIATE (18) & UDP_NACK (19) for encrypted UDP media with XOR-FEC
 * - HID_INPUT (20) for bidirectional TV gamepad/keyboard/mouse forwarding
 * - CEC_WAKE (21) for HDMI-CEC wake & active-source switching
 * - HDR10 metadata, 5.1/7.1 audio channels, and virtual display hints in CONFIG
 */
export const PROTOCOL_VERSION = 3;
export const COMPAT_PROTOCOL_VERSION = 2;
export const LEGACY_PROTOCOL_VERSION = 1;
export const HEADER_SIZE = 20;
export const MAGIC = 0x4c435354; // "LCST"
export const MAX_PAYLOAD = 8 * 1024 * 1024;
export const FLAG_KEY_FRAME = 1;
export const FLAG_WINDOWS_ORIGIN_PING = 1;
export const FLAG_HDR10 = 1 << 1;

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
  PAIR_INFO: 11,
  PAKE: 12,
  PAKE_REPLY: 13,
  CONFIRM: 14,
  CONTROL: 15,
  STATS: 16,
  VIDEO_FRAGMENT: 17,
  UDP_NEGOTIATE: 18,
  UDP_NACK: 19,
  HID_INPUT: 20,
  CEC_WAKE: 21,
  CLIPBOARD_SYNC: 22,
  MEDIA_DROP: 23,
} as const;

export const PROTOCOL_FEATURES = [
  "fragments",
  "udp-media",
  "fec",
  "input-hid",
  "gamepad",
  "hdr10",
  "surround-51",
  "surround-71",
  "cec-wake",
  "qr-pair",
  "multi-tv",
  "clipboard",
  "media-drop",
] as const;
export type ProtocolFeature = (typeof PROTOCOL_FEATURES)[number];

/** Remote-control actions the TV may ask the sender to perform. */
export const CONTROL_ACTIONS = ["pause", "resume", "quality-up", "quality-down", "keyframe", "mute-toggle"] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export interface Packet {
  type: number;
  flags: number;
  timestampUs: number;
  payload: Uint8Array;
}

export interface ParsedPacket extends Packet {
  /** Protocol version declared in the wire header (2 or 3). */
  version: number;
  /** The exact header bytes received, used as AES-GCM additional data. */
  header: Uint8Array;
}

export function isSupportedProtocolVersion(version: number): boolean {
  return version === COMPAT_PROTOCOL_VERSION || version === PROTOCOL_VERSION;
}

export function encodeHeader(
  type: number,
  flags: number,
  timestampUs: number,
  payloadLength: number,
  version = COMPAT_PROTOCOL_VERSION,
): Uint8Array {
  if (!Number.isInteger(type) || type < 0 || type > 255) throw new RangeError("Invalid message type");
  if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff) throw new RangeError("Invalid packet flags");
  if (!Number.isSafeInteger(timestampUs) || timestampUs < 0) throw new RangeError("Invalid packet timestamp");
  if (!Number.isInteger(payloadLength) || payloadLength < 0 || payloadLength > MAX_PAYLOAD) throw new RangeError("Packet payload exceeds 8 MiB");
  const header = new Uint8Array(HEADER_SIZE);
  const view = new DataView(header.buffer);
  view.setUint32(0, MAGIC, false);
  view.setUint8(4, version);
  view.setUint8(5, type);
  view.setUint16(6, flags, false);
  view.setBigUint64(8, BigInt(timestampUs), false);
  view.setUint32(16, payloadLength, false);
  return header;
}

export function encodePacket(packet: Packet, version = COMPAT_PROTOCOL_VERSION): Uint8Array {
  const header = encodeHeader(packet.type, packet.flags, packet.timestampUs, packet.payload.byteLength, version);
  return concatBytes(header, packet.payload);
}

export function parsePackets(input: Uint8Array): { packets: ParsedPacket[]; remainder: Uint8Array } {
  const packets: ParsedPacket[] = [];
  let offset = 0;
  while (input.byteLength - offset >= HEADER_SIZE) {
    const view = new DataView(input.buffer, input.byteOffset + offset, HEADER_SIZE);
    if (view.getUint32(0, false) !== MAGIC) throw new Error("Invalid LanCast packet signature");
    const version = view.getUint8(4);
    if (version === LEGACY_PROTOCOL_VERSION) throw new Error("This TV runs an older LanCast TV app (protocol 1). Update LanCast TV to 1.1.0 or newer.");
    if (!isSupportedProtocolVersion(version)) throw new Error("Unsupported LanCast protocol version");
    const type = view.getUint8(5);
    const flags = view.getUint16(6, false);
    const timestampValue = view.getBigUint64(8, false);
    if (timestampValue > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Packet timestamp exceeds the safe range");
    const length = view.getUint32(16, false);
    if (length > MAX_PAYLOAD) throw new Error("Packet exceeds the configured size limit");
    if (input.byteLength - offset - HEADER_SIZE < length) break;
    const start = offset + HEADER_SIZE;
    packets.push({
      version,
      type,
      flags,
      timestampUs: Number(timestampValue),
      payload: input.slice(start, start + length),
      header: input.slice(offset, start),
    });
    offset = start + length;
  }
  return { packets, remainder: input.slice(offset) };
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}
