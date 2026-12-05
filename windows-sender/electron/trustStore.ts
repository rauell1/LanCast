import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { TrustedReceiver } from "../src/types";

/** Encrypts secrets at rest. In the app this is Electron safeStorage (Windows DPAPI). */
export interface SecretProtector {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(sealed: Buffer): string;
}

interface StoredReceiver { name: string; pairedAt: number; token: string; sealed: boolean }
interface StoreFile { version: 1; senderId: string; receivers: Record<string, StoredReceiver> }

const ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Remembers TVs that issued this sender a trust token, so the PIN is only needed once. */
export class TrustStore {
  private data: StoreFile;

  constructor(private readonly filePath: string, private readonly protector: SecretProtector | null) {
    this.data = this.load();
  }

  get senderId(): string { return this.data.senderId; }

  list(): TrustedReceiver[] {
    return Object.entries(this.data.receivers)
      .map(([receiverId, value]) => ({ receiverId, name: value.name, pairedAt: value.pairedAt }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  has(receiverId: string): boolean { return Object.hasOwn(this.data.receivers, receiverId); }

  token(receiverId: string): Uint8Array | null {
    const entry = this.data.receivers[receiverId];
    if (!entry) return null;
    try {
      const hex = entry.sealed ? this.protector?.decrypt(Buffer.from(entry.token, "base64")) : entry.token;
      if (!hex || !/^[0-9a-f]{64}$/.test(hex)) return null;
      return new Uint8Array(Buffer.from(hex, "hex"));
    } catch { return null; }
  }

  remember(receiverId: string, name: string, token: Uint8Array): void {
    if (!ID_PATTERN.test(receiverId) || token.byteLength !== 32) throw new Error("Invalid trust token from receiver");
    const hex = Buffer.from(token).toString("hex");
    const canSeal = this.protector?.isAvailable() ?? false;
    this.data.receivers[receiverId] = {
      name: name.slice(0, 80) || "LanCast TV",
      pairedAt: Date.now(),
      token: canSeal ? this.protector!.encrypt(hex).toString("base64") : hex,
      sealed: canSeal,
    };
    this.save();
  }

  forget(receiverId: string): void {
    if (!this.has(receiverId)) return;
    delete this.data.receivers[receiverId];
    this.save();
  }

  forgetAll(): void {
    this.data.receivers = {};
    this.save();
  }

  private load(): StoreFile {
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<StoreFile>;
      if (parsed.version === 1 && typeof parsed.senderId === "string" && ID_PATTERN.test(parsed.senderId) && parsed.receivers && typeof parsed.receivers === "object") {
        const receivers: Record<string, StoredReceiver> = {};
        for (const [id, value] of Object.entries(parsed.receivers)) {
          if (ID_PATTERN.test(id) && value && typeof value.token === "string" && typeof value.name === "string") {
            receivers[id] = { name: value.name, pairedAt: Number(value.pairedAt) || 0, token: value.token, sealed: value.sealed === true };
          }
        }
        return { version: 1, senderId: parsed.senderId, receivers };
      }
    } catch { /* First run or unreadable file: start fresh. */ }
    const fresh: StoreFile = { version: 1, senderId: randomUUID(), receivers: {} };
    this.data = fresh;
    this.save();
    return fresh;
  }

  private save(): void {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      writeFileSync(temporary, JSON.stringify(this.data, null, 2), { encoding: "utf8", mode: 0o600 });
      renameSync(temporary, this.filePath);
    } catch { /* Trust is a convenience; pairing with the PIN still works. */ }
  }
}
