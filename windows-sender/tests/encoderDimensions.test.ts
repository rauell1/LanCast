import { describe, expect, it } from "vitest";
import { calculateEncoderDimensions } from "../src/encoderDimensions";

describe("H.264 output dimensions", () => {
  it("keeps a 16:9 source at the selected maximum when it fits the codec level", () => {
    expect(calculateEncoderDimensions(1920, 1080, 1080, 30)).toMatchObject({ width: 1920, height: 1080 });
  });

  it("scales ultra-wide sources to the level's frame-size bound and even dimensions", () => {
    const result = calculateEncoderDimensions(3440, 1440, 1080, 30);
    expect(result.width).toBeLessThanOrEqual(4096);
    expect(result.height).toBeLessThanOrEqual(1080);
    expect(result.width % 2).toBe(0);
    expect(result.height % 2).toBe(0);
    expect(result.macroblocksPerFrame).toBeLessThanOrEqual(8192);
  });

  it("rejects invalid and too-small source dimensions", () => {
    expect(() => calculateEncoderDimensions(0, 1080, 1080, 30)).toThrow(/invalid dimensions/);
    expect(() => calculateEncoderDimensions(32, 32, 540, 30)).toThrow(/supported H.264 frame size/);
  });
});
