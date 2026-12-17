import { decodeHidEvent, type HidInputEvent } from "../shared/hidInput";

/**
 * Security-gated dispatcher for incoming TV gamepad, keyboard, and mouse HID events.
 * Input injection is disabled by default and rate-limited to protect the host desktop.
 */
export class HidInputRouter {
  private enabled = false;
  private eventCount = 0;
  private windowStartMs = Date.now();
  private readonly maxEventsPerSecond = 250;

  constructor(private readonly onEvent: (event: HidInputEvent) => void = () => undefined) {}

  setEnabled(value: boolean): void {
    this.enabled = value;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  ingestPacket(payload: Uint8Array): HidInputEvent | null {
    if (!this.enabled) return null;
    const now = Date.now();
    if (now - this.windowStartMs >= 1_000) {
      this.windowStartMs = now;
      this.eventCount = 0;
    }
    if (this.eventCount >= this.maxEventsPerSecond) return null;
    this.eventCount += 1;
    const decoded = decodeHidEvent(payload);
    this.onEvent(decoded);
    return decoded;
  }
}
