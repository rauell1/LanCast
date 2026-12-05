const MAX_PENDING_PINGS = 8;
const PING_TIMEOUT_NS = 15_000_000_000n;

/** Measures RTT on the sender's own monotonic clock; remote clock values are never compared. */
export class PingTracker {
  private readonly pending = new Map<number, bigint>();

  start(sentAtNs: bigint = process.hrtime.bigint()): number {
    if (sentAtNs < 0n) throw new RangeError("Ping time must be non-negative");
    const timestampUs = Number(sentAtNs / 1_000n);
    if (!Number.isSafeInteger(timestampUs)) throw new RangeError("Ping timestamp exceeds the protocol's safe range");

    for (const [timestamp, startedAt] of this.pending) {
      if (sentAtNs < startedAt || sentAtNs - startedAt > PING_TIMEOUT_NS) this.pending.delete(timestamp);
    }
    this.pending.set(timestampUs, sentAtNs);
    while (this.pending.size > MAX_PENDING_PINGS) {
      const oldest = this.pending.keys().next().value as number | undefined;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
    return timestampUs;
  }

  complete(timestampUs: number, completedAtNs: bigint = process.hrtime.bigint()): number | null {
    if (!Number.isSafeInteger(timestampUs) || timestampUs < 0) return null;
    const startedAt = this.pending.get(timestampUs);
    if (startedAt === undefined) return null;
    this.pending.delete(timestampUs);
    const elapsedNs = completedAtNs - startedAt;
    if (elapsedNs < 0n || elapsedNs > PING_TIMEOUT_NS) return null;
    return Number(elapsedNs) / 2_000_000;
  }

  clear(): void {
    this.pending.clear();
  }
}
