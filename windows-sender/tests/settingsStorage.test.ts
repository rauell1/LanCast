import { describe, expect, it } from "vitest";
import { initialSettings, parseSavedSettings } from "../src/app/settingsStorage";

const parse = (saved: Record<string, unknown>) => parseSavedSettings(JSON.stringify(saved));

describe("parseSavedSettings", () => {
  it("uses the defaults when nothing or garbage is saved", () => {
    expect(parseSavedSettings(null)).toEqual(initialSettings);
    expect(parseSavedSettings("{not json")).toEqual(initialSettings);
  });

  it("keeps valid choices", () => {
    const s = parse({ resolution: 720, fps: 30, bitrateMbps: 12, codec: "h265", audioCodec: "pcm_s24le", transport: "tcp", lowLatency: true, allowRemoteInput: true });
    expect(s).toMatchObject({ resolution: 720, fps: 30, bitrateMbps: 12, codec: "h265", audioCodec: "pcm_s24le", transport: "tcp", lowLatency: true, allowRemoteInput: true });
  });

  it("clamps and rejects out-of-range values", () => {
    expect(parse({ bitrateMbps: 500 }).bitrateMbps).toBe(100);
    expect(parse({ bitrateMbps: 0.5 }).bitrateMbps).toBe(2);
    expect(parse({ resolution: 999 }).resolution).toBe(initialSettings.resolution);
    expect(parse({ fps: 45 }).fps).toBe(initialSettings.fps);
    expect(parse({ codec: "vp9" }).codec).toBe("auto");
  });

  it("only keeps 4K when 4K is allowed", () => {
    expect(parse({ resolution: 2160 }).resolution).toBe(1080);
    expect(parse({ resolution: 2160, allow4k: true }).resolution).toBe(2160);
  });

  it("loads unbuilt features as what LanCast really does (2.0.5 and #10 migrations)", () => {
    const s = parse({ hdrMode: "hdr10", audioChannels: 6, audioRouting: "app-only", systemAudio: true, captureEngine: "dxgi-native" });
    expect(s.hdrMode).toBe("sdr");
    expect(s.audioChannels).toBe(2);
    expect(s.audioRouting).toBe("system");
    expect(s.captureEngine).toBe("auto");
    expect(parse({ audioRouting: "app-only", systemAudio: false }).audioRouting).toBe("off");
  });
});
