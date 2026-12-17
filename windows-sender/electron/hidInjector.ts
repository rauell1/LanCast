import { decodeHidEvent, type GamepadInputEvent, type HidInputEvent } from "../shared/hidInput";

export interface VirtualGamepadSlot {
  padIndex: number;
  buttonsMask: number;
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  lt: number;
  rt: number;
  lastUpdatedMs: number;
}

/**
 * Security-gated dispatcher for incoming TV gamepad, keyboard, and mouse HID events.
 * Tracks up to 4 virtual XInput/ViGEm gamepad slots and rate-limits injection to protect the host desktop.
 */
export class HidInputRouter {
  private enabled = false;
  private eventCount = 0;
  private windowStartMs = Date.now();
  private readonly maxEventsPerSecond = 250;
  private readonly gamepads = new Map<number, VirtualGamepadSlot>();

  constructor(private readonly onEvent: (event: HidInputEvent) => void = () => undefined) {}

  setEnabled(value: boolean): void {
    this.enabled = value;
    if (!value) this.gamepads.clear();
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  getActiveGamepads(): VirtualGamepadSlot[] {
    return Array.from(this.gamepads.values()).map((slot) => ({ ...slot }));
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
    if (decoded.kind === "gamepad") {
      this.updateGamepadSlot(decoded, now);
    }
    this.onEvent(decoded);
    return decoded;
  }

  private updateGamepadSlot(event: GamepadInputEvent, now: number): void {
    this.gamepads.set(event.padIndex, {
      padIndex: event.padIndex,
      buttonsMask: event.buttonsMask,
      lx: event.lx,
      ly: event.ly,
      rx: event.rx,
      ry: event.ry,
      lt: event.lt,
      rt: event.rt,
      lastUpdatedMs: now,
    });
  }
}
