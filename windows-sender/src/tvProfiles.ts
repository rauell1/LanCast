import type { StreamSettings } from "./types";

const STORAGE_KEY = "lancast.tvProfiles.v1";

export type TvProfileMap = Record<string, Partial<StreamSettings>>;

/** Loads the per-TV settings map from localStorage (or a custom storage adapter for tests). */
export function loadTvProfiles(storage: Pick<Storage, "getItem"> = window.localStorage): TvProfileMap {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as TvProfileMap;
  } catch {
    return {};
  }
}

/** Saves the settings profile for a specific TV receiverId. */
export function saveTvProfile(
  receiverId: string,
  settings: StreamSettings,
  storage: Pick<Storage, "getItem" | "setItem"> = window.localStorage,
): TvProfileMap {
  if (!receiverId) return loadTvProfiles(storage);
  const profiles = loadTvProfiles(storage);
  profiles[receiverId] = {
    resolution: settings.resolution,
    fps: settings.fps,
    bitrateMbps: settings.bitrateMbps,
    lowLatency: settings.lowLatency,
    systemAudio: settings.systemAudio,
    adaptive: settings.adaptive,
    codec: settings.codec,
    audioCodec: settings.audioCodec,
    allow4k: settings.allow4k,
    allowRemoteMute: settings.allowRemoteMute,
  };
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(profiles));
  } catch { /* Ignore quota errors */ }
  return profiles;
}

/** Merges a TV's saved profile (if any) on top of the current settings baseline. */
export function applyTvProfile(
  receiverId: string,
  baseline: StreamSettings,
  storage: Pick<Storage, "getItem"> = window.localStorage,
): { settings: StreamSettings; matched: boolean } {
  if (!receiverId) return { settings: baseline, matched: false };
  const profiles = loadTvProfiles(storage);
  const saved = profiles[receiverId];
  if (!saved || typeof saved !== "object") return { settings: baseline, matched: false };
  const allow4k = typeof saved.allow4k === "boolean" ? saved.allow4k : baseline.allow4k;
  const rawRes = saved.resolution ?? baseline.resolution;
  const resolution = rawRes === 2160 && !allow4k ? 1080 : rawRes;
  return {
    matched: true,
    settings: {
      ...baseline,
      ...saved,
      allow4k,
      resolution,
    },
  };
}
