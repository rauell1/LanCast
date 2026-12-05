import { describe, expect, it } from "vitest";
import { AdaptiveBitrateController, MIN_ADAPTIVE_MBPS } from "../src/adaptiveBitrate";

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
});
