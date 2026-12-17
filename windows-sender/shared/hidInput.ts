/**
 * LanCast Protocol v3 — Bidirectional HID Input Forwarding (TV -> PC).
 * Compact binary wire encoding for Bluetooth gamepads, keyboards, and mice attached to Android TV.
 */

export const HID_KIND = {
  GAMEPAD: 1,
  MOUSE: 2,
  KEY: 3,
} as const;

export interface GamepadInputEvent {
  kind: "gamepad";
  padIndex: number;
  /** 16-bit XInput-style button bitmask (A=1, B=2, X=4, Y=8, LB=16, RB=32, Back=64, Start=128, DPAD=256..2048). */
  buttonsMask: number;
  /** Normalized analog axes in [-1, 1]. */
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  /** Normalized triggers in [0, 1]. */
  lt: number;
  rt: number;
}

export interface MouseInputEvent {
  kind: "mouse";
  dx: number;
  dy: number;
  wheelY: number;
  /** Bit 0 = left, bit 1 = right, bit 2 = middle. */
  buttonsMask: number;
}

export interface KeyInputEvent {
  kind: "key";
  /** Standard USB HID / DOM KeyboardEvent.code string (e.g. "KeyW", "Enter", "Space"). */
  code: string;
  pressed: boolean;
  /** Bit 0 = Shift, bit 1 = Ctrl, bit 2 = Alt, bit 3 = Meta. */
  modifiers: number;
}

export type HidInputEvent = GamepadInputEvent | MouseInputEvent | KeyInputEvent;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function encodeHidEvent(event: HidInputEvent): Uint8Array {
  if (event.kind === "gamepad") {
    const out = new Uint8Array(14);
    const view = new DataView(out.buffer);
    view.setUint8(0, HID_KIND.GAMEPAD);
    view.setUint8(1, event.padIndex & 0x0f);
    view.setUint16(2, event.buttonsMask & 0xffff, false);
    view.setInt16(4, Math.round(clamp(event.lx, -1, 1) * 32767), false);
    view.setInt16(6, Math.round(clamp(event.ly, -1, 1) * 32767), false);
    view.setInt16(8, Math.round(clamp(event.rx, -1, 1) * 32767), false);
    view.setInt16(10, Math.round(clamp(event.ry, -1, 1) * 32767), false);
    view.setUint8(12, Math.round(clamp(event.lt, 0, 1) * 255));
    view.setUint8(13, Math.round(clamp(event.rt, 0, 1) * 255));
    return out;
  }
  if (event.kind === "mouse") {
    const out = new Uint8Array(8);
    const view = new DataView(out.buffer);
    view.setUint8(0, HID_KIND.MOUSE);
    view.setUint8(1, event.buttonsMask & 0xff);
    view.setInt16(2, clamp(Math.round(event.dx), -32767, 32767), false);
    view.setInt16(4, clamp(Math.round(event.dy), -32767, 32767), false);
    view.setInt16(6, clamp(Math.round(event.wheelY), -32767, 32767), false);
    return out;
  }
  const codeBytes = new TextEncoder().encode(event.code.slice(0, 32));
  const out = new Uint8Array(4 + codeBytes.byteLength);
  out[0] = HID_KIND.KEY;
  out[1] = event.pressed ? 1 : 0;
  out[2] = event.modifiers & 0x0f;
  out[3] = codeBytes.byteLength;
  out.set(codeBytes, 4);
  return out;
}

export function decodeHidEvent(bytes: Uint8Array): HidInputEvent {
  if (bytes.byteLength < 4) throw new Error("HID input payload is truncated");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = view.getUint8(0);
  if (kind === HID_KIND.GAMEPAD) {
    if (bytes.byteLength < 14) throw new Error("Gamepad HID packet is truncated");
    return {
      kind: "gamepad",
      padIndex: view.getUint8(1),
      buttonsMask: view.getUint16(2, false),
      lx: Math.round((view.getInt16(4, false) / 32767) * 1000) / 1000,
      ly: Math.round((view.getInt16(6, false) / 32767) * 1000) / 1000,
      rx: Math.round((view.getInt16(8, false) / 32767) * 1000) / 1000,
      ry: Math.round((view.getInt16(10, false) / 32767) * 1000) / 1000,
      lt: Math.round((view.getUint8(12) / 255) * 1000) / 1000,
      rt: Math.round((view.getUint8(13) / 255) * 1000) / 1000,
    };
  }
  if (kind === HID_KIND.MOUSE) {
    if (bytes.byteLength < 8) throw new Error("Mouse HID packet is truncated");
    return {
      kind: "mouse",
      buttonsMask: view.getUint8(1),
      dx: view.getInt16(2, false),
      dy: view.getInt16(4, false),
      wheelY: view.getInt16(6, false),
    };
  }
  if (kind === HID_KIND.KEY) {
    const codeLen = view.getUint8(3);
    if (bytes.byteLength < 4 + codeLen) throw new Error("Key HID packet is truncated");
    const code = new TextDecoder().decode(bytes.subarray(4, 4 + codeLen));
    return {
      kind: "key",
      pressed: view.getUint8(1) === 1,
      modifiers: view.getUint8(2),
      code,
    };
  }
  throw new Error(`Unsupported HID input kind: ${kind}`);
}

export function describeHidEvent(event: HidInputEvent): string {
  if (event.kind === "gamepad") {
    const active: string[] = [];
    const labels = ["A", "B", "X", "Y", "LB", "RB", "Back", "Start", "Up", "Down", "Left", "Right"];
    for (let i = 0; i < labels.length; i++) {
      if ((event.buttonsMask & (1 << i)) !== 0) active.push(labels[i]);
    }
    const btns = active.length ? active.join("+") : "Idle";
    return `Gamepad #${event.padIndex + 1} · ${btns} · L(${event.lx.toFixed(1)}, ${event.ly.toFixed(1)})`;
  }
  if (event.kind === "mouse") {
    const click = (event.buttonsMask & 1) ? "LMB" : (event.buttonsMask & 2) ? "RMB" : "Move";
    return `Mouse · ${click} Δ(${event.dx}, ${event.dy})${event.wheelY ? ` wheel ${event.wheelY}` : ""}`;
  }
  return `Key · ${event.code} (${event.pressed ? "down" : "up"})`;
}
