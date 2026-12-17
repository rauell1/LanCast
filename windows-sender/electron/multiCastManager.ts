import type { CastSession, ConnectOptions, PairResult } from "./castSession";

/**
 * Coordinates synchronized Multi-TV broadcasting: encodes once on the sender and fans out
 * sealed packets across all paired CastSession receivers with shared media timestamps.
 */
export class MultiCastManager {
  private readonly sessions = new Map<string, CastSession>();

  add(receiverId: string, session: CastSession): void {
    this.sessions.set(receiverId, session);
  }

  remove(receiverId: string): void {
    this.sessions.delete(receiverId);
  }

  listIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  get size(): number {
    return this.sessions.size;
  }

  async connectExtra(factory: () => CastSession, options: ConnectOptions): Promise<PairResult> {
    const session = factory();
    const result = await session.connect(options);
    this.sessions.set(result.receiverId, session);
    return result;
  }

  /** Fans out one encoded frame to every connected receiver. Returns true if at least one accepted. */
  broadcast(type: number, flags: number, timestampUs: number, payload: Uint8Array): boolean {
    let acceptedAny = false;
    for (const session of this.sessions.values()) {
      if (session.isPaired && session.send(type, flags, timestampUs, payload)) {
        acceptedAny = true;
      }
    }
    return acceptedAny;
  }

  async disconnectAll(): Promise<void> {
    const all = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(all.map((s) => s.disconnect().catch(() => undefined)));
  }
}
