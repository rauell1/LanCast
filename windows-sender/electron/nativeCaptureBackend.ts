import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface NativeCaptureCapabilities {
  platform: NodeJS.Platform;
  /** The capture path LanCast actually uses today. */
  videoBackend: "Electron desktop capture + WebCodecs";
  audioBackend: "System audio loopback (all apps)" | "No system audio capture";
  /** Per-app audio capture (e.g. WASAPI process loopback) is not implemented yet. */
  perAppAudioSupported: false;
  virtualDisplayDriver: {
    installed: boolean;
    driverName: string;
    setupHint: string;
  };
  gamepadBackend: {
    driverName: string;
    installed: boolean;
    setupHint: string;
  };
}

export interface AudioAppTarget {
  id: string;
  name: string;
  category: "system" | "browser" | "media" | "game";
}

const NOT_USED_YET = "LanCast does not use it yet; extending the desktop to the TV is planned.";
const GAMEPAD_NOT_USED_YET =
  "Remote input from the TV is shown in LanCast as a preview only; it does not control this PC yet.";

/**
 * Reports the capture backends LanCast really uses, and whether optional drivers that
 * planned features will need (an IDD virtual display, ViGEmBus) are present. Detection
 * only: no driver is used yet. See ROADMAP.md.
 */
export async function probeNativeCaptureCapabilities(
  platform: NodeJS.Platform = process.platform,
): Promise<NativeCaptureCapabilities> {
  let vddInstalled = false;
  let vigemInstalled = false;
  if (platform === "win32") {
    try {
      const { stdout } = await execFileAsync("pnputil", ["/enum-devices", "/connected"], { timeout: 2500 });
      vddInstalled = /Virtual Display|IddSampleDriver|MttVDD|SudoMaker/i.test(stdout);
      vigemInstalled = /ViGEm|Nefarius Virtual Gamepad/i.test(stdout);
    } catch { /* Fallback to false when pnputil is unavailable */ }
  }

  const desktop = platform === "win32" || platform === "darwin" || platform === "linux";
  return {
    platform,
    videoBackend: "Electron desktop capture + WebCodecs",
    audioBackend: desktop ? "System audio loopback (all apps)" : "No system audio capture",
    perAppAudioSupported: false,
    virtualDisplayDriver: {
      installed: vddInstalled,
      driverName: vddInstalled ? "IDD virtual display driver detected" : "Not available yet",
      setupHint: NOT_USED_YET,
    },
    gamepadBackend: {
      driverName: vigemInstalled ? "ViGEmBus detected" : "Not available yet",
      installed: vigemInstalled,
      setupHint: GAMEPAD_NOT_USED_YET,
    },
  };
}

/** Only whole-system audio can be captured today; per-app targets are planned. */
export function listAudioAppTargets(): AudioAppTarget[] {
  return [{ id: "system", name: "All system audio", category: "system" }];
}
