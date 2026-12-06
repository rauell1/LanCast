import { createServer, Socket, type Server } from "node:net";

export interface ImpairmentConfig {
  /** Base one-way delay in milliseconds added to each forwarded chunk. */
  baseLatencyMs?: number;
  /** Random uniform +/- jitter in milliseconds. */
  jitterMs?: number;
  /** Optional throughput cap in bytes per second (0 = unlimited). */
  bandwidthBytesPerSec?: number;
}

/**
 * Local TCP impairment proxy for automated tests of CastSession, scheduling, and adaptive quality.
 * Injects latency, jitter, bandwidth limits, and temporary link outages between sender and receiver.
 */
export class ImpairmentProxy {
  private readonly server: Server;
  private readonly pairs = new Set<{ client: Socket; upstream: Socket }>();
  private config: Required<ImpairmentConfig>;
  private pausedUntil = 0;

  constructor(private readonly targetPort: number, initial: ImpairmentConfig = {}) {
    this.config = {
      baseLatencyMs: initial.baseLatencyMs ?? 0,
      jitterMs: initial.jitterMs ?? 0,
      bandwidthBytesPerSec: initial.bandwidthBytesPerSec ?? 0,
    };
    this.server = createServer((client) => this.handleClient(client));
  }

  update(next: ImpairmentConfig): void {
    this.config = {
      baseLatencyMs: next.baseLatencyMs ?? this.config.baseLatencyMs,
      jitterMs: next.jitterMs ?? this.config.jitterMs,
      bandwidthBytesPerSec: next.bandwidthBytesPerSec ?? this.config.bandwidthBytesPerSec,
    };
  }

  /** Simulates a temporary Wi-Fi stall where packets are delayed for durationMs. */
  stall(durationMs: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + durationMs);
  }

  /** Simulates a hard link drop by destroying all active proxied sockets. */
  dropActiveLinks(): void {
    for (const pair of this.pairs) {
      pair.client.destroy();
      pair.upstream.destroy();
    }
    this.pairs.clear();
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind impairment proxy");
    return addr.port;
  }

  async close(): Promise<void> {
    this.dropActiveLinks();
    if (this.server.listening) {
      await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
  }

  private handleClient(client: Socket): void {
    const upstream = new Socket();
    const pair = { client, upstream };
    this.pairs.add(pair);
    const cleanup = () => {
      this.pairs.delete(pair);
      if (!client.destroyed) client.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    client.on("error", cleanup);
    upstream.on("error", cleanup);
    client.on("close", cleanup);
    upstream.on("close", cleanup);

    const makeForwarder = (dest: Socket) => {
      let nextAvailableMs = 0;
      const queue: Array<{ chunk: Buffer; deliverAt: number }> = [];
      let timer: NodeJS.Timeout | null = null;

      const flush = () => {
        timer = null;
        if (dest.destroyed) return;
        const now = Date.now();
        while (queue.length > 0 && queue[0].deliverAt <= now) {
          const item = queue.shift()!;
          if (!dest.destroyed) dest.write(item.chunk);
        }
        if (queue.length > 0) {
          timer = setTimeout(flush, Math.max(1, queue[0].deliverAt - Date.now()));
        }
      };

      return (chunk: Buffer) => {
        const now = Date.now();
        const jitter = this.config.jitterMs > 0 ? (Math.random() * 2 - 1) * this.config.jitterMs : 0;
        const baseDelay = Math.max(0, this.config.baseLatencyMs + jitter);
        const bwDelay = this.config.bandwidthBytesPerSec > 0
          ? (chunk.byteLength / this.config.bandwidthBytesPerSec) * 1_000
          : 0;
        const earliest = Math.max(now, nextAvailableMs, this.pausedUntil);
        const deliverAt = earliest + baseDelay + bwDelay;
        nextAvailableMs = earliest + bwDelay;
        queue.push({ chunk: Buffer.from(chunk), deliverAt });
        if (!timer) timer = setTimeout(flush, Math.max(1, deliverAt - now));
      };
    };

    const forwardToUpstream = makeForwarder(upstream);
    const forwardToClient = makeForwarder(client);
    const pendingClientChunks: Buffer[] = [];
    let upstreamReady = false;

    client.on("data", (chunk) => {
      if (upstreamReady) forwardToUpstream(chunk);
      else pendingClientChunks.push(Buffer.from(chunk));
    });
    upstream.on("data", (chunk) => forwardToClient(chunk));
    upstream.once("connect", () => {
      upstreamReady = true;
      for (const c of pendingClientChunks) forwardToUpstream(c);
      pendingClientChunks.length = 0;
    });
    upstream.connect(this.targetPort, "127.0.0.1");
  }
}
