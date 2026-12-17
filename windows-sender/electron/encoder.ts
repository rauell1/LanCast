import { desktopCapturer } from "electron";
import type { CaptureSource } from "../src/types";

/** Main-process broker for Electron's display-media request handler. */
export class CaptureSourceController {
  private selectedSourceId = "";
  private includeSystemAudio = false;

  async listSources(): Promise<CaptureSource[]> {
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: true,
    });
    let screenCounter = 0;
    const mapped: CaptureSource[] = [];
    for (const source of sources) {
      const isScreen = source.id.startsWith("screen:");
      const name = source.name?.trim() || (isScreen ? `Display ${screenCounter + 1}` : "Application window");
      // Skip LanCast's own window so users do not accidentally create an infinite mirror.
      if (!isScreen && name === "LanCast") continue;
      const thumb = source.thumbnail && !source.thumbnail.isEmpty() ? source.thumbnail.toDataURL() : undefined;
      const icon = source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : undefined;
      // Skip invisible / empty helper windows that have no preview thumbnail.
      if (!isScreen && !thumb) continue;
      if (isScreen) screenCounter += 1;
      mapped.push({
        id: source.id,
        name,
        kind: isScreen ? "screen" : "window",
        thumbnail: thumb,
        appIcon: icon,
        displayIndex: isScreen ? screenCounter : undefined,
      });
    }
    return mapped;
  }

  configure(sourceId: string, includeSystemAudio: boolean): void {
    if (!sourceId || sourceId.length > 512 || /[\r\n\0]/.test(sourceId)) throw new Error("Select a valid screen or window first.");
    this.selectedSourceId = sourceId;
    this.includeSystemAudio = includeSystemAudio;
  }

  async resolveDisplayRequest(callback: (response: any) => void): Promise<void> {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 1, height: 1 } });
      const selected =
        sources.find((source) => source.id === this.selectedSourceId) ??
        sources.find((source) => source.id.startsWith("screen:")) ??
        sources[0];
      if (!selected) {
        callback({});
        return;
      }
      callback({ video: selected, ...(this.includeSystemAudio ? { audio: "loopbackWithMute" } : {}) });
    } catch {
      callback({});
    }
  }
}
