import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface VirtualDisplayConfig {
  enabled: boolean;
  width: number;
  height: number;
  refreshHz: number;
  driverAvailable: boolean;
  statusMessage: string;
}

/**
 * Coordinates an optional Windows Indirect Display Driver (IDD / Virtual Display Driver)
 * so the Android TV can act as an extended wireless 2nd monitor matched to its native resolution.
 */
export class VirtualDisplayManager {
  private state: VirtualDisplayConfig = {
    enabled: false,
    width: 1920,
    height: 1080,
    refreshHz: 60,
    driverAvailable: false,
    statusMessage: "Extended display idle",
  };

  getState(): VirtualDisplayConfig {
    return { ...this.state };
  }

  async detectDriver(): Promise<boolean> {
    if (process.platform !== "win32") {
      this.state = {
        ...this.state,
        driverAvailable: false,
        statusMessage: "Virtual Display Driver requires Windows 10/11 IDD (using mirrored display mode).",
      };
      return false;
    }
    try {
      const { stdout } = await execFileAsync("pnputil", ["/enum-devices", "/class", "Display"], { timeout: 3000 });
      const found = /Virtual Display|IddSampleDriver|MttVDD|SudoMaker/i.test(stdout);
      this.state = {
        ...this.state,
        driverAvailable: found,
        statusMessage: found
          ? "Windows Indirect Display Driver detected"
          : "Install a Windows IDD Virtual Display Driver to extend your desktop wirelessly.",
      };
      return found;
    } catch {
      this.state = { ...this.state, driverAvailable: false };
      return false;
    }
  }

  async setExtended(enabled: boolean, width: number, height: number, refreshHz: number): Promise<VirtualDisplayConfig> {
    const targetW = Math.min(3840, Math.max(1280, Math.round(width)));
    const targetH = Math.min(2160, Math.max(720, Math.round(height)));
    const targetHz = refreshHz === 120 ? 120 : refreshHz === 30 ? 30 : 60;
    if (enabled && !this.state.driverAvailable) {
      await this.detectDriver();
      if (!this.state.driverAvailable) {
        this.state = {
          ...this.state,
          enabled: false,
          width: targetW,
          height: targetH,
          refreshHz: targetHz,
          statusMessage:
            "No Windows Virtual Display Driver (IDD) detected on this PC — casting your active display in mirror mode instead.",
        };
        return this.getState();
      }
    }
    this.state = {
      ...this.state,
      enabled,
      width: targetW,
      height: targetH,
      refreshHz: targetHz,
      statusMessage: enabled
        ? `Extended wireless display active (${targetW}×${targetH} @ ${targetHz} Hz)`
        : "Extended display disabled",
    };
    return this.getState();
  }
}
