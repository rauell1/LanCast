import net, { Socket } from "node:net";
import { concatBytes, encodePacket, FLAG_WINDOWS_ORIGIN_PING, MESSAGE, parsePackets, type Packet } from "../shared/protocol";
import type { CastStatus } from "../src/types";
import { PingTracker } from "./pingTracker";

export class CastSession {
  private socket: Socket | null = null;
  private receiveBuffer: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private paired = false;
  private pingTimer: NodeJS.Timeout | null = null;
  private readonly pingTracker = new PingTracker();
  private onStatus: (status: CastStatus) => void;
  private status: CastStatus = { connected: false, paired: false, message: "Not connected", latencyMs: null, backPressure: false };

  constructor(onStatus: (status: CastStatus) => void) { this.onStatus = onStatus; }

  async connect(host: string, port: number, pin: string): Promise<void> {
    await this.disconnect();
    const address = host.trim().replace(/^\[|\]$/g, "");
    if (!address || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Enter a valid receiver address and port.");
    if (!isLocalAddress(address)) throw new Error("LanCast only connects to a private/local IP address. Use the TV’s LAN IP or USB mode.");
    if (!/^\d{4}$/.test(pin)) throw new Error("Enter the four-digit PIN shown on the TV.");
    const socket = new net.Socket();
    this.socket = socket;
    this.paired = false;
    this.pingTracker.clear();
    this.receiveBuffer = new Uint8Array(0);
    this.update({ connected: false, paired: false, message: `Connecting to ${address}:${port}…`, latencyMs: null, backPressure: false });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 5_000);
    socket.on("data", (chunk) => this.handleData(new Uint8Array(chunk), socket));
    socket.on("error", (error) => {
      if (this.socket === socket) this.update({ connected: false, paired: false, message: error.message || "Connection error", latencyMs: null, backPressure: false });
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      const previousMessage = this.status.message;
      this.stopPing();
      this.pingTracker.clear();
      this.socket = null;
      this.paired = false;
      const message = previousMessage === "Paired with receiver" || previousMessage.startsWith("Connecting") || previousMessage.startsWith("Connected; verifying")
        ? "Disconnected"
        : previousMessage;
      this.update({ connected: false, paired: false, message, latencyMs: null, backPressure: false });
    });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { socket.destroy(); reject(new Error("Connection timed out. Check the TV IP, firewall, and Wi-Fi network.")); }, 12_000);
      socket.once("connect", () => {
        clearTimeout(timeout);
        this.update({ connected: true, paired: false, message: "Connected; verifying PIN…", latencyMs: null, backPressure: false });
        const hello = new TextEncoder().encode(JSON.stringify({ pin, client: "LanCast Windows", version: 1 }));
        socket.write(Buffer.from(encodePacket({ type: MESSAGE.HELLO, flags: 0, timestampUs: 0, payload: hello })));
        resolve();
      });
      socket.once("error", (error) => { clearTimeout(timeout); reject(error); });
      socket.connect(port, address);
    });
    this.pingTimer = setInterval(() => {
      if (!this.paired) return;
      const stamp = this.pingTracker.start();
      this.sendRaw({ type: MESSAGE.PING, flags: FLAG_WINDOWS_ORIGIN_PING, timestampUs: stamp, payload: new Uint8Array(0) });
    }, 3_000);
  }

  send(type: number, flags: number, timestampUs: number, payload: Uint8Array): boolean {
    if (!this.socket || !this.paired || this.socket.destroyed) return false;
    if (this.socket.writableLength > MAX_BUFFERED_BYTES) {
      this.update({ ...this.status, backPressure: true });
      return false;
    }
    const accepted = this.socket.write(Buffer.from(encodePacket({ type, flags, timestampUs, payload })));
    if (!accepted) this.update({ ...this.status, backPressure: true });
    else if (this.status.backPressure && this.socket.writableLength < 512 * 1024) this.update({ ...this.status, backPressure: false });
    return accepted;
  }

  async disconnect(): Promise<void> {
    this.stopPing();
    this.pingTracker.clear();
    const socket = this.socket;
    const wasPaired = this.paired;
    this.socket = null;
    this.paired = false;
    if (!socket) {
      this.update({ connected: false, paired: false, message: "Not connected", latencyMs: null, backPressure: false });
      return;
    }
    try {
      if (!socket.destroyed && wasPaired) socket.write(Buffer.from(encodePacket({ type: MESSAGE.DISCONNECT, flags: 0, timestampUs: 0, payload: new Uint8Array() })));
    } catch { /* Socket may already be closing. */ }
    socket.end();
    setTimeout(() => { if (!socket.destroyed) socket.destroy(); }, 300).unref();
    this.update({ connected: false, paired: false, message: "Disconnected", latencyMs: null, backPressure: false });
  }

  private handleData(chunk: Uint8Array, source: Socket): void {
    if (this.socket !== source) return;
    try {
      this.receiveBuffer = concatBytes(this.receiveBuffer, chunk);
      const parsed = parsePackets(this.receiveBuffer);
      this.receiveBuffer = parsed.remainder;
      if (this.receiveBuffer.byteLength > MAX_BUFFERED_BYTES) throw new Error("Receiver sent an oversized message buffer.");
      parsed.packets.forEach((packet) => this.handlePacket(packet));
    } catch (error) {
      this.update({ connected: false, paired: false, message: (error as Error).message, latencyMs: null, backPressure: false });
      this.socket?.destroy();
    }
  }

  private handlePacket(packet: Packet): void {
    if (packet.type === MESSAGE.ACCEPT) {
      if (packet.flags !== 0) throw new Error("Receiver sent an invalid ACCEPT packet.");
      this.paired = true;
      this.update({ ...this.status, connected: true, paired: true, message: "Paired with receiver" });
      return;
    }
    if (packet.type === MESSAGE.REJECT || packet.type === MESSAGE.ERROR) {
      if (packet.flags !== 0) throw new Error("Receiver sent an invalid rejection packet.");
      const reason = new TextDecoder().decode(packet.payload).slice(0, 300) || "Receiver rejected the connection.";
      this.update({ connected: false, paired: false, message: reason, latencyMs: null, backPressure: false });
      this.socket?.destroy();
      return;
    }
    if (packet.type === MESSAGE.PING) {
      if (packet.flags !== 0 || packet.payload.byteLength !== 0) throw new Error("Receiver sent an invalid PING packet.");
      this.sendRaw({ type: MESSAGE.PONG, flags: packet.flags, timestampUs: packet.timestampUs, payload: new Uint8Array(0) });
      return;
    }
    if (packet.type === MESSAGE.PONG) {
      if (packet.flags === FLAG_WINDOWS_ORIGIN_PING) {
        if (packet.payload.byteLength !== 0) throw new Error("Receiver sent an invalid PONG packet.");
        const latencyMs = this.pingTracker.complete(packet.timestampUs);
        if (latencyMs !== null) this.update({ ...this.status, latencyMs });
      } else if (packet.flags !== 0 || packet.payload.byteLength !== 0) {
        throw new Error("Receiver sent an invalid PONG packet.");
      }
      return;
    }
    throw new Error(`Receiver sent unexpected message type ${packet.type}.`);
  }

  private sendRaw(packet: Packet): void {
    if (!this.socket || this.socket.destroyed) return;
    this.socket.write(Buffer.from(encodePacket(packet)));
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private update(status: CastStatus): void {
    this.status = status;
    this.onStatus({ ...status });
  }
}

export function isLocalAddress(input: string): boolean {
  const address = input.replace(/^\[|\]$/g, "");
  if (net.isIP(address) === 4) {
    const octets = address.split(".").map(Number);
    const [first, second] = octets;
    return first === 10 || first === 127 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) || (first === 169 && second === 254);
  }
  if (net.isIP(address) === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) return isLocalAddress(normalized.slice(7));
    return normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") || /^fe[89ab]/.test(normalized);
  }
  return false;
}

const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
