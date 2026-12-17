import { it as test } from "vitest";
import assert from "node:assert/strict";
import {
  clampTrackpadDelta,
  filterPaletteCommands,
  formatElapsedDuration,
  validateConnectInputs,
  type PaletteCommand,
} from "../src/commandPaletteUtils";

const SAMPLE_COMMANDS: PaletteCommand[] = [
  { id: "preset-hdr", label: "Apply Cinema HDR10 preset", category: "Quality", keywords: "hdr 10-bit surround 5.1" },
  { id: "pause", label: "Pause / Resume Privacy Shield", category: "Stream", keywords: "mute hide screen", shortcut: "Ctrl+Shift+P" },
  { id: "scan", label: "Scan local network for TVs", category: "Connection", keywords: "discover mdns wifi" },
  { id: "receiver", label: "Switch to Web Receiver", category: "Navigation", keywords: "qr tv browser" },
];

test("filterPaletteCommands ranks prefix matches first and supports multi-token search", () => {
  const hdrMatches = filterPaletteCommands(SAMPLE_COMMANDS, "cinema hdr");
  assert.equal(hdrMatches.length, 1);
  assert.equal(hdrMatches[0].id, "preset-hdr");

  const scanMatches = filterPaletteCommands(SAMPLE_COMMANDS, "scan");
  assert.equal(scanMatches[0].id, "scan");

  const empty = filterPaletteCommands(SAMPLE_COMMANDS, "");
  assert.equal(empty.length, SAMPLE_COMMANDS.length);
});

test("formatElapsedDuration formats MM:SS and H:MM:SS cleanly", () => {
  assert.equal(formatElapsedDuration(0), "00:00");
  assert.equal(formatElapsedDuration(65), "01:05");
  assert.equal(formatElapsedDuration(3661), "1:01:01");
  assert.equal(formatElapsedDuration(-12), "00:00");
});

test("validateConnectInputs enforces 4-digit PIN for untrusted receivers and allows empty PIN for trusted TVs", () => {
  assert.equal(validateConnectInputs("", "4829", false).valid, false);
  assert.equal(validateConnectInputs("192.168.1.45", "", false).valid, false);
  assert.equal(validateConnectInputs("192.168.1.45", "12", false).valid, false);
  assert.equal(validateConnectInputs("192.168.1.45", "4829", false).valid, true);
  assert.equal(validateConnectInputs("192.168.1.45", "", true).valid, true);
});

test("clampTrackpadDelta constrains values to signed 8-bit HID delta range", () => {
  assert.equal(clampTrackpadDelta(42.6), 43);
  assert.equal(clampTrackpadDelta(500), 127);
  assert.equal(clampTrackpadDelta(-999), -127);
  assert.equal(clampTrackpadDelta(Number.NaN), 0);
});
