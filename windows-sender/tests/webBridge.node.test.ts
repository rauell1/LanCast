import { it as test } from "vitest";
import assert from "node:assert/strict";
import { createWebBridge } from "../src/webBridge";
import type { CastStatus, ReceiverDevice } from "../src/types";

test("webBridge emits discovered receivers and supports scanning known hosts", async () => {
  const bridge = createWebBridge({ enableTimers: false });
  let latest: ReceiverDevice[] = [];
  const stop = bridge.discovery.onDevices((list) => {
    latest = list;
  });
  assert.ok(latest.length >= 2);
  const count = await bridge.discovery.scanNow(["192.168.1.99"]);
  assert.equal(count, latest.length);
  assert.ok(latest.some((d) => d.ip === "192.168.1.99" && d.source === "LAN"));
  stop();
});

test("webBridge requires a 4-digit PIN for untrusted TVs, trusts remembered TVs, and reconnects without PIN", async () => {
  const bridge = createWebBridge({ enableTimers: false });
  let lastStatus: CastStatus | null = null;
  const stop = bridge.cast.onStatus((next) => {
    lastStatus = next;
  });

  await assert.rejects(
    () => bridge.cast.connect({ host: "192.168.1.45", port: 8989, remember: true }),
    /4-digit PIN/,
  );

  const pair = await bridge.cast.connect({ host: "192.168.1.45", port: 8989, pin: "1234", remember: true });
  assert.equal(pair.trusted, true);
  assert.equal(lastStatus?.paired, true);
  assert.equal(await bridge.cast.sendPacket(5, 0, 0, new Uint8Array([1, 2])), true);

  const trusted = await bridge.trust.list();
  assert.equal(trusted.length, 1);
  assert.equal(trusted[0].receiverId, pair.receiverId);

  await bridge.cast.disconnect();
  assert.equal(lastStatus?.connected, false);
  assert.equal(await bridge.cast.sendPacket(5, 0, 0, new Uint8Array([1, 2])), false);

  // Reconnect without PIN succeeds because receiver is remembered
  const second = await bridge.cast.connect({ host: "192.168.1.45", port: 8989, remember: true });
  assert.equal(second.receiverId, pair.receiverId);
  assert.equal(lastStatus?.paired, true);

  await bridge.trust.forget(pair.receiverId);
  assert.equal((await bridge.trust.list()).length, 0);
  await bridge.cast.disconnect();
  stop();
});

test("webBridge persists app preferences and returns capture sources", async () => {
  const bridge = createWebBridge({ enableTimers: false });
  const sources = await bridge.sources.list();
  assert.ok(sources.some((s) => s.kind === "screen"));
  assert.ok(sources.some((s) => s.kind === "window"));

  const initialPrefs = await bridge.system.getAppPrefs();
  assert.equal(initialPrefs.launchOnStartup, false);

  const updated = await bridge.system.setAppPrefs({ launchOnStartup: true });
  assert.equal(updated.launchOnStartup, true);
  assert.equal((await bridge.system.getAppPrefs()).launchOnStartup, true);
});

test("webBridge supports Multi-TV broadcast, Virtual Display, WoL/CEC wake, and gated HID input", async () => {
  const bridge = createWebBridge({ enableTimers: false });
  let lastStatus: CastStatus | null = null;
  const stop = bridge.cast.onStatus((next) => {
    lastStatus = next;
  });

  // Connect TV #1 + TV #2 (Multi-TV)
  const tv1 = await bridge.cast.connect({ host: "192.168.1.45", port: 8989, pin: "4829", remember: true, transport: "udp-fec" });
  const tv2 = await bridge.cast.connectExtra!({ host: "192.168.1.72", port: 8989, pin: "4829", remember: false, transport: "udp-fec" });
  assert.equal(lastStatus?.connectedReceivers?.length, 2);
  assert.equal(lastStatus?.activeTransport, "udp-fec");

  // Remove TV #2 leaves TV #1 active
  await bridge.cast.disconnectReceiver!(tv2.receiverId);
  assert.equal(lastStatus?.connectedReceivers?.length, 1);
  assert.equal(lastStatus?.connectedReceivers?.[0].receiverId, tv1.receiverId);

  // Virtual Wireless Display creates a dynamic source
  const vd = await bridge.virtualDisplay!.setExtended(true, 1920, 1080, 60);
  assert.equal(vd.enabled, true);
  const sourcesWithVd = await bridge.sources.list();
  assert.ok(sourcesWithVd.some((s) => s.isVirtualDisplay));

  // Wake-on-LAN + CEC
  const wolMsg = await bridge.wake!.sendWol("A4:7C:F2:19:88:01", "192.168.1.45");
  assert.match(wolMsg, /102-byte Wake-on-LAN/);
  const cecMsg = await bridge.cast.sendCecWake!(tv1.receiverId);
  assert.match(cecMsg, /HDMI-CEC/);

  // HID input is disabled by default until explicitly enabled
  const received: string[] = [];
  const stopHid = bridge.cast.onHidInput!((ev) => received.push(ev.kind));
  await bridge.cast.simulateHidInput!({ kind: "key", code: "Space", pressed: true, modifiers: 0 });
  assert.equal(received.length, 0);

  await bridge.cast.setRemoteInputEnabled!(true);
  await bridge.cast.simulateHidInput!({ kind: "key", code: "Space", pressed: true, modifiers: 0 });
  assert.deepEqual(received, ["key"]);

  stopHid();
  await bridge.cast.disconnect();
  stop();
});

