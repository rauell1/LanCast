import { afterEach, it as test } from "vitest";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import { randomBytes } from "node:crypto";
import { CastSession } from "../electron/castSession";
import type { TrustStore } from "../electron/trustStore";
import { UdpMediaTransport } from "../electron/udpTransport";
import { packetizeFrameWithFec } from "../shared/udpFec";
import type { CastStatus } from "../src/types";

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

test("a large keyframe is paced out in order instead of one burst", async () => {
  const receiver = dgram.createSocket("udp4");
  cleanups.push(() => receiver.close());
  const seqs: number[] = [];
  receiver.on("message", (datagram) => seqs.push(datagram.readUInt32BE(4)));
  await new Promise<void>((resolve) => receiver.bind(0, "127.0.0.1", resolve));
  try { receiver.setRecvBufferSize(2 * 1024 * 1024); } catch { /* OS limit */ }
  const transport = new UdpMediaTransport({
    remoteHost: "127.0.0.1",
    remotePort: receiver.address().port,
    key: randomBytes(32),
    noncePrefix: randomBytes(4),
  });
  transport.start();
  cleanups.push(() => transport.stop());

  const shards = transport.sendFrame(randomBytes(250_000), 1_000, false, true);
  // Only the first burst leaves immediately; the rest waits for the pacer.
  assert.ok(transport.queuedDatagrams > 0 && transport.queuedDatagrams < shards);
  const deadline = Date.now() + 3_000;
  while (seqs.length < shards && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
  assert.equal(seqs.length, shards);
  assert.equal(transport.queuedDatagrams, 0);
  // Same order as one unpaced burst would have used (parity shards follow their block).
  const expected = packetizeFrameWithFec({ frameId: 1, startSeq: 1, timestampUs: 1_000, payload: new Uint8Array(250_000), isAudio: false, isKeyFrame: true })
    .shards.map((shard) => shard.seq);
  assert.deepEqual(seqs, expected);
});

function watchdogSession() {
  const statuses: CastStatus[] = [];
  const controls: string[] = [];
  const trust = { senderId: "test-sender-0001", token: () => null } as unknown as TrustStore;
  const session = new CastSession((s) => statuses.push(s), trust, (action) => controls.push(action), "Test PC");
  const internals = session as unknown as {
    udpTransport: { stop(): void } | null;
    udpVerified: boolean;
    udpFramesSent: number;
    udpStallStartMs: number;
    checkUdpWatchdog(decoded: number | undefined, udp: number | undefined): void;
  };
  internals.udpTransport = { stop: () => undefined };
  internals.udpVerified = true;
  return { internals, statuses, controls };
}

test("UDP falls back to TCP when the TV receives frames but decodes none", () => {
  const { internals, statuses, controls } = watchdogSession();
  internals.udpFramesSent = 30;
  // The TV keeps assembling small UDP frames but never decodes one (every keyframe was lost).
  internals.checkUdpWatchdog(0, 10);
  internals.checkUdpWatchdog(0, 20);
  assert.equal(internals.udpTransport !== null, true);
  internals.udpStallStartMs = Date.now() - 3_500;
  internals.udpFramesSent = 80;
  internals.checkUdpWatchdog(0, 40);
  assert.equal(internals.udpTransport, null);
  assert.equal(statuses.at(-1)?.activeTransport, "tcp");
  assert.deepEqual(controls, ["keyframe"]);
});

test("UDP stays on while the TV keeps decoding, and a paused stream never trips the watchdog", () => {
  const { internals, controls } = watchdogSession();
  internals.udpFramesSent = 30;
  internals.checkUdpWatchdog(5, 5);
  internals.checkUdpWatchdog(5, 5);
  // Paused: nothing new decoded, but nothing new sent either.
  internals.udpStallStartMs = Date.now() - 10_000;
  internals.checkUdpWatchdog(5, 5);
  assert.notEqual(internals.udpTransport, null);
  // Streaming again and decoding: progress resets the stall clock.
  internals.udpFramesSent = 200;
  internals.checkUdpWatchdog(60, 60);
  assert.equal(internals.udpStallStartMs, 0);
  assert.notEqual(internals.udpTransport, null);
  assert.deepEqual(controls, []);
});

test("older TVs that report only assembled UDP frames still get the watchdog", () => {
  const { internals, controls } = watchdogSession();
  internals.udpFramesSent = 30;
  internals.checkUdpWatchdog(undefined, 12);
  internals.checkUdpWatchdog(undefined, 12);
  internals.udpStallStartMs = Date.now() - 3_500;
  internals.udpFramesSent = 90;
  internals.checkUdpWatchdog(undefined, 12);
  assert.equal(internals.udpTransport, null);
  assert.deepEqual(controls, ["keyframe"]);
});
