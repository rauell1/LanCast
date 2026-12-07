import { describe, expect, it } from "vitest";
import { AdaptiveBitrateController, MIN_ADAPTIVE_MBPS, computeSteppedQuality } from "../src/adaptiveBitrate";

const calm = { backPressure: false, sentFrames: 30, droppedFrames: 0, latencyMs: 8 };

describe("adaptive bitrate", () => {
  it("cuts the bitrate on congestion and respects the cooldown", () => {
    const controller = new AdaptiveBitrateController(10);
    expect(controller.report({ ...calm, backPressure: true }, 0)).toBe(7);
    expect(controller.report({ ...calm, backPressure: true }, 1_000)).toBeNull();
    expect(controller.report({ ...calm, droppedFrames: 10 }, 2_500)).toBe(4.9);
  });

  it("never drops below the floor", () => {
    const controller = new AdaptiveBitrateController(3);
    for (let time = 0; time < 30_000; time += 2_000) controller.report({ ...calm, backPressure: true }, time);
    expect(controller.bitrateMbps).toBe(MIN_ADAPTIVE_MBPS);
  });

  it("probes back up slowly after a calm period, capped at the maximum", () => {
    const controller = new AdaptiveBitrateController(6);
    controller.report({ ...calm, backPressure: true }, 0);
    expect(controller.bitrateMbps).toBe(4.2);
    const changes: number[] = [];
    for (let second = 1; second <= 40; second++) {
      const next = controller.report(calm, second * 1_000);
      if (next !== null) changes.push(next);
    }
    expect(changes[0]).toBe(4.6);
    expect(changes.at(-1)).toBe(6);
    expect(controller.bitrateMbps).toBe(6);
  });

  it("treats a latency spike against the recent baseline as congestion", () => {
    const controller = new AdaptiveBitrateController(8);
    for (let second = 0; second < 4; second++) controller.report(calm, second * 1_000);
    expect(controller.report({ ...calm, latencyMs: 90 }, 5_000)).toBe(5.6);
  });

  it("lowers the live bitrate immediately when the maximum shrinks", () => {
    const controller = new AdaptiveBitrateController(10);
    expect(controller.setMax(4)).toBe(4);
    expect(controller.setMax(12)).toBeNull();
  });

  it("steps down FPS then resolution under sustained floor congestion and steps back up after calm hysteresis", () => {
    const controller = new AdaptiveBitrateController(2.2);
    let t = 0;
    // Drive bitrate to the floor and sustain congestion for 6 samples -> tier 1 (FPS step-down)
    for (let i = 0; i < 6; i++) {
      controller.report({ ...calm, backPressure: true }, t);
      t += 1_000;
    }
    expect(controller.qualityTier).toBe(1);
    expect(controller.consumeQualityStep()).toEqual({ action: "step-down", target: "fps", tier: 1 });
    // Consuming clears the pending step
    expect(controller.consumeQualityStep()).toEqual({ action: "none", target: null, tier: 1 });

    // Advance past the 10s step-down cooldown and sustain congestion -> tier 2 (resolution step-down)
    t += 10_000;
    for (let i = 0; i < 6; i++) {
      controller.report({ ...calm, backPressure: true }, t);
      t += 1_000;
    }
    expect(controller.qualityTier).toBe(2);
    expect(controller.consumeQualityStep()).toEqual({ action: "step-down", target: "resolution", tier: 2 });

    // Calm recovery: bitrate probes back up to ceiling, then 15 calm samples + 20s cooldown -> step-up to tier 1
    for (let i = 0; i < 25; i++) {
      controller.report(calm, t);
      t += 1_000;
    }
    expect(controller.qualityTier).toBe(1);
    expect(controller.consumeQualityStep()).toEqual({ action: "step-up", target: "resolution", tier: 1 });

    // Another calm recovery window -> back to full tier 0
    for (let i = 0; i < 25; i++) {
      controller.report(calm, t);
      t += 1_000;
    }
    expect(controller.qualityTier).toBe(0);
    expect(controller.consumeQualityStep()).toEqual({ action: "step-up", target: "fps", tier: 0 });
  });

  it("computes stepped quality tiers deterministically", () => {
    expect(computeSteppedQuality({ maxHeight: 1080, fps: 60 }, 0)).toEqual({ maxHeight: 1080, fps: 60 });
    expect(computeSteppedQuality({ maxHeight: 1080, fps: 60 }, 1)).toEqual({ maxHeight: 1080, fps: 30 });
    expect(computeSteppedQuality({ maxHeight: 1080, fps: 60 }, 2)).toEqual({ maxHeight: 720, fps: 30 });
    expect(computeSteppedQuality({ maxHeight: 2160, fps: 120 }, 1)).toEqual({ maxHeight: 2160, fps: 60 });
    expect(computeSteppedQuality({ maxHeight: 2160, fps: 120 }, 2)).toEqual({ maxHeight: 1440, fps: 60 });
    expect(computeSteppedQuality({ maxHeight: 540, fps: 30 }, 2)).toEqual({ maxHeight: 540, fps: 30 });
  });
});
