import dgram, { type Socket } from "node:dgram";
import { createCipheriv, createDecipheriv } from "node:crypto";
import {
  DEFAULT_FEC_GROUP_SIZE,
  DEFAULT_UDP_MTU_PAYLOAD,
  decodeUdpShard,
  encodeUdpShard,
  packetizeFrameWithFec,
  UDP_FLAG_PROBE,
  type UdpMediaShard,
} from "../shared/udpFec";
import { concatBytes } from "../shared/protocol";

const TAG_LENGTH = 16;
const RETRANSMIT_HISTORY_SIZE = 2048;
const PROBE_PAYLOAD = new TextEncoder().encode("LC_PROBE");
/**
 * Datagrams sent back to back before yielding about a millisecond. A large keyframe sent in one
 * burst overflows Wi-Fi access point queues and loses long runs of packets that XOR-FEC cannot
 * repair; spreading it out (about 35 MB/s, so a 250 KB keyframe takes about 7 ms) avoids that.
 */
const PACING_BURST_DATAGRAMS = 32;

export interface UdpTransportOptions {
  remoteHost: string;
  remotePort: number;
  key: Uint8Array;
  noncePrefix: Uint8Array;
  fecGroupSize?: number;
  mtuPayload?: number;
}

/**
 * Protocol v3 encrypted UDP media transport.
 * Seals each MTU shard + XOR-FEC parity shard independently with AES-256-GCM
 * using nonce = [4-byte direction prefix (XOR 0x55 for UDP domain separation) || 8-byte seq],
 * keeping a ring buffer of recent sealed datagrams to answer selective UDP_NACK requests.
 */
export class UdpMediaTransport {
  private socket: Socket | null = null;
  private frameId = 1;
  private nextSeq = 1;
  private readonly history = new Map<number, Buffer>();
  private readonly udpNoncePrefix: Uint8Array;
  private readonly sendQueue: Buffer[] = [];
  private pacingTimer: NodeJS.Timeout | null = null;
  fecPacketsSent = 0;
  retransmitsSent = 0;

  constructor(private readonly options: UdpTransportOptions) {
    if (options.key.byteLength !== 32 || options.noncePrefix.byteLength !== 4) {
      throw new RangeError("Invalid UDP cipher parameters");
    }
    // Domain-separate UDP nonces from TCP counter nonces derived from the same SPAKE2 session.
    this.udpNoncePrefix = Uint8Array.from(options.noncePrefix, (b) => b ^ 0x55);
  }

  start(): void {
    if (this.socket) return;
    const sock = dgram.createSocket("udp4");
    sock.on("error", () => { /* Handled via TCP fallback */ });
    sock.bind(0, () => {
      try { sock.setSendBufferSize(2 * 1024 * 1024); } catch { /* OS limit */ }
    });
    this.socket = sock;
  }

  stop(): void {
    if (!this.socket) return;
    if (this.pacingTimer) clearTimeout(this.pacingTimer);
    this.pacingTimer = null;
    this.sendQueue.length = 0;
    try { this.socket.close(); } catch { /* Ignore */ }
    this.socket = null;
    this.history.clear();
  }

  /** Sends a tiny encrypted UDP probe shard so the TV can confirm UDP port reachability before media switches off TCP. */
  sendProbe(): boolean {
    if (!this.socket) return false;
    const seq = this.nextSeq >>> 0;
    this.nextSeq = (this.nextSeq + 1) >>> 0;
    const sealed = this.sealShard({
      seq,
      frameId: 0,
      shardIndex: 0,
      shardCount: 1,
      fecBlockId: 0,
      fecBlockSize: 1,
      flags: UDP_FLAG_PROBE,
      timestampUs: 0,
      payload: PROBE_PAYLOAD,
    });
    this.socket.send(Buffer.from(sealed), this.options.remotePort, this.options.remoteHost);
    return true;
  }

  sendFrame(payload: Uint8Array, timestampUs: number, isAudio: boolean, isKeyFrame: boolean): number {
    if (!this.socket) return 0;
    const { shards, nextSeq } = packetizeFrameWithFec({
      frameId: this.frameId++,
      startSeq: this.nextSeq,
      timestampUs,
      payload,
      isAudio,
      isKeyFrame,
      mtuPayload: this.options.mtuPayload ?? DEFAULT_UDP_MTU_PAYLOAD,
      fecGroupSize: this.options.fecGroupSize ?? DEFAULT_FEC_GROUP_SIZE,
    });
    this.nextSeq = nextSeq;
    for (const shard of shards) {
      const sealed = this.sealShard(shard);
      const buf = Buffer.from(sealed);
      this.history.set(shard.seq, buf);
      if (this.history.size > RETRANSMIT_HISTORY_SIZE) {
        const oldest = this.history.keys().next().value;
        if (oldest !== undefined) this.history.delete(oldest);
      }
      if ((shard.flags & 4) !== 0) this.fecPacketsSent += 1;
      this.sendQueue.push(buf);
    }
    this.flushQueue();
    return shards.length;
  }

  /** Datagrams waiting for the pacer. */
  get queuedDatagrams(): number { return this.sendQueue.length; }

  /** Sends up to one pacing burst now and schedules the rest, preserving datagram order. */
  private flushQueue(): void {
    if (this.pacingTimer || !this.socket) return;
    let sent = 0;
    while (this.sendQueue.length > 0 && sent < PACING_BURST_DATAGRAMS) {
      this.socket.send(this.sendQueue.shift()!, this.options.remotePort, this.options.remoteHost);
      sent += 1;
    }
    if (this.sendQueue.length > 0) {
      this.pacingTimer = setTimeout(() => {
        this.pacingTimer = null;
        this.flushQueue();
      }, 1);
    }
  }

  /** Retransmits specific missing sequence numbers requested via UDP_NACK. */
  handleNack(missingSeqs: readonly number[]): number {
    if (!this.socket) return 0;
    let resent = 0;
    for (const seq of missingSeqs.slice(0, 32)) {
      const cached = this.history.get(seq);
      if (cached) {
        this.socket.send(cached, this.options.remotePort, this.options.remoteHost);
        resent += 1;
        this.retransmitsSent += 1;
      }
    }
    return resent;
  }

  sealShard(shard: UdpMediaShard): Uint8Array {
    const plain = encodeUdpShard(shard);
    const aad = plain.subarray(0, 28);
    const body = plain.subarray(28);
    const nonce = this.nonceForSeq(shard.seq);
    const cipher = createCipheriv("aes-256-gcm", this.options.key, nonce, { authTagLength: TAG_LENGTH });
    cipher.setAAD(aad);
    return concatBytes(aad, cipher.update(body), cipher.final(), cipher.getAuthTag());
  }

  openShard(datagram: Uint8Array): UdpMediaShard {
    if (datagram.byteLength < 28 + TAG_LENGTH) throw new Error("Encrypted UDP shard is truncated");
    const aad = datagram.subarray(0, 28);
    const seq = new DataView(aad.buffer, aad.byteOffset, 28).getUint32(4, false);
    const nonce = this.nonceForSeq(seq);
    const decipher = createDecipheriv("aes-256-gcm", this.options.key, nonce, { authTagLength: TAG_LENGTH });
    decipher.setAAD(aad);
    decipher.setAuthTag(datagram.subarray(datagram.byteLength - TAG_LENGTH));
    const plainBody = concatBytes(
      decipher.update(datagram.subarray(28, datagram.byteLength - TAG_LENGTH)),
      decipher.final(),
    );
    return decodeUdpShard(concatBytes(aad, plainBody));
  }

  private nonceForSeq(seq: number): Uint8Array {
    const nonce = new Uint8Array(12);
    nonce.set(this.udpNoncePrefix, 0);
    new DataView(nonce.buffer).setBigUint64(4, BigInt(seq >>> 0), false);
    return nonce;
  }
}
