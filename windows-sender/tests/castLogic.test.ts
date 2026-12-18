import { describe, expect, it } from "vitest";
import {
  autoConnectTarget,
  describeStream,
  networkAdviceFor,
  pipelineLabel,
  qualityStep,
  settingsNeedRestart,
  steppedBitrate,
  telemetryPoint,
  tvHealthNotice,
} from "../src/app/castLogic";
import { initialSettings } from "../src/app/settingsStorage";
import { shortcutFor } from "../src/app/useKeyboardShortcuts";
import type { CaptureStats } from "../src/encoder";
import type { ReceiverDevice, StreamSettings, TrustedReceiver } from "../src/types";

const settings: StreamSettings = { ...initialSettings, resolution: 1080, fps: 60, bitrateMbps: 20 };

describe("describeStream", () => {
  it("labels codecs and the capture path", () => {
    const info = describeStream(
      { bitrateMbps: 12, codec: "h264", audioAvailable: true, audioCodec: "opus", opusBitrateKbps: 256, capturePipeline: "worker" },
      settings,
    );
    expect(info.liveBitrate).toBe(12);
    expect(info.audioActive).toBe(true);
    expect(info.activePipeline).toBe("Off-Thread Worker GPU");
    expect(info.activeCodec).toMatch(/H\.?264/i);
    expect(info.activeAudioCodec).toMatch(/opus/i);
  });

  it("says video only when there is no audio", () => {
    const info = describeStream(
      { bitrateMbps: 8, codec: "h264", audioAvailable: false, audioCodec: "opus", opusBitrateKbps: 256, capturePipeline: "video" },
      settings,
    );
    expect(info.activeAudioCodec).toBe("Video only");
    expect(info.audioActive).toBe(false);
    expect(info.activePipeline).toBe("Video fallback");
    expect(pipelineLabel("direct")).toBe("Direct GPU TrackProcessor");
  });
});

describe("settingsNeedRestart", () => {
  it("restarts for encoder settings but not for bitrate or adaptive", () => {
    expect(settingsNeedRestart(settings, { ...settings, resolution: 720 })).toBe(true);
    expect(settingsNeedRestart(settings, { ...settings, systemAudio: !settings.systemAudio })).toBe(true);
    expect(settingsNeedRestart(settings, { ...settings, lowLatency: !settings.lowLatency })).toBe(true);
    expect(settingsNeedRestart(settings, { ...settings, bitrateMbps: 30 })).toBe(false);
    expect(settingsNeedRestart(settings, { ...settings, adaptive: !settings.adaptive })).toBe(false);
  });
});

describe("steppedBitrate", () => {
  it("clamps to 2 to 100 Mbps and reports no change as null", () => {
    expect(steppedBitrate(20, 2)).toBe(22);
    expect(steppedBitrate(3, -2)).toBe(2);
    expect(steppedBitrate(2, -2)).toBeNull();
    expect(steppedBitrate(99, 2)).toBe(100);
    expect(steppedBitrate(100, 2)).toBeNull();
  });
});

describe("telemetryPoint", () => {
  it("converts the socket backlog to milliseconds at the current bitrate", () => {
    const stats: CaptureStats = {
      sentFrames: 60,
      droppedFrames: 1,
      captureFrames: 61,
      encodeMs: 4,
      encoderQueue: 0,
      audioPackets: 50,
      droppedByEncoderQueue: 1,
      droppedByPendingIpc: 0,
      droppedByBackPressure: 0,
    };
    // 1 MB queued at 8 Mbps is one second.
    const point = telemetryPoint(stats, 8, { socketBufferedBytes: 1_000_000, latencyMs: 3 }, 1234);
    expect(point.socketQueueMs).toBeCloseTo(1000);
    expect(point).toMatchObject({ tsMs: 1234, fps: 60, captureFps: 61, latencyMs: 3, audioPacketsPerSec: 50, dropped: 1 });
    // A zero bitrate must not divide by zero.
    expect(Number.isFinite(telemetryPoint(stats, 0, { socketBufferedBytes: 10, latencyMs: null }, 0).socketQueueMs)).toBe(true);
  });
});

describe("qualityStep", () => {
  it("steps down with a congestion notice and keeps at least 2 Mbps", () => {
    const down = qualityStep(settings, "step-down", 1, 1.2);
    expect(down.settings.bitrateMbps).toBe(2);
    expect(down.settings.resolution).toBeLessThanOrEqual(1080);
    expect(down.notice).toMatch(/congested/);
    const up = qualityStep(settings, "step-up", 0, 14.6);
    expect(up.settings).toMatchObject({ resolution: 1080, fps: 60, bitrateMbps: 15 });
    expect(up.notice).toMatch(/recovered/);
  });
});

describe("networkAdviceFor", () => {
  it("picks a preset by latency", () => {
    expect(networkAdviceFor(3).label).toBe("Apply Best quality");
    expect(networkAdviceFor(8).label).toBe("Apply Smooth");
    expect(networkAdviceFor(20).patch).toMatchObject({ resolution: 720, fps: 30, bitrateMbps: 6 });
    expect(networkAdviceFor(12.345).summary).toContain("12.3 ms");
  });
});

describe("tvHealthNotice", () => {
  it("only speaks up for the two problem states", () => {
    expect(tvHealthNotice("NO_VIDEO_ARRIVING")).toMatch(/no video/);
    expect(tvHealthNotice("NOT_DECODING")).toMatch(/can't decode/);
    expect(tvHealthNotice("OK")).toBeNull();
    expect(tvHealthNotice(undefined)).toBeNull();
  });
});

describe("autoConnectTarget", () => {
  const tv = { id: "a", ip: "10.0.0.5", port: 8989, receiverId: "r1", name: "TV" } as ReceiverDevice;
  const trusted = [{ receiverId: "r1" }] as TrustedReceiver[];
  const last = { host: "10.0.0.9", port: 8990, name: "Old" };

  it("prefers a discovered trusted TV, then the last TV, else nothing", () => {
    expect(autoConnectTarget([tv], trusted, last)).toEqual({ host: "10.0.0.5", port: 8989 });
    expect(autoConnectTarget([], trusted, last)).toEqual({ host: "10.0.0.9", port: 8990 });
    expect(autoConnectTarget([tv], [], last)).toBeNull();
    expect(autoConnectTarget([], trusted, null)).toBeNull();
  });
});

describe("shortcutFor", () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
    ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...extra }) as KeyboardEvent;
  const input = { tagName: "INPUT", isContentEditable: false } as unknown as EventTarget;

  it("opens the palette with Ctrl+K even while typing", () => {
    expect(shortcutFor(key("k", { ctrlKey: true, target: input }), false)).toBe("togglePalette");
    expect(shortcutFor(key("?"), false)).toBe("openPalette");
  });

  it("only acts on the stream while casting", () => {
    expect(shortcutFor(key("P", { ctrlKey: true, shiftKey: true }), true)).toBe("togglePause");
    expect(shortcutFor(key("P", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(shortcutFor(key("m"), true)).toBe("toggleMute");
    expect(shortcutFor(key("m"), false)).toBeNull();
    expect(shortcutFor(key("k"), true)).toBe("requestKeyframe");
  });

  it("ignores single keys in text fields and with modifiers", () => {
    expect(shortcutFor(key("m", { target: input }), true)).toBeNull();
    expect(shortcutFor(key("m", { altKey: true }), true)).toBeNull();
    expect(shortcutFor(key("?", { target: input }), false)).toBeNull();
  });
});
