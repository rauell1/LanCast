import { it as test } from "vitest";
import assert from "node:assert/strict";
import {
  FecReorderBuffer,
  UDP_FLAG_FEC_PARITY,
  computeXorParity,
  decodeUdpShard,
  encodeUdpShard,
  packetizeFrameWithFec,
  recoverShardWithXorParity,
} from "../shared/udpFec";

test("encodeUdpShard and decodeUdpShard round-trip header and payload", () => {
  const payload = new Uint8Array([10, 20, 30, 40, 255]);
  const wire = encodeUdpShard({
    seq: 42,
    frameId: 7,
    shardIndex: 2,
    shardCount: 5,
    fecBlockId: 0,
    fecBlockSize: 4,
    flags: 1,
    timestampUs: 1_234_567_890,
    payload,
  });
  const decoded = decodeUdpShard(wire);
  assert.equal(decoded.seq, 42);
  assert.equal(decoded.frameId, 7);
  assert.equal(decoded.shardIndex, 2);
  assert.equal(decoded.shardCount, 5);
  assert.equal(decoded.fecBlockId, 0);
  assert.equal(decoded.fecBlockSize, 4);
  assert.equal(decoded.flags, 1);
  assert.equal(decoded.timestampUs, 1_234_567_890);
  assert.deepEqual(decoded.payload, payload);
});

test("XOR-FEC recovers any single dropped shard including a shorter tail shard", () => {
  const s0 = new Uint8Array(400).fill(0x11);
  const s1 = new Uint8Array(400).fill(0x22);
  const s2 = new Uint8Array(400).fill(0x33);
  const s3 = new Uint8Array(137);
  for (let i = 0; i < s3.length; i++) s3[i] = (i * 19 + 5) & 0xff;

  const parity = computeXorParity([s0, s1, s2, s3]);
  const recoveredTail = recoverShardWithXorParity([s0, s1, s2], parity);
  assert.deepEqual(recoveredTail, s3);

  const recoveredMiddle = recoverShardWithXorParity([s0, s2, s3], parity);
  assert.deepEqual(recoveredMiddle, s1);
});

test("FecReorderBuffer recovers single-shard loss with zero retransmits", () => {
  const frame = new Uint8Array(3900);
  for (let i = 0; i < frame.length; i++) frame[i] = (i * 31 + 7) & 0xff;

  const { shards } = packetizeFrameWithFec({
    frameId: 100,
    startSeq: 0,
    timestampUs: 900_000,
    payload: frame,
    isAudio: false,
    isKeyFrame: true,
    mtuPayload: 1000,
    fecGroupSize: 4,
  });

  // Should have 4 data shards + 1 XOR parity shard = 5 shards.
  assert.equal(shards.length, 5);
  assert.ok((shards[4].flags & UDP_FLAG_FEC_PARITY) !== 0);

  // Drop shard index 1 (second data shard) and feed remaining wire-encoded shards.
  const reorder = new FecReorderBuffer();
  let assembled = null;
  for (let i = 0; i < shards.length; i++) {
    if (i === 1) continue;
    const wire = encodeUdpShard(shards[i]);
    const res = reorder.ingest(decodeUdpShard(wire));
    if (res) assembled = res;
  }

  assert.ok(assembled !== null);
  assert.equal(assembled.frameId, 100);
  assert.equal(assembled.isKeyFrame, true);
  assert.equal(assembled.recoveredByFec, true);
  assert.equal(reorder.fecRecoveries, 1);
  assert.deepEqual(assembled.payload, frame);
});

test("FecReorderBuffer reports missing sequences for selective NACK when 2 shards are dropped", () => {
  const frame = new Uint8Array(3600).fill(0x5a);
  const { shards } = packetizeFrameWithFec({
    frameId: 201,
    startSeq: 10,
    timestampUs: 500_000,
    payload: frame,
    isAudio: false,
    isKeyFrame: false,
    mtuPayload: 1000,
    fecGroupSize: 4,
  });

  const reorder = new FecReorderBuffer();
  let assembled = null;
  for (let i = 0; i < shards.length; i++) {
    if (i === 1 || i === 2) continue; // Drop 2 shards so XOR-FEC cannot recover alone
    const res = reorder.ingest(shards[i]);
    if (res) assembled = res;
  }

  assert.equal(assembled, null);
  const missing = reorder.missingSequences(16);
  assert.ok(missing.includes(shards[1].seq));
  assert.ok(missing.includes(shards[2].seq));
});
