import { describe, expect, it } from "vitest";
import { PingTracker } from "../electron/pingTracker";

describe("monotonic ping measurement", () => {
  it("estimates half the RTT from the matching local monotonic clock", () => {
    const tracker = new PingTracker();
    const timestamp = tracker.start(100_000_000n);

    expect(timestamp).toBe(100_000);
    expect(tracker.complete(timestamp, 140_000_000n)).toBe(20);
    expect(tracker.complete(timestamp, 150_000_000n)).toBeNull();
  });

  it("ignores PONG timestamps from the receiver's unrelated clock", () => {
    const tracker = new PingTracker();
    tracker.start(100_000_000n);

    expect(tracker.complete(9_000_000_000, 140_000_000n)).toBeNull();
  });

  it("expires old samples and bounds outstanding probes", () => {
    const tracker = new PingTracker();
    const first = tracker.start(100_000_000n);
    for (let index = 1; index <= 9; index++) tracker.start(100_000_000n + BigInt(index) * 1_000n);

    expect(tracker.complete(first, 140_000_000n)).toBeNull();
    const expired = tracker.start(20_000_000_000n);
    expect(tracker.complete(expired, 36_000_000_001n)).toBeNull();
  });
});
