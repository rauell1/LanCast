import type {
  AudioChannels,
  AudioCodecName,
  AudioCodecPreference,
  CaptureFps,
  CaptureResolution,
  CodecPreference,
  HdrMode,
  VideoCodecName,
} from "./types";

/**
 * WebCodecs codec strings for the chosen codec, output height, frame rate, and HDR mode.
 * For HDR10, prefers 10-bit AV1 / HEVC Main10 profiles with 8-bit fallback when hardware doesn't expose 10-bit WebCodecs.
 */
export function codecStrings(
  codec: VideoCodecName,
  height: CaptureResolution,
  fps: CaptureFps,
  hdrMode: HdrMode = "sdr",
): string[] {
  if (codec === "av1") {
    const level = height >= 2160
      ? (fps >= 60 ? "13" : "12")
      : height >= 1440
        ? (fps >= 120 ? "13" : fps >= 60 ? "12" : "09")
        : height >= 1080
          ? (fps >= 120 ? "12" : fps >= 60 ? "09" : "08")
          : (fps >= 60 ? "08" : "05");
    return hdrMode === "hdr10"
      ? [`av01.0.${level}M.10`, `av01.0.${level}M.08`]
      : [`av01.0.${level}M.08`];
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
  // Main10 profile (profile_idc=2) when HDR10 is requested, falling back to Main (profile_idc=1).
  return hdrMode === "hdr10"
    ? [`hvc1.2.4.L${level}.B0`, `hvc1.1.6.L${level}.B0`]
    : [`hvc1.1.6.L${level}.B0`];
}

/** Primary WebCodecs codec string for the chosen codec, output height, frame rate, and HDR mode. */
export function codecString(
  codec: VideoCodecName,
  height: CaptureResolution,
  fps: CaptureFps,
  hdrMode: HdrMode = "sdr",
): string {
  return codecStrings(codec, height, fps, hdrMode)[0];
}

/** Codecs to try, best first, given the user's preference, TV capabilities, and HDR mode. */
export function codecCandidates(
  preference: CodecPreference,
  receiverCodecs: readonly VideoCodecName[],
  hdrMode: HdrMode = "sdr",
): VideoCodecName[] {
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
  if (hdrMode === "hdr10") {
    const hdrOrder: VideoCodecName[] = [];
    if (hasAv1) hdrOrder.push("av1");
    if (hasH265) hdrOrder.push("h265");
    hdrOrder.push("h264");
    return hdrOrder;
  }
  // SDR Auto mode: prefer H.264 Annex-B first for universal Windows 11 + Android TV MediaCodec reliability,
  // falling back to H.265 / AV1 only if H.264 is unavailable.
  const autoOrder: VideoCodecName[] = ["h264"];
  if (hasH265) autoOrder.push("h265");
  if (hasAv1) autoOrder.push("av1");
  return autoOrder;
}

export function codecLabel(codec: VideoCodecName, hdrMode: HdrMode = "sdr"): string {
  const base = codec === "av1" ? "AV1" : codec === "h265" ? "H.265 (HEVC)" : "H.264";
  return hdrMode === "hdr10" ? `${base} · HDR10 10-bit` : base;
}

/** Audio codecs to try, best first, given the user's preference and what the TV can decode. */
export function audioCodecCandidates(preference: AudioCodecPreference, receiverAudioCodecs: readonly AudioCodecName[]): AudioCodecName[] {
  const supported = receiverAudioCodecs.length ? receiverAudioCodecs : (["pcm_s16le"] as const);
  if (preference === "pcm_s24le") return supported.includes("pcm_s24le") ? ["pcm_s24le", "pcm_s16le"] : ["pcm_s16le"];
  if (preference === "pcm_s16le") return ["pcm_s16le"];
  return supported.includes("opus") ? ["opus", "pcm_s16le"] : ["pcm_s16le"];
}

export function audioCodecLabel(codec: AudioCodecName, opusBitrateKbps = 256, channels: AudioChannels = 2): string {
  const ch = channels === 8 ? "7.1 Surround" : channels === 6 ? "5.1 Surround" : "Stereo";
  if (codec === "pcm_s24le") return `Lossless PCM 24-bit · ${ch}`;
  if (codec === "opus") return opusBitrateKbps >= 500 ? `Opus 510 kbps Studio · ${ch}` : `Opus 256 kbps Hi-Fi · ${ch}`;
  return `Lossless PCM 16-bit · ${ch}`;
}
