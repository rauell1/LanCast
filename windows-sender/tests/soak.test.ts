import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CastSession } from "../electron/castSession";
import { TrustStore } from "../electron/trustStore";
import { FLAG_KEY_FRAME, MESSAGE } from "../shared/protocol";
import type { CastStatus } from "../src/types";
import { FakeReceiver } from "./fakeReceiver";
import { ImpairmentProxy } from "./impairmentProxy";

const tempDirs: string[] = [];
function makeTrust(): TrustStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lancast-soak-"));
  tempDirs.push(dir);
  return new TrustStore(path.join(dir, "trust.json"), {
    isAvailable: () => false,
    encrypt: (plain) => Buffer.from(plain, "utf8"),
    decrypt: (sealed) => sealed.toString("utf8"),
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("CI soak test (continuous A/V + congestion + Wi-Fi blips)", () => {
  it("preserves audio delivery under video pressure and recovers across multiple link drops", async () => {
    const receiver = new FakeReceiver({ pin: "7391" });
    const receiverPort = await receiver.listen();
    const proxy = new ImpairmentProxy(receiverPort, { baseLatencyMs: 12, jitterMs: 6, bandwidthBytesPerSec: 2_500_000 });
    const proxyPort = await proxy.listen();
    const statuses: CastStatus[] = [];
    const session = new CastSession((status) => statuses.push(status), makeTrust());

    try {
      await session.connect({ host: "127.0.0.1", port: proxyPort, pin: "7391", remember: true, autoReconnect: true });
      expect(session.isPaired).toBe(true);

      // Send CONFIG first so the session knows the active bitrate.
      const cfg = new TextEncoder().encode(JSON.stringify({
        width: 1920,
        height: 1080,
        fps: 60,
        bitrateMbps: 14,
        videoCodec: "h264",
        audioCodec: "opus",
        audioSampleRate: 48_000,
        audioChannels: 2,
        systemAudio: true,
      }));
      expect(session.send(MESSAGE.CONFIG, 0, 0, cfg)).toBe(true);

      // Pump 40 video frames (including large fragmented keyframes) interleaved with 40 audio packets.
      const keyframe = new Uint8Array(96 * 1024).fill(0x2a);
      const delta = new Uint8Array(8 * 1024).fill(0x1b);
      const audio = new Uint8Array(640).fill(0x7c);

      let audioSent = 0;
      for (let i = 0; i < 40; i++) {
        const tsUs = i * 16_667;
        const isKey = i % 20 === 0;
        session.send(MESSAGE.VIDEO, isKey ? FLAG_KEY_FRAME : 0, tsUs, isKey ? keyframe : delta);
        // Audio must never be dropped by CastSession while paired.
        expect(session.send(MESSAGE.AUDIO, 0, tsUs, audio)).toBe(true);
        audioSent += 1;
        await new Promise((r) => setTimeout(r, 8));
      }

      // Wait for impaired queue to drain to FakeReceiver.
      const drainDeadline = Date.now() + 4_000;
      while (Date.now() < drainDeadline) {
        const receivedAudio = receiver.received.filter((p) => p.type === MESSAGE.AUDIO).length;
        if (receivedAudio >= audioSent) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      const receivedAudioBeforeDrop = receiver.received.filter((p) => p.type === MESSAGE.AUDIO).length;
      expect(receivedAudioBeforeDrop).toBe(audioSent);

      // Trigger two consecutive Wi-Fi blips and verify token-based automatic reconnect each time.
      for (let blip = 0; blip < 2; blip++) {
        const beforeEpoch = statuses[statuses.length - 1].epoch;
        proxy.dropActiveLinks();
        const deadline = Date.now() + 6_000;
        while (Date.now() < deadline) {
          const latest = statuses[statuses.length - 1];
          if (latest.paired && latest.epoch > beforeEpoch) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const recovered = statuses[statuses.length - 1];
        expect(recovered.paired).toBe(true);
        expect(recovered.epoch).toBeGreaterThan(beforeEpoch);

        // Verify post-recovery media flows immediately.
        const countBefore = receiver.received.filter((p) => p.type === MESSAGE.AUDIO).length;
        expect(session.send(MESSAGE.AUDIO, 0, 900_000 + blip * 20_000, audio)).toBe(true);
        const postDeadline = Date.now() + 2_000;
        while (Date.now() < postDeadline) {
          if (receiver.received.filter((p) => p.type === MESSAGE.AUDIO).length > countBefore) break;
          await new Promise((r) => setTimeout(r, 30));
        }
        expect(receiver.received.filter((p) => p.type === MESSAGE.AUDIO).length).toBeGreaterThan(countBefore);
      }
    } finally {
      await session.disconnect();
      await proxy.close();
      await receiver.close();
    }
  }, 20_000);
});
