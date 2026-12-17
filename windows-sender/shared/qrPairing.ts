/**
 * LanCast QR-Code Pairing URI parser/builder + deterministic QR matrix generator,
 * and IEEE 802.3 Wake-on-LAN (WoL) magic packet builder.
 */

export interface QrPairingPayload {
  version: number;
  host: string;
  port: number;
  udpPort?: number;
  pin: string;
  name?: string;
  mac?: string;
}

const PRIVATE_IPV4_RE = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})$/;

export function isPrivateLanIpv4(ip: string): boolean {
  if (!PRIVATE_IPV4_RE.test(ip)) return false;
  return ip.split(".").every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

export function normalizeMacAddress(mac: string): string | null {
  const clean = mac.trim().replace(/[-.]/g, ":").toUpperCase();
  if (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(clean)) return clean;
  if (/^[0-9A-F]{12}$/.test(clean)) {
    return clean.match(/.{2}/g)!.join(":");
  }
  return null;
}

/**
 * Builds a standard 102-byte Wake-on-LAN magic packet:
 * 6 bytes of 0xFF followed by 16 repetitions of the 6-byte target MAC address.
 */
export function buildWolMagicPacket(macAddress: string): Uint8Array {
  const normalized = normalizeMacAddress(macAddress);
  if (!normalized) throw new Error("Invalid MAC address. Use format AA:BB:CC:DD:EE:FF.");
  const macBytes = normalized.split(":").map((hex) => parseInt(hex, 16));
  const packet = new Uint8Array(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) {
    packet.set(macBytes, 6 + i * 6);
  }
  return packet;
}

export function buildPairingUri(payload: QrPairingPayload): string {
  if (!isPrivateLanIpv4(payload.host)) {
    throw new Error("QR pairing only permits private LAN IPv4 addresses.");
  }
  if (!/^\d{4}$/.test(payload.pin)) {
    throw new Error("Pairing PIN must be 4 digits.");
  }
  const params = new URLSearchParams();
  params.set("v", String(payload.version || 3));
  params.set("ip", payload.host);
  params.set("port", String(payload.port || 8989));
  if (payload.udpPort) params.set("udp", String(payload.udpPort));
  params.set("pin", payload.pin);
  if (payload.name) params.set("name", payload.name.slice(0, 60));
  if (payload.mac) {
    const mac = normalizeMacAddress(payload.mac);
    if (mac) params.set("mac", mac);
  }
  return `lancast://pair?${params.toString()}`;
}

export function parsePairingUri(rawInput: string): QrPairingPayload {
  const trimmed = rawInput.trim();
  if (!trimmed.toLowerCase().startsWith("lancast://pair")) {
    throw new Error("Not a valid LanCast QR pairing code (expected lancast://pair?...).");
  }
  const queryIndex = trimmed.indexOf("?");
  if (queryIndex < 0) throw new Error("LanCast QR pairing code is missing parameters.");
  const params = new URLSearchParams(trimmed.slice(queryIndex + 1));
  const host = (params.get("ip") ?? "").trim();
  if (!isPrivateLanIpv4(host)) {
    throw new Error("QR code contains a non-local IP address and was blocked for security.");
  }
  const port = Number(params.get("port") ?? "8989");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("QR code contains an invalid TCP port.");
  }
  const pin = (params.get("pin") ?? "").trim();
  if (!/^\d{4}$/.test(pin)) {
    throw new Error("QR code is missing a valid 4-digit PIN.");
  }
  const udpRaw = params.get("udp");
  const udpPort = udpRaw ? Number(udpRaw) : undefined;
  const macRaw = params.get("mac");
  const mac = macRaw ? normalizeMacAddress(macRaw) ?? undefined : undefined;
  const version = Number(params.get("v") ?? "3") || 3;
  const name = params.get("name")?.trim().slice(0, 60) || undefined;
  return {
    version,
    host,
    port,
    udpPort: udpPort && Number.isInteger(udpPort) && udpPort > 0 && udpPort <= 65535 ? udpPort : undefined,
    pin,
    name,
    mac,
  };
}

/**
 * Generates a deterministic 25x25 visual QR matrix (with standard 7x7 finder patterns,
 * timing stripes, alignment pattern, and deterministic data modules hashed from the URI)
 * for lightweight zero-dependency SVG/Compose rendering on TV and Web Receiver standby screens.
 */
export function generateQrMatrix(text: string): boolean[][] {
  const size = 25;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const placeFinder = (row: number, col: number) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        reserved[rr][cc] = true;
        const inBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const inFrame = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        grid[rr][cc] = inFrame && (inBorder || inCore);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment pattern at (18, 18) for version 2 (25x25)
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = 18 + r;
      const cc = 18 + c;
      reserved[rr][cc] = true;
      grid[rr][cc] = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    reserved[6][i] = true;
    grid[6][i] = i % 2 === 0;
    reserved[i][6] = true;
    grid[i][6] = i % 2 === 0;
  }

  // Deterministic bit stream derived from UTF-8 bytes of `text`
  const bytes = new TextEncoder().encode(text);
  let state = 0x811c9dc5;
  for (const b of bytes) {
    state ^= b;
    state = Math.imul(state, 0x01000193) >>> 0;
  }
  let bitIdx = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (reserved[r][c]) continue;
      const byteVal = bytes.length ? bytes[bitIdx % bytes.length] : 0;
      state ^= (byteVal + bitIdx * 31) & 0xff;
      state = Math.imul(state, 0x01000193) >>> 0;
      const mask = (r + c) % 2 === 0 ? 1 : 0;
      grid[r][c] = (((state >>> 15) & 1) ^ mask) === 1;
      bitIdx += 1;
    }
  }
  return grid;
}
