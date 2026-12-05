import { describe, expect, it } from "vitest";
import { codecCandidates, codecString } from "../src/codecs";

describe("codec selection", () => {
  it("builds WebCodecs strings within the right level", () => {
    expect(codecString("h264", 720, 30)).toBe("avc1.42001F");
    expect(codecString("h264", 1080, 60)).toBe("avc1.42002A");
    expect(codecString("h265", 720, 30)).toBe("hvc1.1.6.L93.B0");
    expect(codecString("h265", 1080, 60)).toBe("hvc1.1.6.L123.B0");
  });

  it("prefers H.265 only when the TV can decode it", () => {
    expect(codecCandidates("auto", ["h264", "h265"])).toEqual(["h265", "h264"]);
    expect(codecCandidates("auto", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("h265", ["h264"])).toEqual(["h264"]);
    expect(codecCandidates("h264", ["h264", "h265"])).toEqual(["h264"]);
    expect(codecCandidates("auto", [])).toEqual(["h264"]);
  });
});
