import type { CodecPreference, VideoCodecName } from "./types";

/** WebCodecs codec string for the chosen codec, output height and frame rate. */
export function codecString(codec: VideoCodecName, height: 540 | 720 | 1080, fps: 30 | 60): string {
  if (codec === "h264") {
    // Constrained Baseline; level 3.1 (1F), 3.2 (20), 4.0 (28) or 4.2 (2A).
    const level = height === 1080 ? (fps === 60 ? "2A" : "28") : fps === 60 ? "20" : "1F";
    return `avc1.4200${level}`;
  }
  // HEVC Main profile, Main tier. Level x 30: 3.1 = 93, 4.0 = 120, 4.1 = 123.
  const level = height === 1080 ? (fps === 60 ? 123 : 120) : height === 720 && fps === 60 ? 120 : 93;
  return `hvc1.1.6.L${level}.B0`;
}

/** Codecs to try, best first, given the user's preference and what the TV can decode. */
export function codecCandidates(preference: CodecPreference, receiverCodecs: readonly VideoCodecName[]): VideoCodecName[] {
  const supported = receiverCodecs.length ? receiverCodecs : (["h264"] as const);
  if (preference === "h264") return ["h264"];
  if (preference === "h265") return supported.includes("h265") ? ["h265", "h264"] : ["h264"];
  return supported.includes("h265") ? ["h265", "h264"] : ["h264"];
}

export function codecLabel(codec: VideoCodecName): string {
  return codec === "h265" ? "H.265 (HEVC)" : "H.264";
}
