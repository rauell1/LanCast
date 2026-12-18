import { beforeEach, describe, expect, it } from "vitest";
import { planarFloatToPcm16, planarFloatToPcm24 } from "../src/capture/audioPcm";
import { clearEncoderSupportCache, selectVideoEncoderConfig } from "../src/capture/encoderSelection";
import type { EncoderConfigLike } from "../src/capture/webcodecsTypes";
import type { StreamSettings } from "../src/types";

describe("planar float to PCM", () => {
  // Two stereo frames, planar: [L0, L1, R0, R1].
  const planar = new Float32Array([1, -1, 0, 2]);

  it("interleaves and clamps 16-bit samples, little-endian", () => {
    const view = new DataView(planarFloatToPcm16(planar, 2).buffer);
    expect([view.getInt16(0, true), view.getInt16(2, true), view.getInt16(4, true), view.getInt16(6, true)])
      .toEqual([32767, 0, -32768, 32767]);
  });

  it("interleaves and clamps 24-bit samples, little-endian", () => {
    const pcm = planarFloatToPcm24(planar, 2);
    expect(pcm.length).toBe(12);
    const s24 = (o: number) => ((pcm[o] | (pcm[o + 1] << 8) | (pcm[o + 2] << 16)) << 8) >> 8;
    expect([s24(0), s24(3), s24(6), s24(9)]).toEqual([8_388_607, 0, -8_388_608, 8_388_607]);
  });
});

describe("selectVideoEncoderConfig", () => {
  const settings = { codec: "auto", resolution: 1080, fps: 60, bitrateMbps: 20, lowLatency: true } as Pick<StreamSettings, "codec" | "resolution" | "fps" | "bitrateMbps" | "lowLatency">;

  beforeEach(() => clearEncoderSupportCache());

  function fakeEncoder(isSupported: (config: EncoderConfigLike) => boolean) {
    const asked: EncoderConfigLike[] = [];
    return {
      asked,
      Encoder: {
        isConfigSupported: async (config: EncoderConfigLike) => {
          asked.push(config);
          return { supported: isSupported(config) };
        },
      },
    };
  }

  it("falls back to software H.264 when no hardware encoder exists", async () => {
    const { Encoder } = fakeEncoder((c) => c.codec.startsWith("avc1") && c.hardwareAcceleration === "prefer-software");
    const result = await selectVideoEncoderConfig(Encoder, settings, ["h264"], 1920, 1080, "sdr");
    expect(result?.codec).toBe("h264");
    expect(result?.config).toMatchObject({ width: 1920, height: 1080, bitrate: 20_000_000, framerate: 60, latencyMode: "realtime", bitrateMode: "constant", hardwareAcceleration: "prefer-software", avc: { format: "annexb" } });
  });

  it("never offers a codec the TV can't decode", async () => {
    const { Encoder, asked } = fakeEncoder(() => true);
    const result = await selectVideoEncoderConfig(Encoder, { ...settings, codec: "h265" } as typeof settings, ["h264"], 1920, 1080, "sdr");
    expect(result?.codec).toBe("h264");
    expect(asked.every((c) => c.codec.startsWith("avc1"))).toBe(true);
  });

  it("returns null when nothing is supported, and caches the answers", async () => {
    const first = fakeEncoder(() => false);
    expect(await selectVideoEncoderConfig(first.Encoder, settings, ["h264"], 1280, 720, "sdr")).toBeNull();
    expect(first.asked.length).toBeGreaterThan(0);
    const second = fakeEncoder(() => true);
    expect(await selectVideoEncoderConfig(second.Encoder, settings, ["h264"], 1280, 720, "sdr")).toBeNull();
    expect(second.asked).toEqual([]);
  });

  it("treats an encoder that throws as unsupported", async () => {
    const Encoder = { isConfigSupported: async () => { throw new Error("boom"); } };
    expect(await selectVideoEncoderConfig(Encoder, settings, ["h264"], 640, 360, "sdr")).toBeNull();
  });
});
