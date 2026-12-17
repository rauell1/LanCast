/**
 * LanCast Protocol v3 — Encrypted UDP Media Framing + XOR Forward Error Correction (FEC).
 *
 * Each video/audio access unit is split into MTU-safe shards (~1160 bytes) and grouped into
 * FEC blocks of `k` data shards + 1 XOR parity shard. Losing any single shard inside a block
 * is recovered instantly on the receiver with zero RTT penalty; losing >=2 shards triggers a
 * selective NACK for only the missing sequence numbers.
 */

export const UDP_MAGIC = 0x4c435533; // "LCU3"
export const UDP_HEADER_SIZE = 28;
export const DEFAULT_UDP_MTU_PAYLOAD = 1160;
export const DEFAULT_FEC_GROUP_SIZE = 4;

export const UDP_FLAG_KEY_FRAME = 1 << 0;
export const UDP_FLAG_AUDIO = 1 << 1;
export const UDP_FLAG_FEC_PARITY = 1 << 2;
export const UDP_FLAG_PROBE = 1 << 3;

export interface UdpMediaShard {
  seq: number;
  frameId: number;
  shardIndex: number;
  shardCount: number;
  fecBlockId: number;
  fecBlockSize: number;
  flags: number;
  timestampUs: number;
  payload: Uint8Array;
}

export interface AssembledMediaFrame {
  frameId: number;
  isAudio: boolean;
  isKeyFrame: boolean;
  timestampUs: number;
  payload: Uint8Array;
  recoveredByFec: boolean;
}

export function encodeUdpShard(shard: UdpMediaShard): Uint8Array {
  const out = new Uint8Array(UDP_HEADER_SIZE + shard.payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, UDP_MAGIC, false);
  view.setUint32(4, shard.seq >>> 0, false);
  view.setUint32(8, shard.frameId >>> 0, false);
  view.setUint16(12, shard.shardIndex & 0xffff, false);
  view.setUint16(14, shard.shardCount & 0xffff, false);
  view.setUint16(16, shard.fecBlockId & 0xffff, false);
  view.setUint8(18, shard.fecBlockSize & 0xff);
  view.setUint8(19, shard.flags & 0xff);
  view.setBigUint64(20, BigInt(Math.max(0, Math.round(shard.timestampUs))), false);
  out.set(shard.payload, UDP_HEADER_SIZE);
  return out;
}

export function decodeUdpShard(datagram: Uint8Array): UdpMediaShard {
  if (datagram.byteLength < UDP_HEADER_SIZE) throw new Error("UDP media shard is truncated");
  const view = new DataView(datagram.buffer, datagram.byteOffset, UDP_HEADER_SIZE);
  if (view.getUint32(0, false) !== UDP_MAGIC) throw new Error("Invalid UDP media shard magic");
  const seq = view.getUint32(4, false);
  const frameId = view.getUint32(8, false);
  const shardIndex = view.getUint16(12, false);
  const shardCount = view.getUint16(14, false);
  const fecBlockId = view.getUint16(16, false);
  const fecBlockSize = view.getUint8(18);
  const flags = view.getUint8(19);
  const timestampUs = Number(view.getBigUint64(20, false));
  return {
    seq,
    frameId,
    shardIndex,
    shardCount,
    fecBlockId,
    fecBlockSize,
    flags,
    timestampUs,
    payload: datagram.slice(UDP_HEADER_SIZE),
  };
}

/**
 * Computes a single XOR parity payload over a slice of data shards.
 * First 2 bytes store the XOR of each shard's byte length so variable-length tail shards
 * are recovered with exact original byte lengths.
 */
export function computeXorParity(shards: readonly Uint8Array[]): Uint8Array {
  let maxLen = 0;
  for (const s of shards) if (s.byteLength > maxLen) maxLen = s.byteLength;
  const parity = new Uint8Array(2 + maxLen);
  let lenXor = 0;
  for (const s of shards) {
    lenXor ^= s.byteLength & 0xffff;
    for (let i = 0; i < s.byteLength; i++) {
      parity[2 + i] ^= s[i];
    }
  }
  parity[0] = (lenXor >> 8) & 0xff;
  parity[1] = lenXor & 0xff;
  return parity;
}

/** Recovers a single missing shard from `presentShards` + `parityPayload`. */
export function recoverShardWithXorParity(
  presentShards: readonly Uint8Array[],
  parityPayload: Uint8Array,
): Uint8Array {
  if (parityPayload.byteLength < 2) throw new Error("Invalid FEC parity payload");
  let lenXor = (parityPayload[0] << 8) | parityPayload[1];
  const body = parityPayload.slice(2);
  for (const s of presentShards) {
    lenXor ^= s.byteLength & 0xffff;
    for (let i = 0; i < s.byteLength && i < body.byteLength; i++) {
      body[i] ^= s[i];
    }
  }
  if (lenXor > body.byteLength) throw new Error("Recovered shard length exceeds parity buffer");
  return body.slice(0, lenXor);
}

/**
 * Splits a video/audio access unit into MTU-sized UDP shards plus XOR-FEC parity shards.
 */
export function packetizeFrameWithFec(options: {
  frameId: number;
  startSeq: number;
  timestampUs: number;
  payload: Uint8Array;
  isAudio: boolean;
  isKeyFrame: boolean;
  mtuPayload?: number;
  fecGroupSize?: number;
}): { shards: UdpMediaShard[]; nextSeq: number } {
  const mtu = Math.max(256, options.mtuPayload ?? DEFAULT_UDP_MTU_PAYLOAD);
  const groupSize = Math.max(2, Math.min(16, options.fecGroupSize ?? DEFAULT_FEC_GROUP_SIZE));
  const shardCount = Math.max(1, Math.ceil(options.payload.byteLength / mtu));
  const baseFlags = (options.isKeyFrame ? UDP_FLAG_KEY_FRAME : 0) | (options.isAudio ? UDP_FLAG_AUDIO : 0);

  const dataShards: UdpMediaShard[] = [];
  let seq = options.startSeq >>> 0;
  for (let i = 0; i < shardCount; i++) {
    const start = i * mtu;
    const end = Math.min(options.payload.byteLength, start + mtu);
    const fecBlockId = Math.floor(i / groupSize);
    const blockStart = fecBlockId * groupSize;
    const fecBlockSize = Math.min(groupSize, shardCount - blockStart);
    dataShards.push({
      seq: seq >>> 0,
      frameId: options.frameId >>> 0,
      shardIndex: i,
      shardCount,
      fecBlockId,
      fecBlockSize,
      flags: baseFlags,
      timestampUs: options.timestampUs,
      payload: options.payload.slice(start, end),
    });
    seq = (seq + 1) >>> 0;
  }

  const output: UdpMediaShard[] = [];
  const totalBlocks = Math.ceil(shardCount / groupSize);
  for (let b = 0; b < totalBlocks; b++) {
    const blockShards = dataShards.slice(b * groupSize, (b + 1) * groupSize);
    output.push(...blockShards);
    if (blockShards.length >= 2) {
      output.push({
        seq: seq >>> 0,
        frameId: options.frameId >>> 0,
        shardIndex: b * groupSize, // starting shard index of this FEC block
        shardCount,
        fecBlockId: b,
        fecBlockSize: blockShards.length,
        flags: baseFlags | UDP_FLAG_FEC_PARITY,
        timestampUs: options.timestampUs,
        payload: computeXorParity(blockShards.map((s) => s.payload)),
      });
      seq = (seq + 1) >>> 0;
    }
  }
  return { shards: output, nextSeq: seq };
}

interface PendingFrame {
  frameId: number;
  shardCount: number;
  isAudio: boolean;
  isKeyFrame: boolean;
  timestampUs: number;
  data: Map<number, Uint8Array>;
  parity: Map<number, { startIndex: number; blockSize: number; payload: Uint8Array }>;
  recoveredByFec: boolean;
  firstSeq: number;
}

/**
 * Receiver-side UDP reorder & FEC recovery buffer.
 * Recovers single-packet losses automatically via XOR parity and reports missing
 * sequence numbers for selective NACK when >=2 shards in a block are lost.
 */
export class FecReorderBuffer {
  private readonly frames = new Map<number, PendingFrame>();
  private readonly completed = new Set<number>();
  private highestSeqSeen = -1;
  private readonly seenSeqs = new Set<number>();

  fecRecoveries = 0;

  constructor(private readonly maxPendingFrames = 16) {}

  ingest(shard: UdpMediaShard): AssembledMediaFrame | null {
    this.seenSeqs.add(shard.seq);
    if (shard.seq > this.highestSeqSeen) this.highestSeqSeen = shard.seq;
    if (this.seenSeqs.size > 4096) {
      const cutoff = this.highestSeqSeen - 2048;
      for (const s of this.seenSeqs) if (s < cutoff) this.seenSeqs.delete(s);
    }

    if (this.completed.has(shard.frameId)) return null;

    let pending = this.frames.get(shard.frameId);
    if (!pending) {
      if (this.frames.size >= this.maxPendingFrames) {
        const oldestKey = this.frames.keys().next().value;
        if (oldestKey !== undefined) this.frames.delete(oldestKey);
      }
      pending = {
        frameId: shard.frameId,
        shardCount: shard.shardCount,
        isAudio: (shard.flags & UDP_FLAG_AUDIO) !== 0,
        isKeyFrame: (shard.flags & UDP_FLAG_KEY_FRAME) !== 0,
        timestampUs: shard.timestampUs,
        data: new Map(),
        parity: new Map(),
        recoveredByFec: false,
        firstSeq: shard.seq,
      };
      this.frames.set(shard.frameId, pending);
    }

    if ((shard.flags & UDP_FLAG_FEC_PARITY) !== 0) {
      pending.parity.set(shard.fecBlockId, {
        startIndex: shard.shardIndex,
        blockSize: shard.fecBlockSize,
        payload: shard.payload,
      });
    } else {
      pending.data.set(shard.shardIndex, shard.payload);
    }

    // Attempt XOR-FEC recovery for any block missing exactly 1 data shard.
    for (const [, block] of pending.parity) {
      let missingIndex = -1;
      let missingCount = 0;
      const present: Uint8Array[] = [];
      for (let i = 0; i < block.blockSize; i++) {
        const idx = block.startIndex + i;
        const found = pending.data.get(idx);
        if (found) present.push(found);
        else {
          missingIndex = idx;
          missingCount += 1;
        }
      }
      if (missingCount === 1 && missingIndex >= 0) {
        try {
          const recovered = recoverShardWithXorParity(present, block.payload);
          pending.data.set(missingIndex, recovered);
          pending.recoveredByFec = true;
          this.fecRecoveries += 1;
        } catch { /* Corrupt parity; wait for NACK retransmit */ }
      }
    }

    if (pending.data.size === pending.shardCount) {
      let totalBytes = 0;
      for (let i = 0; i < pending.shardCount; i++) {
        const part = pending.data.get(i);
        if (!part) return null;
        totalBytes += part.byteLength;
      }
      const assembled = new Uint8Array(totalBytes);
      let offset = 0;
      for (let i = 0; i < pending.shardCount; i++) {
        const part = pending.data.get(i)!;
        assembled.set(part, offset);
        offset += part.byteLength;
      }
      this.frames.delete(shard.frameId);
      this.completed.add(shard.frameId);
      if (this.completed.size > 128) {
        const firstDone = this.completed.values().next().value;
        if (firstDone !== undefined) this.completed.delete(firstDone);
      }
      return {
        frameId: pending.frameId,
        isAudio: pending.isAudio,
        isKeyFrame: pending.isKeyFrame,
        timestampUs: pending.timestampUs,
        payload: assembled,
        recoveredByFec: pending.recoveredByFec,
      };
    }

    return null;
  }

  /** Returns missing sequence numbers inside the recent window for selective NACK. */
  missingSequences(lookback = 32): number[] {
    if (this.highestSeqSeen < 1) return [];
    const start = Math.max(0, this.highestSeqSeen - lookback);
    const missing: number[] = [];
    for (let s = start; s < this.highestSeqSeen; s++) {
      if (!this.seenSeqs.has(s)) missing.push(s);
    }
    return missing;
  }
}
