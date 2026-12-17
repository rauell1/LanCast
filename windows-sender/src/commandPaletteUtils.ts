export interface PaletteCommand {
  id: string;
  label: string;
  category: "Connection" | "Stream" | "Quality" | "Navigation";
  keywords: string;
  shortcut?: string;
  disabled?: boolean;
  detail?: string;
}

/**
 * Ranks and filters command palette entries by case-insensitive substring and token matching.
 * Exact label prefix matches rank highest, followed by label substring, then category/keyword matches.
 */
export function filterPaletteCommands(commands: readonly PaletteCommand[], rawQuery: string): PaletteCommand[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...commands];

  const tokens = query.split(/\s+/).filter(Boolean);
  const scored: Array<{ cmd: PaletteCommand; score: number }> = [];

  for (const cmd of commands) {
    const label = cmd.label.toLowerCase();
    const haystack = `${label} ${cmd.category.toLowerCase()} ${cmd.keywords.toLowerCase()} ${(cmd.detail ?? "").toLowerCase()}`;
    if (!tokens.every((token) => haystack.includes(token))) continue;

    let score = 0;
    if (label.startsWith(query)) score += 100;
    else if (label.includes(query)) score += 60;
    if (cmd.category.toLowerCase().startsWith(query)) score += 25;
    if (!cmd.disabled) score += 10;
    scored.push({ cmd, score });
  }

  scored.sort((a, b) => b.score - a.score || a.cmd.label.localeCompare(b.cmd.label));
  return scored.map((entry) => entry.cmd);
}

/**
 * Formats an elapsed duration in seconds as MM:SS or H:MM:SS for tabular live session timers.
 */
export function formatElapsedDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface PinValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Validates manual connection inputs before calling the pairing handshake so the UI can guide the user inline.
 */
export function validateConnectInputs(host: string, pin: string, isTrusted: boolean): PinValidationResult {
  const cleanHost = host.trim();
  if (!cleanHost) {
    return { valid: false, reason: "Select a discovered TV or enter its IP address." };
  }
  const cleanPin = pin.trim();
  if (!isTrusted && !/^\d{4}$/.test(cleanPin)) {
    return {
      valid: false,
      reason: cleanPin.length === 0
        ? "Enter the 4-digit PIN displayed on your TV screen."
        : "Pairing PIN must be exactly 4 digits.",
    };
  }
  if (cleanPin.length > 0 && !/^\d{4}$/.test(cleanPin)) {
    return { valid: false, reason: "Pairing PIN must be exactly 4 digits." };
  }
  return { valid: true };
}

/**
 * Clamps a pointer delta into safe signed HID mouse motion range (-127..127 per packet).
 */
export function clampTrackpadDelta(delta: number): number {
  if (!Number.isFinite(delta)) return 0;
  return Math.max(-127, Math.min(127, Math.round(delta)));
}
