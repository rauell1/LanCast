import type { CaptureSource, StreamSettings } from "../src/types";

export type AutoProfileId = "gaming" | "cinema" | "office";

export interface AutoProfileMatch {
  id: AutoProfileId;
  label: string;
  reason: string;
  patch: Partial<StreamSettings>;
}

const GAME_RE = /\b(steam|xbox|epic games|valorant|cyberpunk|elden ring|minecraft|fortnite|retroarch|dolphin|rpcs3|game|dota|counter-strike|cs2|apex|league of legends|halo|forza|switch)\b/i;
const CINEMA_RE = /\b(vlc|mpv|media player|plex|jellyfin|kodi|netflix|prime video|disney|apple tv|youtube|hdr|cinema|movie|blu-ray|potplayer)\b/i;
const OFFICE_RE = /\b(code|visual studio|intellij|word|excel|powerpoint|keynote|slides|docs|sheets|notion|figma|slack|teams|zoom|terminal|powershell|dashboard|browser|chrome|edge|firefox)\b/i;

/**
 * Classifies a capture source (window title or display name) into an optimal
 * LanCast Protocol v3 streaming profile for automatic preset switching.
 */
export function matchAutoProfile(
  source: Pick<CaptureSource, "name" | "kind" | "isVirtualDisplay">,
  allow4k: boolean,
): AutoProfileMatch | null {
  const name = source.name.trim();
  if (!name) return null;

  if (GAME_RE.test(name)) {
    return {
      id: "gaming",
      label: "Gaming 120Hz · UDP",
      reason: `Matched game window "${name}"`,
      patch: {
        resolution: 1080,
        fps: 120,
        bitrateMbps: 24,
        lowLatency: true,
        transport: "udp-fec",
        codec: "auto",
        hdrMode: "sdr",
        audioChannels: 2,
        audioCodec: "opus",
      },
    };
  }

  if (CINEMA_RE.test(name)) {
    return {
      id: "cinema",
      label: allow4k ? "Cinema 4K · Hi-Fi audio" : "Cinema · Hi-Fi audio",
      reason: `Matched media player "${name}"`,
      patch: {
        resolution: allow4k ? 2160 : 1080,
        fps: 60,
        bitrateMbps: allow4k ? 32 : 20,
        lowLatency: false,
        transport: "udp-fec",
        codec: "h265",
        hdrMode: "sdr",
        audioChannels: 2,
        audioCodec: "opus_510",
      },
    };
  }

  if (source.isVirtualDisplay || OFFICE_RE.test(name)) {
    return {
      id: "office",
      label: "Office Sharp Text",
      reason: source.isVirtualDisplay ? "Extended wireless desktop" : `Matched productivity window "${name}"`,
      patch: {
        resolution: 1080,
        fps: 30,
        bitrateMbps: 10,
        lowLatency: false,
        transport: "auto",
        hdrMode: "sdr",
        audioChannels: 2,
      },
    };
  }

  return null;
}
