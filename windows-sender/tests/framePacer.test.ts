import { describe, expect, it } from "vitest";
import { FramePacer } from "../src/framePacer";

describe("FramePacer", () => {
  it("paces 120 Hz input evenly down to 60 FPS", () => {
    const pacer = new FramePacer(60);
    let accepted = 0;
    const stepUs = Math.round(1_000_000 / 120);
    for (let i = 0; i < 120; i++) {
      if (pacer.shouldAccept(i * stepUs)) accepted++;
    }
    expect(accepted).toBeGreaterThanOrEqual(59);
    expect(accepted).toBeLessThanOrEqual(61);
  });

  it("accepts steady 60 Hz capture without dropping frames", () => {
    const pacer = new FramePacer(60);
    let accepted = 0;
    const stepUs = Math.round(1_000_000 / 60);
    for (let i = 0; i < 60; i++) {
      if (pacer.shouldAccept(i * stepUs)) accepted++;
    }
    expect(accepted).toBe(60);
  });

  it("resyncs cleanly after a clock stall or backward jump", () => {
    const pacer = new FramePacer(60);
    expect(pacer.shouldAccept(100_000)).toBe(true);
    expect(pacer.shouldAccept(105_000)).toBe(false);
    expect(pacer.shouldAccept(1_000_000)).toBe(true);
    expect(pacer.shouldAccept(50_000)).toBe(true);
  });
});
