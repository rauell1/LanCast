import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CastSession } from "../electron/castSession";
import { TrustStore } from "../electron/trustStore";
import { MESSAGE } from "../shared/protocol";
import type { CastStatus } from "../src/types";
import { FakeReceiver } from "./fakeReceiver";
import { ImpairmentProxy } from "./impairmentProxy";

const tempDirs: string[] = [];
function makeTrust(): TrustStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lancast-impair-"));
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

describe("network impairment harness (Phase 0 baseline)", () => {
  it("delivers encrypted media across latency and jitter and recovers after a link drop", async () => {
    const receiver = new FakeReceiver({ pin: "4242" });
    const receiverPort = await receiver.listen();
    const proxy = new ImpairmentProxy(receiverPort, { baseLatencyMs: 25, jitterMs: 10 });
    const proxyPort = await proxy.listen();
    const statuses: CastStatus[] = [];
    const session = new CastSession((status) => statuses.push(status), makeTrust());

    try {
      await session.connect({ host: "127.0.0.1", port: proxyPort, pin: "4242", remember: true, autoReconnect: true });
      expect(session.isPaired).toBe(true);

      const frame = new Uint8Array(16 * 1024).fill(0x5a);
      expect(session.send(MESSAGE.VIDEO, 1, 1_000, frame)).toBe(true);

      // Wait for impaired delivery
      await new Promise((r) => setTimeout(r, 150));
      expect(receiver.received.some((p) => p.type === MESSAGE.VIDEO)).toBe(true);

      // Simulate a Wi-Fi link drop and verify automatic reconnect recovery
      const beforeEpoch = statuses[statuses.length - 1].epoch;
      proxy.dropActiveLinks();
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const latest = statuses[statuses.length - 1];
        if (latest.paired && latest.epoch > beforeEpoch) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const recovered = statuses[statuses.length - 1];
      expect(recovered.paired).toBe(true);
      expect(recovered.epoch).toBeGreaterThan(beforeEpoch);
    } finally {
      await session.disconnect();
      await proxy.close();
      await receiver.close();
    }
  });
});
