import net, { Socket } from "node:net";
import os from "node:os";
import {
  CONTROL_ACTIONS,
  concatBytes,
  encodePacket,
  FLAG_KEY_FRAME,
  FLAG_WINDOWS_ORIGIN_PING,
  MESSAGE,
  parsePackets,
  PROTOCOL_FEATURES,
  PROTOCOL_VERSION,
  type ControlAction,
  type ParsedPacket,
} from "../shared/protocol";
import { TV_VIDEO_HEALTH, type AudioCodecName, type CastStatus, type MediaDropRequest, type TransportMode, type TvVideoHealth, type VideoCodecName } from "../src/types";
import { PingTracker } from "./pingTracker";
import { bytesToHex, constantTimeEqual, hexToBytes, PacketCipher, Spake2Party, type AuthMode, type Spake2Result } from "./secureChannel";
import type { TrustStore } from "./trustStore";
import { UdpMediaTransport } from "./udpTransport";

export interface ConnectOptions {
  host: string;
  port: number;
  /** Four-digit PIN. Optional when the TV already trusts this PC. */
  pin?: string;
  /** Ask the TV for a trust token so later connections skip the PIN. */
  remember?: boolean;
  /** Reconnect automatically if the link drops while paired. */
  autoReconnect?: boolean;
  /** Preferred media transport ("auto" | "udp-fec" | "tcp"). */
  transport?: TransportMode;
}

export interface PairResult {
  receiverId: string;
  receiverName: string;
  trusted: boolean;
  codecs: VideoCodecName[];
  audioCodecs: AudioCodecName[];
  transport?: "udp-fec" | "tcp";
}

interface WatchdogSample {
  atMs: number;
  /** UDP video frames this PC had sent when the sample was taken. */
  sent: number;
  decoded?: number;
  udp?: number;
  dropped?: number;
}

type HandshakeState = "pair-info" | "pake-reply" | "accept" | "paired";

interface Attempt {
  socket: Socket;
  state: HandshakeState;
  options: ConnectOptions;
  mode: AuthMode | null;
  party: Spake2Party | null;
  result: Spake2Result | null;
  info: PairResult | null;
  settle: (error: Error | null, result?: PairResult) => void;
}

const RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000, 8_000];
const HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const TARGET_SOCKET_QUEUE_MS = 150;
const MIN_VIDEO_QUEUE_BYTES = 128 * 1024;
const MAX_VIDEO_QUEUE_BYTES = 2 * 1024 * 1024;
const VIDEO_FRAGMENT_THRESHOLD = 48 * 1024;
/** How often the UDP watchdog compares frames sent with frames the TV used. */
const UDP_WATCHDOG_WINDOW_MS = 3_000;
/** A window with fewer video frames sent than this (a paused stream) is ignored. */
const UDP_WATCHDOG_MIN_FRAMES = 20;
/** Below this share of sent frames used by the TV, media moves to TCP. */
const UDP_WATCHDOG_MIN_USED_RATIO = 0.25;
/** About 0.8 MB of paced datagrams; beyond this the link cannot keep up. */
const UDP_MAX_QUEUED_DATAGRAMS = 700;
const VIDEO_FRAGMENT_SLICE = 32 * 1024;
const KNOWN_CODECS: VideoCodecName[] = ["h264", "h265", "av1"];
const KNOWN_AUDIO_CODECS: AudioCodecName[] = ["opus", "pcm_s24le", "pcm_s16le"];

const idleStatus = (message: string): CastStatus => ({
  connected: false,
  paired: false,
  message,
  latencyMs: null,
  backPressure: false,
  socketBufferedBytes: 0,
  reconnecting: false,
  epoch: 0,
  receiverId: null,
  receiverName: null,
  trusted: false,
  codecs: [],
  audioCodecs: [],
});

export class CastSession {
  private attempt: Attempt | null = null;
  private receiveBuffer: Uint8Array = new Uint8Array(0);
  private sendCipher: PacketCipher | null = null;
  private receiveCipher: PacketCipher | null = null;
  private udpTransport: UdpMediaTransport | null = null;
  private udpVerified = false;
  private udpProbeTimer: NodeJS.Timeout | null = null;
  private udpFramesSent = 0;
  private watchdogStart: WatchdogSample | null = null;
  private senderToReceiverKey: Uint8Array | null = null;
  private senderToReceiverNonce: Uint8Array | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectIndex = 0;
  private lastOptions: ConnectOptions | null = null;
  private epoch = 0;
  private activeBitrateBps = 14_000_000;
  private droppingVideoUntilKeyFrame = false;
  private receiverSupportsFragments = false;
  private receiverSupportsUdp = false;
  private readonly pingTracker = new PingTracker();
  private status: CastStatus = idleStatus("Not connected");

  constructor(
    private readonly onStatus: (status: CastStatus) => void,
    private readonly trust: TrustStore,
    private readonly onControl: (action: ControlAction) => void = () => undefined,
    private readonly senderName = `LanCast Windows (${os.hostname().slice(0, 40)})`,
    private readonly onHidPayload: (payload: Uint8Array) => void = () => undefined,
  ) {}

  get isPaired(): boolean { return this.attempt?.state === "paired"; }

  get currentStatus(): CastStatus { return { ...this.status }; }

  sendCecWake(): boolean {
    return this.send(MESSAGE.CEC_WAKE, 0, 0, json({ action: "one-touch-play" }));
  }

  sendClipboardSync(text: string): boolean {
    const clean = text.slice(0, 16_384);
    if (!clean) return false;
    return this.send(MESSAGE.CLIPBOARD_SYNC, 0, 0, json({ text: clean, sender: this.senderName }));
  }

  sendMediaDrop(request: MediaDropRequest): boolean {
    return this.send(MESSAGE.MEDIA_DROP, 0, 0, json({
      fileName: request.fileName.slice(0, 120),
      kind: request.kind,
      sizeBytes: Math.max(0, Math.round(request.sizeBytes)),
    }));
  }

  async connect(options: ConnectOptions): Promise<PairResult> {
    this.cancelReconnect();
    this.closeAttempt(false);
    let raw = options.host.trim();
    let port = options.port;
    const ipv4WithPort = raw.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/);
    const ipv6WithPort = raw.match(/^\[([^\]]+)\]:(\d{1,5})$/);
    if (ipv4WithPort) {
      raw = ipv4WithPort[1];
      port = Number(ipv4WithPort[2]);
    } else if (ipv6WithPort) {
      raw = ipv6WithPort[1];
      port = Number(ipv6WithPort[2]);
    }
    const address = raw.replace(/^\[|\]$/g, "");
    if (/^\d{1,5}$/.test(address)) throw new Error("Enter the TV's LAN IP address (for example 192.168.1.45), not just the port number.");
    if (!address || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Enter a valid receiver address and port.");
    if (!isLocalAddress(address)) throw new Error("LanCast only connects to a private/local IP address. Use the TV’s LAN IP or USB mode.");
    if (options.pin && !/^\d{4}$/.test(options.pin)) throw new Error("Enter the four-digit PIN shown on the TV.");
    const normalized: ConnectOptions = { ...options, host: address, port };
    this.lastOptions = normalized;
    this.update({ ...idleStatus(`Connecting to ${address}:${port}…`), epoch: this.epoch });
    return this.open(normalized);
  }

  /** Computes the time-bounded video queue limit (~150 ms of media at the active bitrate). */
  private videoQueueLimitBytes(): number {
    const byTime = Math.round((this.activeBitrateBps / 8) * (TARGET_SOCKET_QUEUE_MS / 1_000));
    return Math.min(MAX_VIDEO_QUEUE_BYTES, Math.max(MIN_VIDEO_QUEUE_BYTES, byTime));
  }

  /** Sends an encrypted media/control packet. Audio and control packets are never dropped. */
  send(type: number, flags: number, timestampUs: number, payload: Uint8Array): boolean {
    const socket = this.attempt?.socket;
    if (!socket || !this.isPaired || socket.destroyed || !this.sendCipher) return false;
    if (type === MESSAGE.CONFIG) {
      this.droppingVideoUntilKeyFrame = false;
      try {
        const cfg = JSON.parse(new TextDecoder().decode(payload)) as { bitrateMbps?: number };
        if (typeof cfg.bitrateMbps === "number" && Number.isFinite(cfg.bitrateMbps) && cfg.bitrateMbps > 0) {
          this.activeBitrateBps = Math.round(cfg.bitrateMbps * 1_000_000);
        }
      } catch { /* Ignore */ }
    }
    // Route VIDEO and AUDIO packets over encrypted UDP + XOR-FEC ONLY after the TV confirms
    // UDP port reachability via encrypted probe, preventing silent black screens behind firewalls.
    if (this.udpTransport && this.udpVerified && (type === MESSAGE.VIDEO || type === MESSAGE.AUDIO)) {
      const isAudio = type === MESSAGE.AUDIO;
      const isKey = !isAudio && (flags & FLAG_KEY_FRAME) !== 0;
      if (!isAudio) {
        // The pacer is behind: drop video (never audio) until the next keyframe instead of building delay.
        if (this.udpTransport.queuedDatagrams > UDP_MAX_QUEUED_DATAGRAMS) {
          this.droppingVideoUntilKeyFrame = true;
          return false;
        }
        if (this.droppingVideoUntilKeyFrame && !isKey) return false;
        if (isKey) this.droppingVideoUntilKeyFrame = false;
      }
      const sentShards = this.udpTransport.sendFrame(payload, timestampUs, isAudio, isKey);
      if (!isAudio && sentShards > 0) this.udpFramesSent += 1;
      return sentShards > 0;
    }
    const buffered = socket.writableLength;
    if (type === MESSAGE.VIDEO) {
      const isKey = (flags & FLAG_KEY_FRAME) !== 0;
      const limit = this.videoQueueLimitBytes();
      if (this.droppingVideoUntilKeyFrame && !isKey) {
        this.status.socketBufferedBytes = buffered;
        return false;
      }
      if (buffered > limit) {
        this.droppingVideoUntilKeyFrame = true;
        if (!this.status.backPressure || this.status.socketBufferedBytes !== buffered) {
          this.update({ ...this.status, backPressure: true, socketBufferedBytes: buffered });
        }
        return false;
      }
      if (isKey) this.droppingVideoUntilKeyFrame = false;
      // Fragment large video frames into 32 KiB slices when the TV supports VIDEO_FRAGMENT so audio/control never stalls behind keyframes.
      if (this.receiverSupportsFragments && payload.byteLength > VIDEO_FRAGMENT_THRESHOLD) {
        const fragCount = Math.ceil(payload.byteLength / VIDEO_FRAGMENT_SLICE);
        let acceptedAll = true;
        for (let i = 0; i < fragCount; i++) {
          const start = i * VIDEO_FRAGMENT_SLICE;
          const end = Math.min(payload.byteLength, start + VIDEO_FRAGMENT_SLICE);
          const slice = new Uint8Array(4 + (end - start));
          slice[0] = (i >> 8) & 0xff;
          slice[1] = i & 0xff;
          slice[2] = (fragCount >> 8) & 0xff;
          slice[3] = fragCount & 0xff;
          slice.set(payload.subarray(start, end), 4);
          if (!socket.write(Buffer.from(this.sendCipher.seal(MESSAGE.VIDEO_FRAGMENT, flags, timestampUs, slice)))) {
            acceptedAll = false;
          }
        }
        const nextBuffered = socket.writableLength;
        if (!acceptedAll && !this.status.backPressure) this.update({ ...this.status, backPressure: true, socketBufferedBytes: nextBuffered });
        else if (acceptedAll && this.status.backPressure && nextBuffered < limit * 0.5) this.update({ ...this.status, backPressure: false, socketBufferedBytes: nextBuffered });
        else this.status.socketBufferedBytes = nextBuffered;
        return acceptedAll;
      }
    }
    const accepted = socket.write(Buffer.from(this.sendCipher.seal(type, flags, timestampUs, payload)));
    const nextBuffered = socket.writableLength;
    const limit = this.videoQueueLimitBytes();
    if (!accepted && !this.status.backPressure) this.update({ ...this.status, backPressure: true, socketBufferedBytes: nextBuffered });
    else if (accepted && this.status.backPressure && nextBuffered < limit * 0.5) this.update({ ...this.status, backPressure: false, socketBufferedBytes: nextBuffered });
    else this.status.socketBufferedBytes = nextBuffered;
    return accepted;
  }

  async disconnect(): Promise<void> {
    this.lastOptions = null;
    this.cancelReconnect();
    this.closeAttempt(true);
    this.update({ ...idleStatus("Disconnected"), epoch: this.epoch });
  }

  private open(options: ConnectOptions): Promise<PairResult> {
    const socket = new net.Socket();
    this.receiveBuffer = new Uint8Array(0);
    this.sendCipher = null;
    this.receiveCipher = null;
    this.pingTracker.clear();
    return new Promise<PairResult>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => attempt.settle(new Error("Connection timed out. Check the TV IP, firewall, and Wi-Fi network.")), HANDSHAKE_TIMEOUT_MS);
      const attempt: Attempt = {
        socket,
        state: "pair-info",
        options,
        mode: null,
        party: null,
        result: null,
        info: null,
        settle: (error, result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          if (error) {
            if (this.attempt === attempt) this.attempt = null;
            socket.destroy();
            reject(error);
          } else resolve(result!);
        },
      };
      this.attempt = attempt;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 5_000);
      socket.on("data", (chunk) => this.handleData(new Uint8Array(chunk), attempt));
      socket.on("error", (error) => {
        if (attempt.state !== "paired") attempt.settle(new Error(error.message || "Connection error"));
      });
      socket.on("close", () => this.handleClose(attempt));
      socket.once("connect", () => {
        if (this.attempt !== attempt) return;
        this.update({ ...this.status, connected: true, message: "Connected; securing the link…" });
        const hello = {
          protocol: PROTOCOL_VERSION,
          senderId: this.trust.senderId,
          senderName: this.senderName,
          features: PROTOCOL_FEATURES,
        };
        socket.write(Buffer.from(encodePacket({ type: MESSAGE.HELLO, flags: 0, timestampUs: 0, payload: json(hello) })));
      });
      socket.connect(options.port, options.host);
    });
  }

  private handleClose(attempt: Attempt): void {
    const wasPaired = attempt.state === "paired";
    if (attempt.state !== "paired") {
      attempt.settle(new Error(attempt.state === "pair-info"
        ? "The TV closed the connection during pairing. If LanCast TV is older than 1.1.0, update it."
        : "The TV closed the connection during pairing."));
    }
    if (this.attempt !== attempt) return;
    this.attempt = null;
    this.stopPing();
    this.stopUdpTransport();
    this.pingTracker.clear();
    this.sendCipher = null;
    this.receiveCipher = null;
    this.senderToReceiverKey = null;
    this.senderToReceiverNonce = null;
    const options = this.lastOptions;
    if (wasPaired && options?.autoReconnect) {
      this.reconnectIndex = 0;
      this.scheduleReconnect(options);
      return;
    }
    if (wasPaired) this.update({ ...idleStatus(this.status.message === "Paired with receiver" ? "Disconnected" : this.status.message), epoch: this.epoch });
  }

  private scheduleReconnect(options: ConnectOptions): void {
    if (this.reconnectIndex >= RECONNECT_DELAYS_MS.length) {
      this.update({ ...idleStatus("Lost the connection to the TV and could not reconnect."), epoch: this.epoch });
      return;
    }
    const delay = RECONNECT_DELAYS_MS[this.reconnectIndex++];
    this.update({
      ...this.status,
      connected: false,
      paired: false,
      reconnecting: true,
      latencyMs: null,
      backPressure: false,
      message: `Connection lost. Reconnecting (attempt ${this.reconnectIndex} of ${RECONNECT_DELAYS_MS.length})…`,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.lastOptions !== options) return;
      this.open(options).catch((error: Error) => {
        if (this.lastOptions !== options) return;
        const permanent = /PIN|trust|rejected|locked/i.test(error.message);
        if (permanent) this.update({ ...idleStatus(error.message), epoch: this.epoch });
        else this.scheduleReconnect(options);
      });
    }, delay);
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectIndex = 0;
  }

  private closeAttempt(sendGoodbye: boolean): void {
    const attempt = this.attempt;
    this.attempt = null;
    this.stopPing();
    this.stopUdpTransport();
    this.pingTracker.clear();
    if (!attempt) return;
    attempt.settle(new Error("Connection cancelled."));
    const socket = attempt.socket;
    try {
      if (sendGoodbye && attempt.state === "paired" && this.sendCipher && !socket.destroyed) {
        socket.write(Buffer.from(this.sendCipher.seal(MESSAGE.DISCONNECT, 0, 0, new Uint8Array())));
      }
    } catch { /* Socket may already be closing. */ }
    this.sendCipher = null;
    this.receiveCipher = null;
    this.senderToReceiverKey = null;
    this.senderToReceiverNonce = null;
    socket.end();
    setTimeout(() => { if (!socket.destroyed) socket.destroy(); }, 300).unref();
  }

  private stopUdpTransport(): void {
    if (this.udpProbeTimer) {
      clearInterval(this.udpProbeTimer);
      this.udpProbeTimer = null;
    }
    this.udpVerified = false;
    this.udpFramesSent = 0;
    this.watchdogStart = null;
    if (!this.udpTransport) return;
    this.udpTransport.stop();
    this.udpTransport = null;
  }

  private handleData(chunk: Uint8Array, attempt: Attempt): void {
    if (this.attempt !== attempt) return;
    try {
      this.receiveBuffer = concatBytes(this.receiveBuffer, chunk);
      const parsed = parsePackets(this.receiveBuffer);
      this.receiveBuffer = parsed.remainder;
      if (this.receiveBuffer.byteLength > MAX_BUFFERED_BYTES) throw new Error("Receiver sent an oversized message buffer.");
      for (const packet of parsed.packets) {
        if (this.attempt !== attempt) return;
        this.handlePacket(packet, attempt);
      }
    } catch (error) {
      const message = (error as Error).message;
      if (attempt.state === "paired") {
        this.update({ ...this.status, message });
        attempt.socket.destroy();
      } else attempt.settle(new Error(message));
    }
  }

  private handlePacket(packet: ParsedPacket, attempt: Attempt): void {
    if (attempt.state !== "paired" && packet.type === MESSAGE.REJECT) {
      const reason = new TextDecoder().decode(packet.payload).slice(0, 300) || "Receiver rejected the connection.";
      if (attempt.mode === "token" && attempt.info) {
        this.trust.forget(attempt.info.receiverId);
        throw new Error("This TV no longer trusts this PC. Enter the PIN shown on the TV to pair again.");
      }
      throw new Error(reason);
    }
    switch (attempt.state) {
      case "pair-info": return this.handlePairInfo(packet, attempt);
      case "pake-reply": return this.handlePakeReply(packet, attempt);
      case "accept": return this.handleAccept(packet, attempt);
      case "paired": return this.handleSecurePacket(packet, attempt);
    }
  }

  private handlePairInfo(packet: ParsedPacket, attempt: Attempt): void {
    if (packet.type !== MESSAGE.PAIR_INFO || packet.flags !== 0) throw new Error("Receiver sent an unexpected pairing message.");
    const value = parseJson(packet.payload);
    const receiverId = typeof value.receiverId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value.receiverId) ? value.receiverId : null;
    if (!receiverId) throw new Error("Receiver sent an invalid identity.");
    const receiverName = typeof value.receiverName === "string" ? value.receiverName.slice(0, 80) : "LanCast TV";
    const codecs = Array.isArray(value.codecs) ? KNOWN_CODECS.filter((codec) => (value.codecs as unknown[]).includes(codec)) : ["h264" as const];
    const audioCodecs = Array.isArray(value.audioCodecs)
      ? KNOWN_AUDIO_CODECS.filter((codec) => (value.audioCodecs as unknown[]).includes(codec))
      : (["pcm_s16le"] as AudioCodecName[]);
    const featureList = Array.isArray(value.features) ? (value.features as unknown[]) : [];
    this.receiverSupportsFragments = featureList.includes("fragments");
    this.receiverSupportsUdp = featureList.includes("udp-media");
    const tvTrustsUs = value.trusted === true;
    const token = this.trust.token(receiverId);
    if (!tvTrustsUs && token) this.trust.forget(receiverId);
    let mode: AuthMode;
    let password: Uint8Array;
    if (tvTrustsUs && token) {
      mode = "token";
      password = token;
    } else if (attempt.options.pin && /^\d{4}$/.test(attempt.options.pin)) {
      mode = "pin";
      password = new TextEncoder().encode(attempt.options.pin);
    } else {
      throw new Error(`Enter the four-digit PIN shown on ${receiverName}.`);
    }
    attempt.info = {
      receiverId,
      receiverName,
      trusted: mode === "token",
      codecs: codecs.length ? codecs : ["h264"],
      audioCodecs: audioCodecs.length ? audioCodecs : ["pcm_s16le"],
    };
    attempt.mode = mode;
    attempt.party = new Spake2Party("sender", mode, password);
    attempt.state = "pake-reply";
    const remember = mode === "pin" && attempt.options.remember !== false;
    this.writeClear(attempt, MESSAGE.PAKE, json({ auth: mode, share: bytesToHex(attempt.party.publicShare), remember }));
    this.update({ ...this.status, message: mode === "token" ? `Reconnecting to trusted TV ${receiverName}…` : `Verifying PIN with ${receiverName}…` });
  }

  private handlePakeReply(packet: ParsedPacket, attempt: Attempt): void {
    if (packet.type !== MESSAGE.PAKE_REPLY || packet.flags !== 0 || !attempt.party || !attempt.info) throw new Error("Receiver sent an unexpected pairing message.");
    const value = parseJson(packet.payload);
    if (typeof value.share !== "string" || value.share.length !== 130) throw new Error("Receiver sent an invalid key share.");
    const result = attempt.party.finish(hexToBytes(value.share), this.trust.senderId, attempt.info.receiverId);
    attempt.result = result;
    this.sendCipher = new PacketCipher(result.keys.senderToReceiverKey, result.keys.senderToReceiverNonce);
    this.receiveCipher = new PacketCipher(result.keys.receiverToSenderKey, result.keys.receiverToSenderNonce);
    this.senderToReceiverKey = new Uint8Array(result.keys.senderToReceiverKey);
    this.senderToReceiverNonce = new Uint8Array(result.keys.senderToReceiverNonce);
    attempt.state = "accept";
    this.writeClear(attempt, MESSAGE.CONFIRM, json({ confirm: bytesToHex(result.confirmSender) }));
  }

  private handleAccept(packet: ParsedPacket, attempt: Attempt): void {
    if (packet.type !== MESSAGE.ACCEPT || packet.flags !== 0 || !this.receiveCipher || !attempt.result || !attempt.info) throw new Error("Receiver sent an unexpected pairing message.");
    let value: Record<string, unknown>;
    try { value = parseJson(this.receiveCipher.open(packet.header, packet.payload)); }
    catch { throw new Error("PIN incorrect, or the connection was tampered with."); }
    if (typeof value.confirm !== "string" || !constantTimeEqual(hexToBytes(value.confirm), attempt.result.confirmReceiver)) {
      throw new Error("The TV could not prove it knows the PIN. Pairing stopped.");
    }
    if (typeof value.trustToken === "string" && /^[0-9a-f]{64}$/.test(value.trustToken)) {
      this.trust.remember(attempt.info.receiverId, attempt.info.receiverName, hexToBytes(value.trustToken));
      attempt.info = { ...attempt.info, trusted: true };
    }
    attempt.state = "paired";
    this.reconnectIndex = 0;
    this.epoch += 1;
    const activeTransport: "udp-fec" | "tcp" = this.udpTransport && this.udpVerified ? "udp-fec" : "tcp";
    this.update({
      connected: true,
      paired: true,
      message: "Paired with receiver",
      latencyMs: null,
      backPressure: false,
      socketBufferedBytes: 0,
      reconnecting: false,
      epoch: this.epoch,
      receiverId: attempt.info.receiverId,
      receiverName: attempt.info.receiverName,
      trusted: attempt.info.trusted,
      codecs: attempt.info.codecs,
      audioCodecs: attempt.info.audioCodecs,
      activeTransport,
      fecRecovered: 0,
    });
    this.startPing();
    attempt.settle(null, { ...attempt.info, transport: activeTransport });
  }

  private handleSecurePacket(packet: ParsedPacket, attempt: Attempt): void {
    if (!this.receiveCipher) throw new Error("Secure channel is not ready.");
    const payload = this.receiveCipher.open(packet.header, packet.payload);
    switch (packet.type) {
      case MESSAGE.ERROR: {
        if (packet.flags !== 0) throw new Error("Receiver sent an invalid error packet.");
        const reason = new TextDecoder().decode(payload).slice(0, 300) || "Receiver reported an error.";
        this.update({ ...this.status, message: reason });
        attempt.socket.destroy();
        return;
      }
      case MESSAGE.PING:
        if (packet.flags !== 0 || payload.byteLength !== 0) throw new Error("Receiver sent an invalid PING packet.");
        this.send(MESSAGE.PONG, packet.flags, packet.timestampUs, new Uint8Array(0));
        return;
      case MESSAGE.PONG: {
        if (payload.byteLength !== 0 || (packet.flags !== 0 && packet.flags !== FLAG_WINDOWS_ORIGIN_PING)) throw new Error("Receiver sent an invalid PONG packet.");
        if (packet.flags === FLAG_WINDOWS_ORIGIN_PING) {
          const latencyMs = this.pingTracker.complete(packet.timestampUs);
          if (latencyMs !== null) {
            this.update({ ...this.status, latencyMs, socketBufferedBytes: attempt.socket.writableLength });
          }
        }
        return;
      }
      case MESSAGE.CONTROL: {
        if (packet.flags !== 0) throw new Error("Receiver sent an invalid control packet.");
        const action = parseJson(payload).action;
        if (typeof action === "string" && (CONTROL_ACTIONS as readonly string[]).includes(action)) this.onControl(action as ControlAction);
        return;
      }
      case MESSAGE.STATS: {
        if (packet.flags !== 0) return;
        const stats = parseJson(payload);
        const decodedFrames = typeof stats.decodedFrames === "number" ? stats.decodedFrames : undefined;
        const tvUdpFrames = typeof stats.udpFrames === "number" ? stats.udpFrames : undefined;
        const tvDroppedFrames = typeof stats.droppedFrames === "number" ? stats.droppedFrames : undefined;
        if (this.udpTransport && this.udpVerified) this.checkUdpWatchdog({ decoded: decodedFrames, udp: tvUdpFrames, dropped: tvDroppedFrames });
        this.update({
          ...this.status,
          socketBufferedBytes: attempt.socket.writableLength,
          tvStats: {
            p95JitterMs: Number(stats.p95JitterMs) || 0,
            decodeMs: Number(stats.decodeMs) || 0,
            videoQueueDepth: Number(stats.videoQueueDepth) || 0,
            audioBufferMs: Number(stats.audioBufferMs) || 0,
            audioUnderruns: Number(stats.audioUnderruns) || 0,
            droppedFrames: Number(stats.droppedFrames) || 0,
            decodedFrames,
            udpFrames: tvUdpFrames,
            videoHealth: (TV_VIDEO_HEALTH as readonly unknown[]).includes(stats.videoHealth)
              ? stats.videoHealth as TvVideoHealth
              : undefined,
          },
        });
        return;
      }
      case MESSAGE.UDP_NEGOTIATE: {
        if (attempt.options.transport === "tcp" || !this.receiverSupportsUdp) return;
        const neg = parseJson(payload);
        // Step 2: TV confirmed it received our encrypted UDP probe on the media port.
        if (neg.udpReady === true && this.udpTransport) {
          if (this.udpProbeTimer) {
            clearInterval(this.udpProbeTimer);
            this.udpProbeTimer = null;
          }
          if (!this.udpVerified) {
            this.udpVerified = true;
            this.udpFramesSent = 0;
            this.watchdogStart = null;
            this.update({ ...this.status, activeTransport: "udp-fec" });
            this.onControl("keyframe");
          }
          return;
        }
        const udpPort = Number(neg.udpPort);
        const fecGroupSize = Number(neg.fecGroupSize) || 4;
        if (
          Number.isInteger(udpPort) &&
          udpPort >= 1024 &&
          udpPort <= 65535 &&
          this.senderToReceiverKey &&
          this.senderToReceiverNonce
        ) {
          this.stopUdpTransport();
          const udp = new UdpMediaTransport({
            remoteHost: attempt.options.host,
            remotePort: udpPort,
            key: this.senderToReceiverKey,
            noncePrefix: this.senderToReceiverNonce,
            fecGroupSize,
          });
          udp.start();
          this.udpTransport = udp;
          this.udpVerified = false;
          // Probe UDP reachability while keeping active media on reliable TCP until TV echoes udpReady.
          let probesRemaining = 5;
          const sendProbeNow = () => {
            if (this.udpTransport !== udp || this.udpVerified || probesRemaining <= 0) {
              if (this.udpProbeTimer) {
                clearInterval(this.udpProbeTimer);
                this.udpProbeTimer = null;
              }
              return;
            }
            probesRemaining -= 1;
            udp.sendProbe();
          };
          sendProbeNow();
          this.udpProbeTimer = setInterval(sendProbeNow, 200);
          this.update({ ...this.status, activeTransport: "tcp" });
        }
        return;
      }
      case MESSAGE.UDP_NACK: {
        if (!this.udpTransport) return;
        const nack = parseJson(payload);
        if (Array.isArray(nack.seqs)) {
          const seqs = nack.seqs.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0);
          if (seqs.length > 0) this.udpTransport.handleNack(seqs);
        }
        return;
      }
      case MESSAGE.HID_INPUT: {
        if (payload.byteLength > 0 && payload.byteLength <= 64) {
          this.onHidPayload(payload);
        }
        return;
      }
      case MESSAGE.DISCONNECT:
        this.update({ ...this.status, message: "The TV ended the session." });
        this.lastOptions = null;
        attempt.socket.end();
        return;
      default:
        throw new Error(`Receiver sent unexpected message type ${packet.type}.`);
    }
  }

  /**
   * Falls back to encrypted TCP when UDP video is not reaching the TV's screen.
   *
   * Every [UDP_WATCHDOG_WINDOW_MS] it compares the video frames sent over UDP with the frames
   * the TV actually used. TVs from 2.0.2 report decoded frames. Older TVs report only frames
   * they discarded (2.0.1), plus assembled UDP frames (later builds), so their use is estimated
   * as frames that arrived minus frames thrown away while waiting for a keyframe. If fewer than
   * a quarter were used, media moves to TCP. A window with almost nothing sent (a paused
   * stream) never counts, and a TV counter that goes backwards (decoder restart) starts over.
   */
  private checkUdpWatchdog(tv: { decoded?: number; udp?: number; dropped?: number }, nowMs = Date.now()): void {
    const sample: WatchdogSample = { atMs: nowMs, sent: this.udpFramesSent, ...tv };
    const start = this.watchdogStart;
    if (!start) {
      this.watchdogStart = sample;
      return;
    }
    const change = (from?: number, to?: number) => (typeof from === "number" && typeof to === "number" ? to - from : undefined);
    const decoded = change(start.decoded, sample.decoded);
    const udp = change(start.udp, sample.udp);
    const dropped = change(start.dropped, sample.dropped);
    if ([decoded, udp, dropped].some((value) => value !== undefined && value < 0)) {
      this.watchdogStart = sample;
      return;
    }
    if (nowMs - start.atMs < UDP_WATCHDOG_WINDOW_MS) return;
    this.watchdogStart = sample;
    const sent = sample.sent - start.sent;
    if (sent < UDP_WATCHDOG_MIN_FRAMES) return;
    const used = decoded ?? (udp ?? sent) - (dropped ?? 0);
    if (used >= sent * UDP_WATCHDOG_MIN_USED_RATIO) return;
    this.stopUdpTransport();
    this.update({ ...this.status, activeTransport: "tcp", message: "Wi-Fi dropped UDP video; switched to TCP" });
    this.onControl("keyframe");
  }

  private writeClear(attempt: Attempt, type: number, payload: Uint8Array): void {
    if (!attempt.socket.destroyed) attempt.socket.write(Buffer.from(encodePacket({ type, flags: 0, timestampUs: 0, payload })));
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (!this.isPaired) return;
      const stamp = this.pingTracker.start();
      this.send(MESSAGE.PING, FLAG_WINDOWS_ORIGIN_PING, stamp, new Uint8Array(0));
    }, 3_000);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private update(status: CastStatus): void {
    this.status = status;
    this.onStatus({ ...status, codecs: [...status.codecs], audioCodecs: [...status.audioCodecs] });
  }
}

function json(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function parseJson(payload: Uint8Array): Record<string, unknown> {
  if (payload.byteLength === 0 || payload.byteLength > 16 * 1024) throw new Error("Receiver sent an invalid message.");
  try {
    const value = JSON.parse(new TextDecoder().decode(payload)) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Fall through. */ }
  throw new Error("Receiver sent an invalid message.");
}

export function isLocalAddress(input: string): boolean {
  const address = input.replace(/^\[|\]$/g, "");
  if (net.isIP(address) === 4) {
    const octets = address.split(".").map(Number);
    const [first, second] = octets;
    return first === 10 || first === 127 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) || (first === 169 && second === 254) ||
      (first === 100 && second >= 64 && second <= 127);
  }
  if (net.isIP(address) === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) return isLocalAddress(normalized.slice(7));
    return normalized === "::1" || normalized.startsWith("fc") || normalized.startsWith("fd") || /^fe[89ab]/.test(normalized);
  }
  return false;
}
