import { codecCandidates, codecStrings } from "../codecs";
import type { HdrMode, StreamSettings, VideoCodecName } from "../types";
import type { EncoderConfigLike, EncoderConstructorLike } from "./webcodecsTypes";

/** Results of `VideoEncoder.isConfigSupported`, kept for the life of the renderer. */
const supportCache = new Map<string, boolean>();

/** Test hook: forget cached support results. */
export function clearEncoderSupportCache(): void {
  supportCache.clear();
}

export interface EncoderSelection {
  config: EncoderConfigLike;
  codec: VideoCodecName;
}

/**
 * Finds the first encoder configuration this machine supports, trying codecs in the order
 * [codecCandidates] gives (the user's preference, limited to what the TV can decode), each
 * codec's profile strings, and hardware before software (software only for H.264).
 * Returns null when nothing is supported.
 */
export async function selectVideoEncoderConfig(
  Encoder: Pick<EncoderConstructorLike, "isConfigSupported">,
  settings: Pick<StreamSettings, "codec" | "resolution" | "fps" | "bitrateMbps" | "lowLatency">,
  receiverCodecs: readonly VideoCodecName[],
  width: number,
  height: number,
  hdrMode: HdrMode,
): Promise<EncoderSelection | null> {
  for (const codec of codecCandidates(settings.codec, receiverCodecs, hdrMode)) {
    const accelerations = codec === "h264" ? (["prefer-hardware", "prefer-software"] as const) : (["prefer-hardware"] as const);
    for (const codecStr of codecStrings(codec, settings.resolution, settings.fps, hdrMode)) {
      const baseConfig: Omit<EncoderConfigLike, "hardwareAcceleration"> = {
        codec: codecStr,
        width,
        height,
        bitrate: Math.round(settings.bitrateMbps * 1_000_000),
        framerate: settings.fps,
        latencyMode: settings.lowLatency ? "realtime" : "quality",
        bitrateMode: settings.lowLatency ? "constant" : "variable",
        ...(codec === "h265" ? { hevc: { format: "annexb" as const } } : codec === "h264" ? { avc: { format: "annexb" as const } } : {}),
      };
      for (const hardwareAcceleration of accelerations) {
        const candidate = { ...baseConfig, hardwareAcceleration };
        const cacheKey = `${candidate.codec}|${candidate.width}x${candidate.height}|${candidate.framerate}|${candidate.latencyMode}|${candidate.bitrateMode}|${hardwareAcceleration}`;
        const cached = supportCache.get(cacheKey);
        if (cached === true) return { config: candidate, codec };
        if (cached === false) continue;
        try {
          const supported = (await Encoder.isConfigSupported(candidate)).supported;
          supportCache.set(cacheKey, supported);
          if (supported) return { config: candidate, codec };
        } catch {
          supportCache.set(cacheKey, false);
        }
      }
    }
  }
  return null;
}
