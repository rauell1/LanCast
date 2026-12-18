import type { TelemetryPoint } from "./components/TelemetryChart";
import type { CastStatus, HostInfo, StreamSettings } from "./types";

export interface DiagnosticsInput {
  generatedAt: Date;
  host: HostInfo | null;
  status: CastStatus;
  casting: boolean;
  paused: boolean;
  settings: StreamSettings;
  activeCodec: string | null;
  activeAudioCodec: string | null;
  activePipeline: string | null;
  telemetry: readonly TelemetryPoint[];
  notice: string;
}

const round = (value: number | null | undefined, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(value) ? "n/a" : value.toFixed(digits);

function average(points: readonly TelemetryPoint[], pick: (point: TelemetryPoint) => number | null | undefined): string {
  const values = points.map(pick).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : "n/a";
}

/**
 * Builds a short, plain-text report for bug reports and support.
 *
 * Deliberately left out: the PIN, trust tokens, keys, the TV's address, name and ID, window
 * titles, clipboard text and screen content. Only the fields listed here are ever included.
 */
export function buildDiagnostics(input: DiagnosticsInput): string {
  const { status, settings, host } = input;
  const recent = input.telemetry.slice(-10);
  const tv = status.tvStats;
  // Status lines and messages can name the TV; keep the report free of names and IDs.
  const redact = (text: string) =>
    [status.receiverName, status.receiverId].reduce<string>((out, secret) => (secret ? out.split(secret).join("[TV]") : out), text);
  const lines = [
    "LanCast diagnostics",
    `Generated: ${input.generatedAt.toISOString()}`,
    "",
    "[App]",
    host
      ? `LanCast ${host.appVersion} · ${host.platform} ${host.osRelease} (${host.arch}) · Electron ${host.electron} · Chrome ${host.chrome}`
      : "Browser preview (no desktop host)",
    "",
    "[Connection]",
    `Connected: ${status.connected} · Paired: ${status.paired} · Reconnecting: ${status.reconnecting} · Trusted TV: ${status.trusted}`,
    `Transport: ${status.activeTransport ?? "tcp"} · Latency: ${round(status.latencyMs)} ms · Back pressure: ${status.backPressure} · Socket queue: ${status.socketBufferedBytes} B`,
    `TV decodes: ${status.codecs.join(", ") || "unknown"} · TV audio: ${status.audioCodecs.join(", ") || "unknown"} · Extra TVs: ${Math.max(0, (status.connectedReceivers?.length ?? 1) - 1)}`,
    `Status: ${redact(status.message) || "n/a"}`,
    "",
    "[Stream]",
    `Casting: ${input.casting} · Paused: ${input.paused}`,
    `Video: ${input.activeCodec || "n/a"} · ${settings.resolution}p ${settings.fps} FPS · max ${settings.bitrateMbps} Mbps · adaptive ${settings.adaptive} · low latency ${settings.lowLatency} · pipeline ${input.activePipeline || "n/a"}`,
    `Audio: ${input.activeAudioCodec || "n/a"} · routing ${settings.audioRouting ?? (settings.systemAudio ? "system" : "off")} · transport setting ${settings.transport ?? "auto"}`,
    "",
    `[Last ${recent.length} s on this PC]`,
    `Sent FPS ${average(recent, (p) => p.fps)} · capture FPS ${average(recent, (p) => p.captureFps)} · encode ${average(recent, (p) => p.encodeMs)} ms · bitrate ${average(recent, (p) => p.bitrateMbps)} Mbps · socket queue ${average(recent, (p) => p.socketQueueMs)} ms`,
    `Dropped frames: encoder queue ${recent.reduce((sum, p) => sum + (p.droppedByEncoderQueue ?? 0), 0)} · pending IPC ${recent.reduce((sum, p) => sum + (p.droppedByPendingIpc ?? 0), 0)} · back pressure ${recent.reduce((sum, p) => sum + (p.droppedByBackPressure ?? 0), 0)}`,
    "",
    "[TV]",
    tv
      ? `Decoded ${tv.decodedFrames ?? "n/a"} · dropped ${tv.droppedFrames} · jitter p95 ${round(tv.p95JitterMs)} ms · decode ${round(tv.decodeMs)} ms · queue ${tv.videoQueueDepth} · audio buffer ${tv.audioBufferMs} ms · underruns ${tv.audioUnderruns}`
      : "No stats from the TV yet",
  ];
  if (tv?.videoHealth) lines.push(`Picture: ${tv.videoHealth}`);
  if (input.notice) lines.push("", "[Last message]", redact(input.notice));
  return lines.join("\n");
}
