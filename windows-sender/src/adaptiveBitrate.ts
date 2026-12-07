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

export interface QualityStepRecommendation {
  action: "step-down" | "step-up" | "none";
  target: "fps" | "resolution" | null;
  /** 0 = full user quality, 1 = FPS stepped down, 2 = FPS + resolution stepped down. */
  tier: number;
}

export const MIN_ADAPTIVE_MBPS = 1.5;
const DECREASE_FACTOR = 0.7;
const INCREASE_FACTOR = 1.1;
const MIN_INCREASE_MBPS = 0.25;
const GOOD_SAMPLES_BEFORE_INCREASE = 5;
const DECREASE_COOLDOWN_MS = 2_000;
const LATENCY_WINDOW = 30;
const CONGESTED_FLOOR_SAMPLES_FOR_STEP_DOWN = 6;
const CALM_SAMPLES_FOR_STEP_UP = 15;
const TIER_STEP_DOWN_COOLDOWN_MS = 10_000;
const TIER_STEP_UP_COOLDOWN_MS = 20_000;
const FLOOR_MARGIN_MBPS = 0.5;
const HEIGHT_LADDER = [2160, 1440, 1080, 720, 540] as const;

/**
 * Computes the effective resolution and FPS for a given adaptive quality tier without
 * modifying the user's configured baseline settings.
 */
export function computeSteppedQuality(
  base: { maxHeight: number; fps: number },
  tier: number,
): { maxHeight: number; fps: number } {
  if (tier <= 0) return { maxHeight: base.maxHeight, fps: base.fps };
  const steppedFps = base.fps > 60 ? 60 : 30;
  if (tier === 1) return { maxHeight: base.maxHeight, fps: steppedFps };
  const currentIdx = HEIGHT_LADDER.findIndex((h) => h <= base.maxHeight);
  const nextHeight = currentIdx >= 0 && currentIdx + 1 < HEIGHT_LADDER.length
    ? HEIGHT_LADDER[currentIdx + 1]
    : HEIGHT_LADDER[HEIGHT_LADDER.length - 1];
  return { maxHeight: nextHeight, fps: steppedFps };
}

/**
 * Additive-increase / multiplicative-decrease bitrate control, sampled about once a second.
 * Cuts the bitrate quickly when frames back up, then probes upward slowly once the link is calm,
 * never going above the user's chosen maximum. When sustained congestion persists at the bitrate
 * floor, it recommends stepping down FPS and then resolution with hysteresis before stepping back up.
 */
export class AdaptiveBitrateController {
  private current: number;
  private max: number;
  private goodStreak = 0;
  private lastDecreaseAt = Number.NEGATIVE_INFINITY;
  private readonly latencies: number[] = [];
  private tier = 0;
  private congestedFloorStreak = 0;
  private calmRecoveryStreak = 0;
  private lastTierChangeAt = Number.NEGATIVE_INFINITY;
  private pendingStep: QualityStepRecommendation | null = null;

  constructor(maxMbps: number, private readonly minMbps = MIN_ADAPTIVE_MBPS) {
    this.max = Math.max(minMbps, maxMbps);
    this.current = this.max;
  }

  get bitrateMbps(): number { return this.current; }
  get maxMbps(): number { return this.max; }
  get qualityTier(): number { return this.tier; }

  /** Returns and clears any pending resolution/FPS tier transition recommended by report(). */
  consumeQualityStep(): QualityStepRecommendation {
    const step = this.pendingStep ?? { action: "none", target: null, tier: this.tier };
    this.pendingStep = null;
    return step;
  }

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
    const congested = sample.backPressure || dropRatio > 0.05 || latencySpike || tvCongested;

    if (congested) {
      this.goodStreak = 0;
      this.calmRecoveryStreak = 0;
      let nextBitrate: number | null = null;
      if (nowMs - this.lastDecreaseAt >= DECREASE_COOLDOWN_MS) {
        this.lastDecreaseAt = nowMs;
        nextBitrate = this.apply(Math.max(this.minMbps, this.current * DECREASE_FACTOR));
      }
      if (this.current <= this.minMbps + FLOOR_MARGIN_MBPS) {
        this.congestedFloorStreak += 1;
        if (
          this.tier < 2 &&
          this.congestedFloorStreak >= CONGESTED_FLOOR_SAMPLES_FOR_STEP_DOWN &&
          nowMs - this.lastTierChangeAt >= TIER_STEP_DOWN_COOLDOWN_MS
        ) {
          this.tier += 1;
          this.congestedFloorStreak = 0;
          this.lastTierChangeAt = nowMs;
          this.pendingStep = {
            action: "step-down",
            target: this.tier === 1 ? "fps" : "resolution",
            tier: this.tier,
          };
        }
      }
      return nextBitrate;
    }

    this.congestedFloorStreak = 0;
    this.goodStreak += 1;
    let nextBitrate: number | null = null;
    if (this.goodStreak >= GOOD_SAMPLES_BEFORE_INCREASE && this.current < this.max) {
      this.goodStreak = 0;
      nextBitrate = this.apply(Math.min(this.max, Math.max(this.current * INCREASE_FACTOR, this.current + MIN_INCREASE_MBPS)));
    }

    if (this.tier > 0 && this.current >= this.max * 0.85) {
      this.calmRecoveryStreak += 1;
      if (
        this.calmRecoveryStreak >= CALM_SAMPLES_FOR_STEP_UP &&
        nowMs - this.lastTierChangeAt >= TIER_STEP_UP_COOLDOWN_MS
      ) {
        const previousTier = this.tier;
        this.tier -= 1;
        this.calmRecoveryStreak = 0;
        this.lastTierChangeAt = nowMs;
        this.pendingStep = {
          action: "step-up",
          target: previousTier === 2 ? "resolution" : "fps",
          tier: this.tier,
        };
      }
    } else {
      this.calmRecoveryStreak = 0;
    }

    return nextBitrate;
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
