import { describe, expect, it } from "vitest";
import {
  convertLengthPrefixedToAnnexB,
  extractAnnexBParameterSets,
  hasAnnexBSps,
  isAnnexB,
  normalizeEncodedChunk,
} from "../src/bitstream";
import { UdpMediaTransport } from "../electron/udpTransport";
import { UDP_FLAG_PROBE } from "../shared/udpFec";

describe("Annex-B bitstream normalization for Windows 11 -> Android TV", () => {
  it("detects Annex-B start codes and rejects length-prefixed AVCC chunks", () => {
    expect(isAnnexB(new Uint8Array([0, 0, 0, 1, 0x67, 0x42]))).toBe(true);
    expect(isAnnexB(new Uint8Array([0, 0, 1, 0x65, 0x88]))).toBe(true);
    expect(isAnnexB(new Uint8Array([0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21]))).toBe(false);
  });

  it("extracts H.264 SPS and PPS from ISO avcC decoderConfig description", () => {
    const sps = new Uint8Array([0x67, 0x64, 0x00, 0x2a, 0xac]);
    const pps = new Uint8Array([0x68, 0xee, 0x3c, 0x80]);
    const avcC = new Uint8Array([
      1, 0x64, 0x00, 0x2a, 0xff, // version, profile, compat, level, 4-byte lengthSize
      0xe1, // 1 SPS
      0x00, sps.length, ...sps,
      0x01, // 1 PPS
      0x00, pps.length, ...pps,
    ]);
    const { parameterSets, nalLengthSize } = extractAnnexBParameterSets(avcC, "h264");
    expect(nalLengthSize).toBe(4);
    expect(parameterSets).not.toBeNull();
    expect(isAnnexB(parameterSets!)).toBe(true);
    expect(hasAnnexBSps(parameterSets!, "h264")).toBe(true);
    expect(Array.from(parameterSets!)).toEqual([0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps]);
  });

  it("extracts H.265 VPS, SPS, and PPS from ISO hvcC decoderConfig description", () => {
    const vps = new Uint8Array([0x40, 0x01, 0x0c, 0x01]);
    const sps = new Uint8Array([0x42, 0x01, 0x01, 0x01]); // NAL type 33 -> (0x42 >> 1) & 0x3f === 33
    const header = new Uint8Array(23);
    header[0] = 1;
    header[21] = 0xff; // 4-byte NAL length
    header[22] = 2; // 2 arrays (VPS + SPS)
    const hvcC = new Uint8Array([
      ...header,
      0xa0, 0x00, 0x01, 0x00, vps.length, ...vps,
      0xa1, 0x00, 0x01, 0x00, sps.length, ...sps,
    ]);
    const { parameterSets, nalLengthSize } = extractAnnexBParameterSets(hvcC, "h265");
    expect(nalLengthSize).toBe(4);
    expect(parameterSets).not.toBeNull();
    expect(hasAnnexBSps(parameterSets!, "h265")).toBe(true);
    expect(Array.from(parameterSets!)).toEqual([0, 0, 0, 1, ...vps, 0, 0, 0, 1, ...sps]);
  });

  it("converts AVCC length-prefixed keyframes to Annex-B and prepends cached SPS/PPS", () => {
    const spsPps = new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x2a, 0, 0, 0, 1, 0x68, 0xee]);
    const idrNal = new Uint8Array([0x65, 0x88, 0x84, 0x21]);
    const avccChunk = new Uint8Array([0x00, 0x00, 0x00, idrNal.length, ...idrNal]);

    const convertedOnly = convertLengthPrefixedToAnnexB(avccChunk, 4);
    expect(convertedOnly).not.toBeNull();
    expect(Array.from(convertedOnly!)).toEqual([0, 0, 0, 1, ...idrNal]);

    const normalizedKey = normalizeEncodedChunk(avccChunk, true, "h264", spsPps, 4);
    expect(isAnnexB(normalizedKey)).toBe(true);
    expect(hasAnnexBSps(normalizedKey, "h264")).toBe(true);
    expect(Array.from(normalizedKey)).toEqual([...spsPps, 0, 0, 0, 1, ...idrNal]);

    // Does not duplicate parameter sets if keyframe already carries Annex-B SPS.
    const alreadyComplete = new Uint8Array([...spsPps, 0, 0, 0, 1, ...idrNal]);
    const unchanged = normalizeEncodedChunk(alreadyComplete, true, "h264", spsPps, 4);
    expect(unchanged.byteLength).toBe(alreadyComplete.byteLength);
  });
});

describe("Encrypted UDP probe shard round-trip", () => {
  it("seals and opens UDP_FLAG_PROBE datagrams with AES-256-GCM", () => {
    const key = new Uint8Array(32).fill(0x42);
    const noncePrefix = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
    const transport = new UdpMediaTransport({
      remoteHost: "127.0.0.1",
      remotePort: 8990,
      key,
      noncePrefix,
    });
    const payload = new TextEncoder().encode("LC_PROBE");
    const sealed = transport.sealShard({
      seq: 1,
      frameId: 0,
      shardIndex: 0,
      shardCount: 1,
      fecBlockId: 0,
      fecBlockSize: 1,
      flags: UDP_FLAG_PROBE,
      timestampUs: 0,
      payload,
    });
    const opened = transport.openShard(sealed);
    expect(opened.flags & UDP_FLAG_PROBE).toBe(UDP_FLAG_PROBE);
    expect(new TextDecoder().decode(opened.payload)).toBe("LC_PROBE");
  });
});
