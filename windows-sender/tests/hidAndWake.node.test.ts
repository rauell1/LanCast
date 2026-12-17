import { it as test } from "vitest";
import assert from "node:assert/strict";
import { decodeHidEvent, describeHidEvent, encodeHidEvent } from "../shared/hidInput";
import {
  buildPairingUri,
  buildWolMagicPacket,
  generateQrMatrix,
  isPrivateLanIpv4,
  normalizeMacAddress,
  parsePairingUri,
} from "../shared/qrPairing";

test("HID binary codec round-trips gamepad, mouse, and keyboard events", () => {
  const padWire = encodeHidEvent({
    kind: "gamepad",
    padIndex: 0,
    buttonsMask: 0b00001001, // A + Y
    lx: 0.75,
    ly: -0.5,
    rx: 0.25,
    ry: 1.0,
    lt: 0.5,
    rt: 1.0,
  });
  const pad = decodeHidEvent(padWire);
  assert.equal(pad.kind, "gamepad");
  assert.equal(pad.buttonsMask, 9);
  assert.ok(Math.abs(pad.lx - 0.75) < 0.002);
  assert.ok(Math.abs(pad.ly - -0.5) < 0.002);
  assert.match(describeHidEvent(pad), /A\+Y/);

  const mouseWire = encodeHidEvent({ kind: "mouse", dx: 120, dy: -45, wheelY: 3, buttonsMask: 1 });
  const mouse = decodeHidEvent(mouseWire);
  assert.deepEqual(mouse, { kind: "mouse", dx: 120, dy: -45, wheelY: 3, buttonsMask: 1 });
  assert.match(describeHidEvent(mouse), /LMB/);

  const keyWire = encodeHidEvent({ kind: "key", code: "Space", pressed: true, modifiers: 2 });
  const key = decodeHidEvent(keyWire);
  assert.deepEqual(key, { kind: "key", code: "Space", pressed: true, modifiers: 2 });
  assert.match(describeHidEvent(key), /Space/);
});

test("QR pairing URI builds, parses, and blocks public IPs and bad PINs", () => {
  const uri = buildPairingUri({
    version: 3,
    host: "192.168.1.45",
    port: 8989,
    udpPort: 8990,
    pin: "4829",
    name: "Living Room TV",
    mac: "a4-7c-f2-19-88-01",
  });
  const parsed = parsePairingUri(uri);
  assert.equal(parsed.host, "192.168.1.45");
  assert.equal(parsed.port, 8989);
  assert.equal(parsed.udpPort, 8990);
  assert.equal(parsed.pin, "4829");
  assert.equal(parsed.mac, "A4:7C:F2:19:88:01");

  assert.equal(isPrivateLanIpv4("192.168.1.45"), true);
  assert.equal(isPrivateLanIpv4("8.8.8.8"), false);

  assert.throws(
    () => parsePairingUri("lancast://pair?v=3&ip=8.8.8.8&port=8989&pin=1234"),
    /non-local IP/,
  );
  assert.throws(
    () => parsePairingUri("lancast://pair?v=3&ip=192.168.1.45&port=8989&pin=12"),
    /4-digit PIN/,
  );
});

test("generateQrMatrix returns a deterministic 25x25 matrix", () => {
  const m1 = generateQrMatrix("lancast://pair?v=3&ip=192.168.1.45&port=8989&pin=4829");
  const m2 = generateQrMatrix("lancast://pair?v=3&ip=192.168.1.45&port=8989&pin=4829");
  assert.equal(m1.length, 25);
  assert.equal(m1[0].length, 25);
  assert.deepEqual(m1, m2);
  // Top-left finder corner must be dark
  assert.equal(m1[0][0], true);
  assert.equal(m1[3][3], true);
});

test("buildWolMagicPacket produces a valid 102-byte IEEE 802.3 magic packet", () => {
  assert.equal(normalizeMacAddress("a4-7c-f2-19-88-01"), "A4:7C:F2:19:88:01");
  assert.equal(normalizeMacAddress("not-a-mac"), null);

  const pkt = buildWolMagicPacket("A4:7C:F2:19:88:01");
  assert.equal(pkt.byteLength, 102);
  for (let i = 0; i < 6; i++) assert.equal(pkt[i], 0xff);
  for (let rep = 0; rep < 16; rep++) {
    assert.deepEqual(Array.from(pkt.slice(6 + rep * 6, 12 + rep * 6)), [0xa4, 0x7c, 0xf2, 0x19, 0x88, 0x01]);
  }
  assert.throws(() => buildWolMagicPacket("invalid"), /Invalid MAC/);
});
