import type { AudioCodecName, AudioCodecPreference, CaptureFps, CaptureResolution, CodecPreference, VideoCodecName } from "./types";

/**
 * WebCodecs codec strings for the chosen codec, output height, and frame rate.
 * For H.264, returns High profile first (sharper detail, CABAC) with Constrained Baseline as fallback.
 */
export function codecStrings(codec: VideoCodecName, height: CaptureResolution, fps: CaptureFps): string[] {
  if (codec === "av1") {
    const level = height >= 2160
      ? (fps >= 60 ? "13" : "12")
      : height >= 1440
        ? (fps >= 120 ? "13" : fps >= 60 ? "12" : "09")
        : height >= 1080
          ? (fps >= 120 ? "12" : fps >= 60 ? "09" : "08")
          : (fps >= 60 ? "08" : "05");
    return [`av01.0.${level}M.08`];
  }
  if (codec === "h264") {
    let level: string;
    if (height >= 2160) level = fps >= 60 ? "34" : "33";
    else if (height >= 1440) level = fps >= 60 ? "33" : "32";
    else if (height === 1080 && fps >= 120) level = "33";
    else level = height === 1080 ? (fps === 60 ? "2A" : "28") : fps >= 60 ? "20" : "1F";
    // Prefer High profile (6400xx) for better compression and text clarity; fall back to Constrained Baseline (4200xx).
    return [`avc1.6400${level}`, `avc1.4200${level}`];
  }
  const level = height >= 2160
    ? (fps >= 60 ? 153 : 150)
    : height >= 1440
      ? (fps >= 120 ? 156 : fps >= 60 ? 150 : 123)
      : height === 1080
        ? (fps >= 120 ? 150 : fps === 60 ? 123 : 120)
        : height === 720 && fps >= 60 ? 120 : 93;
  return [`hvc1.1.6.L${level}.B0`];
}

/** Primary WebCodecs codec string for the chosen codec, output height and frame rate. */
export function codecString(codec: VideoCodecName, height: CaptureResolution, fps: CaptureFps): string {
  return codecStrings(codec, height, fps)[0];
}

/** Codecs to try, best first, given the user's preference and what the TV can decode. */
export function codecCandidates(preference: CodecPreference, receiverCodecs: readonly VideoCodecName[]): VideoCodecName[] {
  const supported = receiverCodecs.length ? receiverCodecs : (["h264"] as const);
  const hasAv1 = supported.includes("av1");
  const hasH265 = supported.includes("h265");
  if (preference === "h264") return ["h264"];
  if (preference === "h265") return hasH265 ? ["h265", "h264"] : ["h264"];
  if (preference === "av1") {
    const order: VideoCodecName[] = [];
    if (hasAv1) order.push("av1");
    if (hasH265) order.push("h265");
    order.push("h264");
    return order;
  }
  // Auto mode: prefer hardware AV1 -> hardware H.265 -> H.264.
  const autoOrder: VideoCodecName[] = [];
  if (hasAv1) autoOrder.push("av1");
  if (hasH265) autoOrder.push("h265");
  autoOrder.push("h264");
  return autoOrder;
}

export function codecLabel(codec: VideoCodecName): string {
  if (codec === "av1") return "AV1";
  return codec === "h265" ? "H.265 (HEVC)" : "H.264";
}

/** Audio codecs to try, best first, given the user's preference and what the TV can decode. */
export function audioCodecCandidates(preference: AudioCodecPreference, receiverAudioCodecs: readonly AudioCodecName[]): AudioCodecName[] {
  const supported = receiverAudioCodecs.length ? receiverAudioCodecs : (["pcm_s16le"] as const);
  if (preference === "pcm_s24le") return supported.includes("pcm_s24le") ? ["pcm_s24le", "pcm_s16le"] : ["pcm_s16le"];
  if (preference === "pcm_s16le") return ["pcm_s16le"];
  return supported.includes("opus") ? ["opus", "pcm_s16le"] : ["pcm_s16le"];
}

export function audioCodecLabel(codec: AudioCodecName, opusBitrateKbps = 256): string {
  if (codec === "pcm_s24le") return "Lossless PCM 24-bit";
  if (codec === "opus") return opusBitrateKbps >= 500 ? "Opus 510 kbps Studio" : "Opus 256 kbps Hi-Fi";
  return "Lossless PCM 16-bit";
}
