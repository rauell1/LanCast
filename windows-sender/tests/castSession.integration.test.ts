import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CastSession } from "../electron/castSession";
import { TrustStore } from "../electron/trustStore";
import { MESSAGE, type ControlAction } from "../shared/protocol";
import type { CastStatus } from "../src/types";
import { FakeReceiver } from "./fakeReceiver";

let openSession: CastSession | null = null;
let openReceiver: FakeReceiver | null = null;
let directory: string | null = null;

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for the local protocol exchange");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function setup(pin = "0427") {
  directory = mkdtempSync(path.join(os.tmpdir(), "lancast-test-"));
  const trust = new TrustStore(path.join(directory, "trust.json"), null);
  const statuses: CastStatus[] = [];
  const controls: ControlAction[] = [];
  const receiver = new FakeReceiver({ pin });
  const session = new CastSession((status) => statuses.push(status), trust, (action) => controls.push(action), "Test sender");
  openReceiver = receiver;
  openSession = session;
  return { trust, statuses, controls, receiver, session };
}

afterEach(async () => {
  await openSession?.disconnect();
  openSession = null;
  await openReceiver?.close();
  openReceiver = null;
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = null;
});

describe("LanCast encrypted session", () => {
  it("pairs with the PIN, encrypts media packets and answers pings", async () => {
    const { statuses, receiver, session } = setup();
    const port = await receiver.listen();
    const result = await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: false });
    expect(result).toMatchObject({ receiverId: "receiver-test-0001", receiverName: "Fake TV", trusted: false, codecs: ["h264", "h265"] });
    expect(statuses.at(-1)).toMatchObject({ paired: true, epoch: 1 });
    await waitFor(() => receiver.received.some((packet) => packet.type === MESSAGE.PONG && packet.timestampUs === 123_456));

    const config = new TextEncoder().encode(JSON.stringify({ width: 1280, height: 720, videoCodec: "h264" }));
    expect(session.send(MESSAGE.CONFIG, 0, 0, config)).toBe(true);
    await waitFor(() => receiver.received.some((packet) => packet.type === MESSAGE.CONFIG));
    expect(receiver.received.find((packet) => packet.type === MESSAGE.CONFIG)?.payload).toEqual(config);
  });

  it("rejects a wrong PIN without pairing", async () => {
    const { receiver, session } = setup("1111");
    const port = await receiver.listen();
    await expect(session.connect({ host: "127.0.0.1", port, pin: "2222", remember: true })).rejects.toThrow(/PIN incorrect/);
    expect(receiver.failedPins).toBe(1);
    expect(session.isPaired).toBe(false);
  });

  it("asks for the PIN when the TV does not trust this PC yet", async () => {
    const { receiver, session } = setup();
    const port = await receiver.listen();
    await expect(session.connect({ host: "127.0.0.1", port, remember: true })).rejects.toThrow(/Enter the four-digit PIN/);
  });

  it("remembers a TV after the first PIN pairing and reconnects without the PIN", async () => {
    const { trust, receiver, session } = setup();
    const port = await receiver.listen();
    await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: true });
    expect(trust.list().map((entry) => entry.receiverId)).toEqual(["receiver-test-0001"]);
    await session.disconnect();

    const second = await session.connect({ host: "127.0.0.1", port, remember: true });
    expect(second.trusted).toBe(true);
  });

  it("forgets a revoked trust token and asks for the PIN again", async () => {
    const { trust, receiver, session } = setup();
    const port = await receiver.listen();
    await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: true });
    await session.disconnect();
    receiver.tokens.clear();
    await expect(session.connect({ host: "127.0.0.1", port, remember: true })).rejects.toThrow(/Enter the four-digit PIN/);
    expect(trust.list()).toEqual([]);
  });

  it("reconnects automatically after the link drops", async () => {
    const { statuses, receiver, session } = setup();
    const port = await receiver.listen();
    await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: true, autoReconnect: true });
    receiver.dropAll();
    await waitFor(() => statuses.some((status) => status.reconnecting));
    await waitFor(() => statuses.at(-1)?.paired === true && statuses.at(-1)?.epoch === 2, 6_000);
  });

  it("forwards remote-control actions from the TV", async () => {
    const { controls, receiver, session } = setup();
    const port = await receiver.listen();
    await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: false });
    receiver.sendSecure(MESSAGE.CONTROL, new TextEncoder().encode(JSON.stringify({ action: "pause" })));
    receiver.sendSecure(MESSAGE.CONTROL, new TextEncoder().encode(JSON.stringify({ action: "not-a-real-action" })));
    receiver.sendSecure(MESSAGE.CONTROL, new TextEncoder().encode(JSON.stringify({ action: "quality-up" })));
    await waitFor(() => controls.length === 2);
    expect(controls).toEqual(["pause", "quality-up"]);
  });

  it("reports the TV's own black-screen diagnosis and ignores unknown values", async () => {
    const { statuses, receiver, session } = setup();
    const port = await receiver.listen();
    await session.connect({ host: "127.0.0.1", port, pin: "0427", remember: false });
    const stats = (videoHealth: unknown) => new TextEncoder().encode(JSON.stringify({ decodedFrames: 0, videoHealth }));
    receiver.sendSecure(MESSAGE.STATS, stats("NO_VIDEO_ARRIVING"));
    await waitFor(() => statuses.at(-1)?.tvStats?.videoHealth === "NO_VIDEO_ARRIVING");
    receiver.sendSecure(MESSAGE.STATS, stats("<script>"));
    await waitFor(() => statuses.at(-1)?.tvStats !== undefined && statuses.at(-1)?.tvStats?.videoHealth === undefined);
    expect(statuses.at(-1)?.tvStats?.decodedFrames).toBe(0);
  });
});
