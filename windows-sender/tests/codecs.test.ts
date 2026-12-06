import { describe, expect, it } from "vitest";
import { audioCodecCandidates, audioCodecLabel, codecCandidates, codecLabel, codecString } from "../src/codecs";

describe("codec selection", () => {
  it("builds WebCodecs strings within the right level", () => {
    expect(codecString("h264", 720, 30)).toBe("avc1.42001F");
    expect(codecString("h264", 1080, 60)).toBe("avc1.42002A");
    expect(codecString("h264", 1080, 120)).toBe("avc1.420033");
    expect(codecString("h264", 1440, 30)).toBe("avc1.420032");
    expect(codecString("h264", 2160, 60)).toBe("avc1.420034");
    expect(codecString("h265", 720, 30)).toBe("hvc1.1.6.L93.B0");
    expect(codecString("h265", 1080, 60)).toBe("hvc1.1.6.L123.B0");
    expect(codecString("h265", 1080, 120)).toBe("hvc1.1.6.L150.B0");
    expect(codecString("h265", 1440, 60)).toBe("hvc1.1.6.L150.B0");
    expect(codecString("h265", 2160, 60)).toBe("hvc1.1.6.L153.B0");
    expect(codecString("av1", 1080, 60)).toBe("av01.0.09M.08");
    expect(codecString("av1", 1080, 120)).toBe("av01.0.12M.08");
    expect(codecString("av1", 2160, 60)).toBe("av01.0.13M.08");
  });

  it("prefers AV1, then H.265, then H.264 based on TV capability", () => {
    expect(codecCandidates("auto", ["h264", "h265", "av1"])).toEqual(["av1", "h265", "h264"]);
    expect(codecCandidates("auto", ["h264", "h265"])).toEqual(["h265", "h264"]);
    expect(codecCandidates("auto", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("av1", ["h264", "h265"])).toEqual(["h265", "h264"]);
    expect(codecCandidates("h265", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("h264", ["h264", "h265", "av1"])).toEqual(["h264"]);
    expect(codecCandidates("auto", [])).toEqual(["h264"]);
    expect(codecLabel("av1")).toBe("AV1");
  });

  it("prefers Opus audio when the TV supports it", () => {
    expect(audioCodecCandidates("auto", ["opus", "pcm_s16le"])).toEqual(["opus", "pcm_s16le"]);
    expect(audioCodecCandidates("auto", ["pcm_s16le"])).toEqual(["pcm_s16le"]);
    expect(audioCodecCandidates("pcm_s16le", ["opus", "pcm_s16le"])).toEqual(["pcm_s16le"]);
    expect(audioCodecCandidates("opus", [])).toEqual(["pcm_s16le"]);
    expect(audioCodecLabel("opus")).toBe("Opus 256 kbps Hi-Fi");
    expect(audioCodecLabel("pcm_s16le")).toBe("PCM 16-bit");
  });
});
