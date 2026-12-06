/**
 * Capture-timestamp frame pacer.
 * Picks frames evenly based on their hardware capture timestamp (in microseconds)
 * rather than wall-clock encode time, avoiding the uneven cadence of a 0.85x gate.
 */
export class FramePacer {
  private readonly intervalUs: number;
  private nextTargetUs: number | null = null;
  private lastAcceptedUs: number | null = null;

  constructor(fps: number) {
    const safeFps = Math.max(1, Math.min(240, fps));
    this.intervalUs = Math.round(1_000_000 / safeFps);
  }

  /**
   * Returns true if a frame captured at captureTimestampUs should be encoded.
   * Resets cleanly if the capture clock jumps backward or stalls by more than 500 ms.
   */
  shouldAccept(captureTimestampUs: number): boolean {
    if (!Number.isFinite(captureTimestampUs) || captureTimestampUs < 0) return true;
    if (this.nextTargetUs === null || this.lastAcceptedUs === null) {
      this.lastAcceptedUs = captureTimestampUs;
      this.nextTargetUs = captureTimestampUs + this.intervalUs;
      return true;
    }
    const deltaFromLast = captureTimestampUs - this.lastAcceptedUs;
    // Clock discontinuity (backward jump or > 500 ms stall): resync immediately.
    if (deltaFromLast < 0 || deltaFromLast > 500_000) {
      this.lastAcceptedUs = captureTimestampUs;
      this.nextTargetUs = captureTimestampUs + this.intervalUs;
      return true;
    }
    // Allow a small 15% early tolerance so 59.94 Hz / 60 Hz display jitter does not skip frames.
    const toleranceUs = Math.round(this.intervalUs * 0.15);
    if (captureTimestampUs + toleranceUs < this.nextTargetUs) {
      return false;
    }
    this.lastAcceptedUs = captureTimestampUs;
    // Advance target monotonically to keep average cadence locked to target FPS.
    this.nextTargetUs = Math.max(this.nextTargetUs + this.intervalUs, captureTimestampUs + this.intervalUs - toleranceUs);
    return true;
  }

  reset(): void {
    this.nextTargetUs = null;
    this.lastAcceptedUs = null;
  }
}
