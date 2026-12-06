export interface NetworkSample {
  /** The sender's socket queue is above its limit. */
  backPressure: boolean;
  /** Encoded frames produced since the previous sample. */
  sentFrames: number;
  /** Encoded frames dropped since the previous sample because the link could not keep up. */
  droppedFrames: number;
  /** Latest round-trip / 2 estimate in milliseconds, if known. */
  latencyMs: number | null;
  /** Optional TV-reported 95th percentile frame interval jitter in ms. */
  tvP95JitterMs?: number | null;
  /** Optional TV-reported audio underrun delta since previous sample. */
  tvUnderrunDelta?: number;
}

export const MIN_ADAPTIVE_MBPS = 1.5;
const DECREASE_FACTOR = 0.7;
const INCREASE_FACTOR = 1.1;
const MIN_INCREASE_MBPS = 0.25;
const GOOD_SAMPLES_BEFORE_INCREASE = 5;
const DECREASE_COOLDOWN_MS = 2_000;
const LATENCY_WINDOW = 30;

/**
 * Additive-increase / multiplicative-decrease bitrate control, sampled about once a second.
 * Cuts the bitrate quickly when frames back up, then probes upward slowly once the link is calm,
 * never going above the user's chosen maximum.
 */
export class AdaptiveBitrateController {
  private current: number;
  private max: number;
  private goodStreak = 0;
  private lastDecreaseAt = Number.NEGATIVE_INFINITY;
  private readonly latencies: number[] = [];

  constructor(maxMbps: number, private readonly minMbps = MIN_ADAPTIVE_MBPS) {
    this.max = Math.max(minMbps, maxMbps);
    this.current = this.max;
  }

  get bitrateMbps(): number { return this.current; }
  get maxMbps(): number { return this.max; }

  /** Changes the ceiling. Returns the new live bitrate if it changed. */
  setMax(maxMbps: number): number | null {
    this.max = Math.max(this.minMbps, maxMbps);
    if (this.current > this.max) return this.apply(this.max);
    return null;
  }

  /** Feeds one sample. Returns the new bitrate in Mbps when it should change, otherwise null. */
  report(sample: NetworkSample, nowMs: number): number | null {
    const baseline = this.recordLatency(sample.latencyMs);
    const total = sample.sentFrames + sample.droppedFrames;
    const dropRatio = total > 0 ? sample.droppedFrames / total : 0;
    const latencySpike = sample.latencyMs !== null && baseline !== null && sample.latencyMs > 40 && sample.latencyMs > baseline * 2 + 20;
    const tvCongested = (sample.tvUnderrunDelta ?? 0) > 0 || (sample.tvP95JitterMs != null && sample.tvP95JitterMs > 12);
    if (sample.backPressure || dropRatio > 0.05 || latencySpike || tvCongested) {
      this.goodStreak = 0;
      if (nowMs - this.lastDecreaseAt < DECREASE_COOLDOWN_MS) return null;
      this.lastDecreaseAt = nowMs;
      return this.apply(Math.max(this.minMbps, this.current * DECREASE_FACTOR));
    }
    this.goodStreak += 1;
    if (this.goodStreak < GOOD_SAMPLES_BEFORE_INCREASE || this.current >= this.max) return null;
    this.goodStreak = 0;
    return this.apply(Math.min(this.max, Math.max(this.current * INCREASE_FACTOR, this.current + MIN_INCREASE_MBPS)));
  }

  private apply(next: number): number | null {
    const rounded = Math.round(next * 10) / 10;
    if (Math.abs(rounded - this.current) < 0.05) return null;
    this.current = rounded;
    return rounded;
  }

  private recordLatency(latencyMs: number | null): number | null {
    if (latencyMs !== null && Number.isFinite(latencyMs) && latencyMs >= 0) {
      this.latencies.push(latencyMs);
      if (this.latencies.length > LATENCY_WINDOW) this.latencies.shift();
    }
    return this.latencies.length >= 3 ? Math.min(...this.latencies) : null;
  }
}
