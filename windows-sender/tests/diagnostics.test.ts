import { describe, expect, it } from "vitest";
import { buildDiagnostics, type DiagnosticsInput } from "../src/diagnostics";
import type { CastStatus, StreamSettings } from "../src/types";

const status: CastStatus = {
  connected: true,
  paired: true,
  message: "Streaming to Living Room TV",
  latencyMs: 4.25,
  backPressure: false,
  socketBufferedBytes: 1200,
  tvStats: { videoHealth: "NOT_DECODING", p95JitterMs: 2.5, decodeMs: 3.1, videoQueueDepth: 1, audioBufferMs: 60, audioUnderruns: 0, droppedFrames: 2, decodedFrames: 900 },
  reconnecting: false,
  epoch: 1,
  receiverId: "receiver-secret-id-1234",
  receiverName: "Living Room TV",
  trusted: true,
  codecs: ["h264", "h265"],
  audioCodecs: ["opus"],
  activeTransport: "udp-fec",
};

const settings = {
  resolution: 1080,
  fps: 60,
  bitrateMbps: 14,
  adaptive: true,
  lowLatency: false,
  systemAudio: true,
  audioRouting: "system",
  transport: "auto",
} as StreamSettings;

function input(overrides: Partial<DiagnosticsInput> = {}): DiagnosticsInput {
  return {
    generatedAt: new Date("2026-12-18T10:00:00Z"),
    host: { appVersion: "2.0.6", platform: "win32", osRelease: "10.0.26200", arch: "x64", electron: "45.6.1", chrome: "142.0" },
    status,
    casting: true,
    paused: false,
    settings,
    activeCodec: "H.264",
    activeAudioCodec: "Opus 256k",
    activePipeline: "Off-Thread Worker GPU",
    telemetry: [
      { tsMs: 1, bitrateMbps: 12, latencyMs: 4, fps: 60, captureFps: 60, encodeMs: 5, encoderQueue: 0, socketQueueMs: 10, audioPacketsPerSec: 50, dropped: 1, droppedByEncoderQueue: 1, droppedByPendingIpc: 0, droppedByBackPressure: 0 },
      { tsMs: 2, bitrateMbps: 14, latencyMs: 5, fps: 58, captureFps: 60, encodeMs: 7, encoderQueue: 0, socketQueueMs: 20, audioPacketsPerSec: 50, dropped: 2, droppedByEncoderQueue: 0, droppedByPendingIpc: 0, droppedByBackPressure: 2 },
    ],
    notice: "Added Living Room TV to the Multi-TV cast.",
    ...overrides,
  };
}

describe("buildDiagnostics", () => {
  it("summarises the app, connection, stream and TV", () => {
    const report = buildDiagnostics(input());
    expect(report).toContain("LanCast 2.0.6 · win32 10.0.26200 (x64) · Electron 45.6.1");
    expect(report).toContain("Transport: udp-fec · Latency: 4.3 ms");
    expect(report).toContain("Video: H.264 · 1080p 60 FPS · max 14 Mbps");
    expect(report).toContain("Sent FPS 59.0 · capture FPS 60.0 · encode 6.0 ms");
    expect(report).toContain("Dropped frames: encoder queue 1 · pending IPC 0 · back pressure 2");
    expect(report).toContain("Decoded 900 · dropped 2 · jitter p95 2.5 ms");
    expect(report).toContain("Picture: NOT_DECODING");
  });

  it("never includes the TV's name, ID or address", () => {
    const report = buildDiagnostics(input());
    expect(report).not.toContain("Living Room");
    expect(report).not.toContain("receiver-secret-id-1234");
    expect(report).toContain("Added [TV] to the Multi-TV cast.");
  });

  it("works before anything is connected and in the browser preview", () => {
    const report = buildDiagnostics(input({
      host: null,
      status: { ...status, connected: false, paired: false, tvStats: null, latencyMs: null, receiverName: null, message: "" },
      casting: false,
      telemetry: [],
      notice: "",
      activeCodec: null,
    }));
    expect(report).toContain("Browser preview (no desktop host)");
    expect(report).toContain("No stats from the TV yet");
    expect(report).toContain("Latency: n/a ms");
    expect(report).not.toContain("[Last message]");
  });
});
