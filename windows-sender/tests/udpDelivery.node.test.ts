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

type TvStats = { decoded?: number; udp?: number; dropped?: number };

function watchdogSession() {
  const statuses: CastStatus[] = [];
  const controls: string[] = [];
  const trust = { senderId: "test-sender-0001", token: () => null } as unknown as TrustStore;
  const session = new CastSession((s) => statuses.push(s), trust, (action) => controls.push(action), "Test PC");
  const internals = session as unknown as {
    udpTransport: { stop(): void } | null;
    udpVerified: boolean;
    udpFramesSent: number;
    checkUdpWatchdog(tv: TvStats, nowMs?: number): void;
  };
  internals.udpTransport = { stop: () => undefined };
  internals.udpVerified = true;
  /** Simulates STATS every 500 ms; `sentPerSample` frames go out over UDP between samples. */
  let clockMs = 1_000_000;
  const run = (seconds: number, sentPerSample: number, tvAt: (sample: number) => TvStats) => {
    for (let sample = 0; sample < seconds * 2; sample++) {
      internals.checkUdpWatchdog(tvAt(sample), clockMs);
      internals.udpFramesSent += sentPerSample;
      clockMs += 500;
    }
  };
  return { internals, statuses, controls, run };
}

test("UDP falls back to TCP when the TV receives frames but decodes none", () => {
  const { internals, statuses, controls, run } = watchdogSession();
  // 60 fps: small frames keep arriving, but every keyframe is lost so nothing is decoded.
  run(4, 30, (n) => ({ decoded: 0, udp: n * 30, dropped: n * 30 }));
  assert.equal(internals.udpTransport, null);
  assert.equal(statuses.at(-1)?.activeTransport, "tcp");
  assert.deepEqual(controls, ["keyframe"]);
});

test("an occasional keyframe getting through does not keep a mostly black stream on UDP", () => {
  const { internals, controls, run } = watchdogSession();
  // One frame decoded per second out of 60 sent.
  run(4, 30, (n) => ({ decoded: Math.floor(n / 2), udp: n * 30, dropped: n * 29 }));
  assert.equal(internals.udpTransport, null);
  assert.deepEqual(controls, ["keyframe"]);
});

test("UDP stays on while the TV keeps decoding, and a paused stream never trips the watchdog", () => {
  const { internals, controls, run } = watchdogSession();
  run(6, 30, (n) => ({ decoded: n * 28, udp: n * 30, dropped: 0 }));
  // Paused: the last frames sent are decoded, then nothing is sent or decoded.
  run(10, 0, () => ({ decoded: 12 * 28, udp: 360, dropped: 0 }));
  assert.notEqual(internals.udpTransport, null);
  assert.deepEqual(controls, []);
});

test("a TV decoder restart (counters going back to zero) is not mistaken for a stall", () => {
  const { internals, controls, run } = watchdogSession();
  run(6, 30, (n) => ({ decoded: n < 5 ? 1_000 + n * 30 : (n - 5) * 30, udp: n * 30, dropped: 0 }));
  assert.notEqual(internals.udpTransport, null);
  assert.deepEqual(controls, []);
});

test("a 2.0.1 TV that reports only dropped frames still gets the fallback", () => {
  const { internals, controls, run } = watchdogSession();
  run(4, 30, (n) => ({ dropped: n * 30 }));
  assert.equal(internals.udpTransport, null);
  assert.deepEqual(controls, ["keyframe"]);
});

test("a TV that reports assembled UDP frames but not decoding still gets the fallback", () => {
  const { internals, controls, run } = watchdogSession();
  run(4, 30, (n) => ({ udp: n * 30, dropped: n * 30 }));
  assert.equal(internals.udpTransport, null);
  assert.deepEqual(controls, ["keyframe"]);
});

test("a 2.0.1 TV that is showing the stream stays on UDP", () => {
  const { internals, controls, run } = watchdogSession();
  run(8, 30, () => ({ dropped: 3 }));
  assert.notEqual(internals.udpTransport, null);
  assert.deepEqual(controls, []);
});
