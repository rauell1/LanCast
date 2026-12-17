import { describe, expect, it } from "vitest";
import { audioCodecCandidates, audioCodecLabel, codecCandidates, codecLabel, codecString } from "../src/codecs";

describe("codec selection", () => {
  it("builds WebCodecs strings within the right level", () => {
    expect(codecString("h264", 720, 30)).toBe("avc1.64001F");
    expect(codecString("h264", 1080, 60)).toBe("avc1.64002A");
    expect(codecString("h264", 1080, 120)).toBe("avc1.640033");
    expect(codecString("h264", 1440, 30)).toBe("avc1.640032");
    expect(codecString("h264", 2160, 60)).toBe("avc1.640034");
    expect(codecString("h265", 720, 30)).toBe("hvc1.1.6.L93.B0");
    expect(codecString("h265", 1080, 60)).toBe("hvc1.1.6.L123.B0");
    expect(codecString("h265", 1080, 120)).toBe("hvc1.1.6.L150.B0");
    expect(codecString("h265", 1440, 60)).toBe("hvc1.1.6.L150.B0");
    expect(codecString("h265", 2160, 60)).toBe("hvc1.1.6.L153.B0");
    expect(codecString("av1", 1080, 60)).toBe("av01.0.09M.08");
    expect(codecString("av1", 1080, 120)).toBe("av01.0.12M.08");
    expect(codecString("av1", 2160, 60)).toBe("av01.0.13M.08");
  });

  it("prefers universal H.264 first in SDR auto mode and AV1/H.265 in HDR10 or explicit modes", () => {
    expect(codecCandidates("auto", ["h264", "h265", "av1"])).toEqual(["h264", "h265", "av1"]);
    expect(codecCandidates("auto", ["h264", "h265", "av1"], "hdr10")).toEqual(["av1", "h265", "h264"]);
    expect(codecCandidates("auto", ["h264", "h265"])).toEqual(["h264", "h265"]);
    expect(codecCandidates("auto", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("av1", ["h264", "h265"])).toEqual(["h265", "h264"]);
    expect(codecCandidates("av1", ["h264", "h265", "av1"])).toEqual(["av1", "h265", "h264"]);
    expect(codecCandidates("h265", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("h265", ["h264", "h265"])).toEqual(["h265", "h264"]);
    expect(codecCandidates("h264", ["h264", "h265", "av1"])).toEqual(["h264"]);
    expect(codecCandidates("auto", [])).toEqual(["h264"]);
    expect(codecLabel("av1")).toBe("AV1");
  });

  it("prefers Opus audio when the TV supports it and supports 510k Opus and 24-bit PCM", () => {
    expect(audioCodecCandidates("auto", ["opus", "pcm_s24le", "pcm_s16le"])).toEqual(["opus", "pcm_s16le"]);
    expect(audioCodecCandidates("auto", ["pcm_s16le"])).toEqual(["pcm_s16le"]);
    expect(audioCodecCandidates("opus_510", ["opus", "pcm_s16le"])).toEqual(["opus", "pcm_s16le"]);
    expect(audioCodecCandidates("pcm_s24le", ["opus", "pcm_s24le", "pcm_s16le"])).toEqual(["pcm_s24le", "pcm_s16le"]);
    expect(audioCodecCandidates("pcm_s24le", ["opus", "pcm_s16le"])).toEqual(["pcm_s16le"]);
    expect(audioCodecCandidates("pcm_s16le", ["opus", "pcm_s16le"])).toEqual(["pcm_s16le"]);
    expect(audioCodecCandidates("opus", [])).toEqual(["pcm_s16le"]);
    expect(audioCodecLabel("opus")).toBe("Opus 256 kbps Hi-Fi · Stereo");
    expect(audioCodecLabel("opus", 510)).toBe("Opus 510 kbps Studio · Stereo");
    expect(audioCodecLabel("opus", 510, 6)).toBe("Opus 510 kbps Studio · 5.1 Surround");
    expect(audioCodecLabel("pcm_s24le")).toBe("Lossless PCM 24-bit · Stereo");
    expect(audioCodecLabel("pcm_s16le")).toBe("Lossless PCM 16-bit · Stereo");
  });
});
