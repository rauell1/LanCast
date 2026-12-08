import { describe, expect, it } from "vitest";
import { applyTvProfile, saveTvProfile } from "../src/tvProfiles";
import type { StreamSettings } from "../src/types";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

const baseSettings: StreamSettings = {
  resolution: 1080,
  fps: 60,
  bitrateMbps: 14,
  lowLatency: true,
  systemAudio: true,
  adaptive: true,
  codec: "auto",
  audioCodec: "auto",
  allow4k: false,
  autoStart: true,
  allowRemoteMute: true,
};

describe("per-TV remembered quality profiles", () => {
  it("saves and restores distinct profiles per receiverId", () => {
    const storage = makeMemoryStorage();
    saveTvProfile("living-room-tv", { ...baseSettings, resolution: 2160, allow4k: true, bitrateMbps: 35, audioCodec: "opus_510" }, storage);
    saveTvProfile("bedroom-tv", { ...baseSettings, resolution: 720, fps: 30, bitrateMbps: 8 }, storage);

    const living = applyTvProfile("living-room-tv", baseSettings, storage);
    expect(living.matched).toBe(true);
    expect(living.settings.resolution).toBe(2160);
    expect(living.settings.allow4k).toBe(true);
    expect(living.settings.bitrateMbps).toBe(35);
    expect(living.settings.audioCodec).toBe("opus_510");

    const bedroom = applyTvProfile("bedroom-tv", baseSettings, storage);
    expect(bedroom.matched).toBe(true);
    expect(bedroom.settings.resolution).toBe(720);
    expect(bedroom.settings.fps).toBe(30);
    expect(bedroom.settings.bitrateMbps).toBe(8);

    const unknown = applyTvProfile("guest-tv", baseSettings, storage);
    expect(unknown.matched).toBe(false);
    expect(unknown.settings).toEqual(baseSettings);
  });
});
