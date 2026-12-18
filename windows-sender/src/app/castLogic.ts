// Pure decisions behind casting, kept out of App.tsx so they can be unit tested.
import { computeSteppedQuality } from "../adaptiveBitrate";
import { audioCodecLabel, codecLabel } from "../codecs";
import type { LastTarget } from "../components/DeviceScanner";
import type { NetworkAdvice } from "../components/LiveStatusPanel";
import type { TelemetryPoint } from "../components/TelemetryChart";
import type { CaptureSession, CaptureStats } from "../encoder";
import type { CaptureResolution, CastStatus, ReceiverDevice, StreamSettings, TrustedReceiver } from "../types";

export const MIN_BITRATE_MBPS = 2;
export const MAX_BITRATE_MBPS = 100;

/** What the status panel shows about a running stream. */
export interface StreamInfo {
  liveBitrate: number;
  activeCodec: string;
  activeAudioCodec: string;
  audioActive: boolean;
  activePipeline: string;
}

export function pipelineLabel(pipeline: CaptureSession["capturePipeline"]): string {
  if (pipeline === "worker") return "Off-Thread Worker GPU";
  if (pipeline === "direct") return "Direct GPU TrackProcessor";
  return "Video fallback";
}

export function describeStream(
  stream: Pick<CaptureSession, "bitrateMbps" | "codec" | "audioAvailable" | "audioCodec" | "opusBitrateKbps" | "capturePipeline">,
  settings: Pick<StreamSettings, "hdrMode" | "audioChannels">,
): StreamInfo {
  return {
    liveBitrate: stream.bitrateMbps,
    activeCodec: codecLabel(stream.codec, settings.hdrMode ?? "sdr"),
    activeAudioCodec: stream.audioAvailable
      ? audioCodecLabel(stream.audioCodec, stream.opusBitrateKbps, settings.audioChannels ?? 2)
      : "Video only",
    audioActive: stream.audioAvailable,
    activePipeline: pipelineLabel(stream.capturePipeline),
  };
}

/** Settings that the live encoder cannot change in place: capture must restart. */
export function settingsNeedRestart(prev: StreamSettings, next: StreamSettings): boolean {
  return (
    next.resolution !== prev.resolution ||
    next.fps !== prev.fps ||
    next.codec !== prev.codec ||
    next.audioCodec !== prev.audioCodec ||
    next.systemAudio !== prev.systemAudio ||
    next.audioRouting !== prev.audioRouting ||
    next.audioChannels !== prev.audioChannels ||
    next.hdrMode !== prev.hdrMode ||
    next.captureEngine !== prev.captureEngine ||
    next.lowLatency !== prev.lowLatency
  );
}

/** Steps the bitrate cap, clamped to 2 to 100 Mbps. Returns null when it would not change. */
export function steppedBitrate(currentMbps: number, deltaMbps: number): number | null {
  const next = Math.min(MAX_BITRATE_MBPS, Math.max(MIN_BITRATE_MBPS, currentMbps + deltaMbps));
  return next === currentMbps ? null : next;
}

export function telemetryPoint(
  stats: CaptureStats,
  bitrateMbps: number,
  status: Pick<CastStatus, "socketBufferedBytes" | "latencyMs">,
  tsMs: number,
): TelemetryPoint {
  const bitrateBps = Math.max(100_000, bitrateMbps * 1_000_000);
  return {
    tsMs,
    bitrateMbps,
    latencyMs: status.latencyMs,
    fps: stats.sentFrames,
    captureFps: stats.captureFrames,
    encodeMs: stats.encodeMs,
    encoderQueue: stats.encoderQueue,
    socketQueueMs: ((status.socketBufferedBytes * 8) / bitrateBps) * 1_000,
    audioPacketsPerSec: stats.audioPackets,
    dropped: stats.droppedFrames,
    droppedByEncoderQueue: stats.droppedByEncoderQueue,
    droppedByPendingIpc: stats.droppedByPendingIpc,
    droppedByBackPressure: stats.droppedByBackPressure,
  };
}

/** Settings and notice for an adaptive quality step (resolution and frame rate tier). */
export function qualityStep(
  base: StreamSettings,
  action: "step-down" | "step-up",
  tier: number,
  controllerBitrateMbps: number,
): { settings: StreamSettings; notice: string } {
  const effective = computeSteppedQuality({ maxHeight: base.resolution, fps: base.fps }, tier);
  return {
    settings: {
      ...base,
      resolution: effective.maxHeight as CaptureResolution,
      fps: effective.fps as StreamSettings["fps"],
      bitrateMbps: Math.max(MIN_BITRATE_MBPS, Math.round(controllerBitrateMbps)),
    },
    notice:
      action === "step-down"
        ? `Wi-Fi is congested; stepping stream down to ${effective.maxHeight}p ${effective.fps} FPS to keep audio smooth.`
        : `Wi-Fi recovered; stepping stream back up to ${effective.maxHeight}p ${effective.fps} FPS.`,
  };
}

/** Preset to suggest from the average one-way latency measured by "Test my network". */
export function networkAdviceFor(avgMs: number): NetworkAdvice {
  const shown = avgMs.toFixed(1);
  const common = { lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" } as const;
  if (avgMs < 8) {
    return {
      label: "Apply Best quality",
      summary: `Fast local link (${shown} ms one-way). Recommended: 1080p 60 FPS at 28 Mbps.`,
      patch: { resolution: 1080, fps: 60, bitrateMbps: 28, ...common },
    };
  }
  if (avgMs < 20) {
    return {
      label: "Apply Smooth",
      summary: `Good Wi-Fi link (${shown} ms one-way). Recommended: 1080p 60 FPS at 14 Mbps adaptive.`,
      patch: { resolution: 1080, fps: 60, bitrateMbps: 14, ...common },
    };
  }
  return {
    label: "Apply Weak Wi-Fi",
    summary: `High Wi-Fi latency (${shown} ms one-way). Recommended: 720p 30 FPS at 6 Mbps adaptive.`,
    patch: { resolution: 720, fps: 30, bitrateMbps: 6, ...common },
  };
}

/** The PC-side notice for the TV's black-screen diagnosis, or null when there is nothing to say. */
export function tvHealthNotice(health: string | null | undefined): string | null {
  if (health === "NO_VIDEO_ARRIVING") {
    return "The TV is connected but says no video is reaching it. Try TCP under Media transport, or reconnect.";
  }
  if (health === "NOT_DECODING") {
    return "The TV is receiving video but can't decode it. Try H.264 as the video codec, or a lower resolution or bitrate.";
  }
  return null;
}

/** Launch auto-connect: a discovered trusted TV first, else the last TV if any TV is trusted. */
export function autoConnectTarget(
  devices: readonly ReceiverDevice[],
  trusted: readonly TrustedReceiver[],
  lastTarget: LastTarget | null,
): { host: string; port: number } | null {
  const trustedDevice = devices.find((d) => d.receiverId && trusted.some((t) => t.receiverId === d.receiverId));
  if (trustedDevice) return { host: trustedDevice.ip, port: trustedDevice.port };
  if (lastTarget && trusted.length > 0) return { host: lastTarget.host, port: lastTarget.port };
  return null;
}
