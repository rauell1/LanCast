import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TrustStore } from "../electron/trustStore";

let directory = "";
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

const fakeProtector = {
  isAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(`sealed:${plain}`),
  decrypt: (sealed: Buffer) => sealed.toString().replace(/^sealed:/, ""),
};

describe("trusted receiver store", () => {
  it("persists a stable sender id and sealed tokens", () => {
    directory = mkdtempSync(path.join(os.tmpdir(), "lancast-trust-"));
    const file = path.join(directory, "trust.json");
    const first = new TrustStore(file, fakeProtector);
    const token = new Uint8Array(32).fill(5);
    first.remember("receiver-abc-123", "Living room", token);

    const second = new TrustStore(file, fakeProtector);
    expect(second.senderId).toBe(first.senderId);
    expect(second.token("receiver-abc-123")).toEqual(token);
    expect(readFileSync(file, "utf8")).not.toContain("05".repeat(32));
    expect(second.list()).toMatchObject([{ receiverId: "receiver-abc-123", name: "Living room" }]);
  });

  it("forgets one or all receivers and rejects malformed input", () => {
    directory = mkdtempSync(path.join(os.tmpdir(), "lancast-trust-"));
    const store = new TrustStore(path.join(directory, "trust.json"), null);
    store.remember("receiver-one-1", "One", new Uint8Array(32));
    store.remember("receiver-two-2", "Two", new Uint8Array(32));
    store.forget("receiver-one-1");
    expect(store.list().map((entry) => entry.name)).toEqual(["Two"]);
    store.forgetAll();
    expect(store.list()).toEqual([]);
    expect(() => store.remember("bad id!", "x", new Uint8Array(32))).toThrow();
    expect(() => store.remember("receiver-ok-1", "x", new Uint8Array(8))).toThrow();
  });
});
