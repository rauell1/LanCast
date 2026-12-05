import { desktopCapturer } from "electron";
import type { CaptureSource } from "../src/types";

/** Main-process broker for Electron's display-media request handler. */
export class CaptureSourceController {
  private selectedSourceId = "";
  private includeSystemAudio = false;

  async listSources(): Promise<CaptureSource[]> {
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 160, height: 90 },
      fetchWindowIcons: false,
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name || (source.id.startsWith("screen:") ? "Display" : "Application window"),
      kind: source.id.startsWith("screen:") ? "screen" : "window",
    }));
  }

  configure(sourceId: string, includeSystemAudio: boolean): void {
    if (!sourceId || sourceId.length > 512 || /[\r\n\0]/.test(sourceId)) throw new Error("Select a valid screen or window first.");
    this.selectedSourceId = sourceId;
    this.includeSystemAudio = includeSystemAudio;
  }

  async resolveDisplayRequest(callback: (response: any) => void): Promise<void> {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 1, height: 1 } });
      const selected = sources.find((source) => source.id === this.selectedSourceId);
      if (!selected) {
        callback({});
        return;
      }
      callback({ video: selected, ...(this.includeSystemAudio ? { audio: "loopback" } : {}) });
    } catch {
      callback({});
    }
  }
}
