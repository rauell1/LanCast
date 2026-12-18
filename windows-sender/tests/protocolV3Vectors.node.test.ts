import { it as test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeUdpShard, encodeUdpShard, FecReorderBuffer, packetizeFrameWithFec } from "../shared/udpFec";
import { decodeHidEvent, encodeHidEvent } from "../shared/hidInput";
import { buildPairingUri, buildWolMagicPacket, generateQrMatrix } from "../shared/qrPairing";
import { matchAutoProfile } from "../shared/autoProfiles";
import { HidInputRouter } from "../electron/hidInjector";
import { LanWebReceiverServer } from "../electron/lanWebReceiverServer";
import { listAudioAppTargets, probeNativeCaptureCapabilities } from "../electron/nativeCaptureBackend";
import { UdpMediaTransport } from "../electron/udpTransport";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const fromHex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));

test("shared protocol/test-vectors-v3.json matches TypeScript encoders byte-for-byte", () => {
  const vectorPath = [
    path.resolve(process.cwd(), "protocol/test-vectors-v3.json"),
    path.resolve(process.cwd(), "../protocol/test-vectors-v3.json"),
  ].find((candidate) => fs.existsSync(candidate));
  assert.ok(vectorPath, "protocol/test-vectors-v3.json not found");
  const vectors = JSON.parse(fs.readFileSync(vectorPath, "utf8"));
  assert.equal(vectors.version, 3);

  const shard = encodeUdpShard({
    seq: vectors.udpShard.seq,
    frameId: vectors.udpShard.frameId,
    shardIndex: vectors.udpShard.shardIndex,
    shardCount: vectors.udpShard.shardCount,
    fecBlockId: vectors.udpShard.fecBlockId,
    fecBlockSize: vectors.udpShard.fecBlockSize,
    flags: vectors.udpShard.flags,
    timestampUs: vectors.udpShard.timestampUs,
    payload: fromHex(vectors.udpShard.payloadHex),
  });
  assert.equal(hex(shard), vectors.udpShard.encodedHex);
  const decodedShard = decodeUdpShard(shard);
  assert.equal(decodedShard.frameId, vectors.udpShard.frameId);

  const fecFrame = fromHex(vectors.fecParity.frameHex);
  const { shards } = packetizeFrameWithFec({
    frameId: 9,
    startSeq: 100,
    timestampUs: 500_000,
    payload: fecFrame,
    isAudio: false,
    isKeyFrame: true,
    mtuPayload: vectors.fecParity.mtuPayload,
    fecGroupSize: vectors.fecParity.fecGroupSize,
  });
  assert.equal(hex(shards[shards.length - 1].payload), vectors.fecParity.parityPayloadHex);

  const gp = decodeHidEvent(fromHex(vectors.hidEvents.gamepadHex));
  assert.equal(gp.kind, "gamepad");
  assert.equal(gp.buttonsMask, 0x0015);
  const ms = decodeHidEvent(fromHex(vectors.hidEvents.mouseHex));
  assert.equal(ms.kind, "mouse");
  assert.equal(ms.dx, 14);
  const ky = decodeHidEvent(fromHex(vectors.hidEvents.keyHex));
  assert.equal(ky.kind, "key");
  assert.equal(ky.code, "KeyA");

  const uri = buildPairingUri({
    host: vectors.qrPairing.host,
    port: vectors.qrPairing.port,
    udpPort: vectors.qrPairing.udpPort,
    pin: vectors.qrPairing.pin,
    name: vectors.qrPairing.name,
  });
  assert.equal(uri, vectors.qrPairing.uri);
  const matrix = generateQrMatrix(uri);
  assert.equal(matrix.length, vectors.qrPairing.matrixSize);
  assert.equal(matrix[0].map((v) => (v ? "1" : "0")).join(""), vectors.qrPairing.matrixRow0);
  assert.equal(matrix[12].map((v) => (v ? "1" : "0")).join(""), vectors.qrPairing.matrixRow12);

  assert.equal(hex(buildWolMagicPacket(vectors.wakeOnLan.mac)), vectors.wakeOnLan.packetHex);
});

test("LanWebReceiverServer serves Phone Remote, enforces token auth, and routes HID/control/clipboard", async () => {
  const hidRouter = new HidInputRouter();
  hidRouter.setEnabled(true);
  const actions: string[] = [];
  const clips: string[] = [];

  const server = new LanWebReceiverServer({
    onHidPacket: (payload) => { hidRouter.ingestPacket(payload); },
    onControl: (action) => { actions.push(action); },
    onClipboard: (text) => { clips.push(text); },
    getStatusSnapshot: () => ({ paired: true, receiverName: "Living Room TV", latencyMs: 3.4 }),
  });

  const state = await server.start(0);
  try {
    assert.equal(state.running, true);
    assert.ok(state.port > 0);
    const base = `http://127.0.0.1:${state.port}`;

    // The page embeds the token, so it is only served to someone who already has it.
    assert.equal((await fetch(`${base}/remote`)).status, 401);
    const pageRes = await fetch(`${base}/remote?token=${encodeURIComponent(state.accessToken)}`);
    assert.equal(pageRes.status, 200);
    const html = await pageRes.text();
    assert.match(html, /LanCast Phone Remote/);

    const unauth = await fetch(`${base}/api/status`);
    assert.equal(unauth.status, 401);

    const statusRes = await fetch(`${base}/api/status`, {
      headers: { "X-LanCast-Token": state.accessToken },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json() as { receiverName: string };
    assert.equal(statusJson.receiverName, "Living Room TV");

    const hidRes = await fetch(`${base}/api/hid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-LanCast-Token": state.accessToken },
      body: JSON.stringify({ kind: "gamepad", padIndex: 0, buttonsMask: 3, lx: 0.75, ly: -0.5, rx: 0, ry: 0, lt: 0, rt: 1 }),
    });
    assert.equal(hidRes.status, 200);
    const pads = hidRouter.getActiveGamepads();
    assert.equal(pads.length, 1);
    assert.equal(pads[0].buttonsMask, 3);
    assert.ok(pads[0].lx > 0.7);

    const ctrlRes = await fetch(`${base}/api/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-LanCast-Token": state.accessToken },
      body: JSON.stringify({ action: "mute-toggle" }),
    });
    assert.equal(ctrlRes.status, 200);
    assert.deepEqual(actions, ["mute-toggle"]);

    const clipRes = await fetch(`${base}/api/clipboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-LanCast-Token": state.accessToken },
      body: JSON.stringify({ text: "https://example.local/demo" }),
    });
    assert.equal(clipRes.status, 200);
    assert.deepEqual(clips, ["https://example.local/demo"]);
  } finally {
    await server.stop();
  }
});

test("matchAutoProfile classifies Gaming, Cinema, and Office/Virtual Display", () => {
  const game = matchAutoProfile({ name: "Steam — Cyberpunk 2077", kind: "window" }, true);
  assert.equal(game?.id, "gaming");
  assert.equal(game?.patch.fps, 120);
  assert.equal(game?.patch.transport, "udp-fec");

  const cinema4k = matchAutoProfile({ name: "Media Player — 4K HDR Demo", kind: "window" }, true);
  assert.equal(cinema4k?.id, "cinema");
  assert.equal(cinema4k?.patch.resolution, 2160);
  // HDR10 and surround are not built yet, so no profile may switch them on.
  assert.equal(cinema4k?.patch.hdrMode, "sdr");
  assert.equal(cinema4k?.patch.audioChannels, 2);

  const office = matchAutoProfile({ name: "Extended Wireless TV", kind: "screen", isVirtualDisplay: true }, false);
  assert.equal(office?.id, "office");
  assert.equal(office?.patch.fps, 30);
});

test("probeNativeCaptureCapabilities reports only the backends LanCast really uses", async () => {
  for (const platform of ["darwin", "linux"] as const) {
    const caps = await probeNativeCaptureCapabilities(platform);
    assert.equal(caps.videoBackend, "Electron desktop capture + WebCodecs");
    assert.equal(caps.audioBackend, "System audio loopback (all apps)");
    assert.equal(caps.perAppAudioSupported, false);
    assert.equal(caps.virtualDisplayDriver.installed, false);
    assert.equal(caps.gamepadBackend.installed, false);
  }

  assert.deepEqual(listAudioAppTargets().map((target) => target.id), ["system"]);
});

test("UDP + XOR-FEC encrypted soak test survives jitter, single-shard loss, and NACK burst recovery", () => {
  const key = new Uint8Array(32).fill(0x42);
  const noncePrefix = new Uint8Array([0x10, 0x20, 0x30, 0x40]);
  const transport = new UdpMediaTransport({
    remoteHost: "127.0.0.1",
    remotePort: 8990,
    key,
    noncePrefix,
    fecGroupSize: 4,
    mtuPayload: 256,
  });
  const reorder = new FecReorderBuffer();

  let seq = 1;
  let recoveredFrames = 0;
  let nackEvents = 0;
  const totalFrames = 120;

  for (let frameId = 1; frameId <= totalFrames; frameId++) {
    const isAudio = frameId % 5 === 0;
    const payload = new Uint8Array(isAudio ? 320 : 900);
    for (let i = 0; i < payload.length; i++) payload[i] = (frameId * 13 + i) & 0xff;

    const { shards, nextSeq } = packetizeFrameWithFec({
      frameId,
      startSeq: seq,
      timestampUs: frameId * 16_667,
      payload,
      isAudio,
      isKeyFrame: frameId % 30 === 1,
      mtuPayload: 256,
      fecGroupSize: 4,
    });
    seq = nextSeq;

    // Seal all shards with AES-256-GCM just like live UDP wire traffic.
    const wireShards = shards.map((s) => ({ seq: s.seq, bytes: transport.sealShard(s) }));

    // Simulate out-of-order Wi-Fi jitter (swap first two shards on odd frames)
    // and deterministic single-shard loss on every 3rd frame + 2-shard burst loss on frame 40.
    const droppedForNack: Uint8Array[] = [];
    const delivered: Uint8Array[] = [];

    for (let idx = 0; idx < wireShards.length; idx++) {
      if (frameId === 40 && (idx === 0 || idx === 1)) {
        droppedForNack.push(wireShards[idx].bytes);
        continue;
      }
      if (frameId !== 40 && frameId % 3 === 0 && idx === 1 && wireShards.length >= 4) {
        continue; // Single shard dropped -> must recover via XOR-FEC with 0 retransmits!
      }
      delivered.push(wireShards[idx].bytes);
    }

    if (frameId % 2 === 1 && delivered.length >= 2) {
      [delivered[0], delivered[1]] = [delivered[1], delivered[0]];
    }

    let assembled: Uint8Array | null = null;
    for (const datagram of delivered) {
      const opened = transport.openShard(datagram);
      const completed = reorder.ingest(opened);
      if (completed) assembled = completed.payload;
    }

    // If burst loss happened (frame 40), verify selective NACK detects missing sequences and retransmission completes it.
    if (!assembled && droppedForNack.length > 0) {
      const missing = reorder.missingSequences(32);
      if (missing.length > 0) nackEvents += 1;
      for (const retransmitted of droppedForNack) {
        const opened = transport.openShard(retransmitted);
        const completed = reorder.ingest(opened);
        if (completed) assembled = completed.payload;
      }
    }

    assert.ok(assembled, `Frame ${frameId} should be completely reconstructed`);
    assert.deepEqual(assembled, payload);
    recoveredFrames += 1;
  }

  assert.equal(recoveredFrames, totalFrames);
  assert.ok(reorder.fecRecoveries >= 30, `Expected >= 30 XOR-FEC recoveries, got ${reorder.fecRecoveries}`);
  assert.ok(nackEvents >= 1, "Expected selective NACK trigger during multi-shard burst loss");
});
