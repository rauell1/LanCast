import { describe, expect, it } from "vitest";
import { concatBytes, encodePacket, MESSAGE, parsePackets } from "../shared/protocol";

describe("LanCast binary protocol", () => {
  it("round-trips a packet with a Unicode-free JSON payload", () => {
    const payload = new TextEncoder().encode('{"pin":"0427"}');
    const encoded = encodePacket({ type: MESSAGE.HELLO, flags: 0, timestampUs: 321, payload });
    const result = parsePackets(encoded);
    expect(result.packets).toHaveLength(1);
    expect(result.packets[0]).toMatchObject({ type: MESSAGE.HELLO, timestampUs: 321 });
    expect(new TextDecoder().decode(result.packets[0].payload)).toBe('{"pin":"0427"}');
    expect(result.remainder).toHaveLength(0);
  });

  it("retains an incomplete packet until the next read", () => {
    const encoded = encodePacket({ type: MESSAGE.VIDEO, flags: 1, timestampUs: 9, payload: new Uint8Array([1, 2, 3, 4]) });
    const first = parsePackets(encoded.slice(0, 22));
    expect(first.packets).toHaveLength(0);
    const second = parsePackets(concatBytes(first.remainder, encoded.slice(22)));
    expect(second.packets).toHaveLength(1);
    expect([...second.packets[0].payload]).toEqual([1, 2, 3, 4]);
  });

  it("rejects invalid, negative, and unsafe timestamps", () => {
    expect(() => encodePacket({ type: MESSAGE.PING, flags: 0, timestampUs: -1, payload: new Uint8Array() })).toThrow(/timestamp/);
    expect(() => encodePacket({ type: MESSAGE.PING, flags: -1, timestampUs: 0, payload: new Uint8Array() })).toThrow(/flags/);
    expect(() => encodePacket({ type: MESSAGE.PING, flags: 0, timestampUs: Number.MAX_SAFE_INTEGER + 1, payload: new Uint8Array() })).toThrow(/timestamp/);

    const encoded = encodePacket({ type: MESSAGE.PING, flags: 0, timestampUs: 0, payload: new Uint8Array() });
    new DataView(encoded.buffer).setBigUint64(8, BigInt(Number.MAX_SAFE_INTEGER) + 1n, false);
    expect(() => parsePackets(encoded)).toThrow(/safe range/);
  });

  it("rejects invalid signatures and oversized payload declarations", () => {
    const bad = encodePacket({ type: MESSAGE.PING, flags: 0, timestampUs: 0, payload: new Uint8Array() });
    bad[0] = 0;
    expect(() => parsePackets(bad)).toThrow(/signature/);
    const huge = new Uint8Array(20);
    const view = new DataView(huge.buffer);
    view.setUint32(0, 0x4c435354, false);
    view.setUint8(4, 2);
    view.setUint32(16, 9 * 1024 * 1024, false);
    expect(() => parsePackets(huge)).toThrow(/size limit/);
  });

  it("explains when the TV still speaks protocol 1", () => {
    const legacy = encodePacket({ type: MESSAGE.REJECT, flags: 0, timestampUs: 0, payload: new Uint8Array() });
    legacy[4] = 1;
    expect(() => parsePackets(legacy)).toThrow(/older LanCast TV app/);
  });

  it("keeps the header bytes for authenticated decryption", () => {
    const encoded = encodePacket({ type: MESSAGE.CONTROL, flags: 0, timestampUs: 7, payload: new Uint8Array([1]) });
    const [packet] = parsePackets(encoded).packets;
    expect(packet.header).toEqual(encoded.slice(0, 20));
  });
});
