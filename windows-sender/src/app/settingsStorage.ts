import type { LastTarget } from "../components/DeviceScanner";
import type {
  AudioChannels,
  AudioRoutingMode,
  CaptureEngine,
  CaptureResolution,
  CastStatus,
  HdrMode,
  StreamSettings,
  TransportMode,
} from "../types";

export const SETTINGS_STORAGE_KEY = "lancast.settings.v1";
export const LAST_TARGET_STORAGE_KEY = "lancast.lastTarget.v1";
const VALID_RESOLUTIONS: readonly CaptureResolution[] = [540, 720, 1080, 1440, 2160];

export const initialSettings: StreamSettings = {
  resolution: 1080,
  fps: 60,
  bitrateMbps: 14,
  lowLatency: true,
  systemAudio: true,
  audioRouting: "system",
  audioChannels: 2,
  adaptive: true,
  codec: "auto",
  audioCodec: "auto",
  hdrMode: "sdr",
  transport: "auto",
  captureEngine: "auto",
  allow4k: false,
  autoStart: true,
  allowRemoteMute: true,
  allowRemoteInput: false,
  autoWakeTv: true,
  autoSwitchProfiles: true,
};

export const initialStatus: CastStatus = {
  connected: false,
  paired: false,
  message: "Find a TV to get started",
  latencyMs: null,
  backPressure: false,
  socketBufferedBytes: 0,
  reconnecting: false,
  epoch: 0,
  receiverId: null,
  receiverName: null,
  trusted: false,
  codecs: [],
  audioCodecs: [],
  activeTransport: "tcp",
  fecRecovered: 0,
  connectedReceivers: [],
};

export function loadInitialMode(): "sender" | "receiver" {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get("mode") === "receiver" ? "receiver" : "sender";
  } catch {
    return "sender";
  }
}

export function loadSavedSettings(): StreamSettings {
  try {
    return parseSavedSettings(window.localStorage.getItem(SETTINGS_STORAGE_KEY));
  } catch {
    return initialSettings;
  }
}

/**
 * Reads settings saved by any earlier version. Unknown or invalid values fall back to the
 * defaults, and choices for features that are not built yet load as what LanCast really does.
 */
export function parseSavedSettings(raw: string | null): StreamSettings {
  try {
    if (!raw) return initialSettings;
    const parsed = JSON.parse(raw) as Partial<StreamSettings>;
    const allow4k = typeof parsed.allow4k === "boolean" ? parsed.allow4k : false;
    const rawRes = VALID_RESOLUTIONS.includes(parsed.resolution as CaptureResolution)
      ? (parsed.resolution as CaptureResolution)
      : initialSettings.resolution;
    const resolution: CaptureResolution = rawRes === 2160 && !allow4k ? 1080 : rawRes;
    const fps = parsed.fps === 120 ? 120 : parsed.fps === 60 ? 60 : parsed.fps === 30 ? 30 : initialSettings.fps;
    const bitrateMbps = typeof parsed.bitrateMbps === "number" && Number.isFinite(parsed.bitrateMbps)
      ? Math.min(100, Math.max(2, Math.round(parsed.bitrateMbps)))
      : initialSettings.bitrateMbps;
    const codec = parsed.codec === "av1" || parsed.codec === "h264" || parsed.codec === "h265" || parsed.codec === "auto" ? parsed.codec : "auto";
    const audioCodec =
      parsed.audioCodec === "opus" ||
      parsed.audioCodec === "opus_510" ||
      parsed.audioCodec === "pcm_s24le" ||
      parsed.audioCodec === "pcm_s16le" ||
      parsed.audioCodec === "auto"
        ? parsed.audioCodec
        : "auto";
    const transport: TransportMode = parsed.transport === "udp-fec" || parsed.transport === "tcp" || parsed.transport === "auto" ? parsed.transport : "auto";
    // HDR10 and surround are not built yet (8-bit SDR capture, stereo encoding), so saved choices load as SDR stereo.
    const hdrMode: HdrMode = "sdr";
    const audioChannels: AudioChannels = 2;
    const systemAudio = typeof parsed.systemAudio === "boolean" ? parsed.systemAudio : initialSettings.systemAudio;
    // Per-app audio and a native DXGI capture engine are not implemented yet, so older saved
    // "app-only" and "dxgi-native" choices fall back to what LanCast really does.
    const audioRouting: AudioRoutingMode =
      parsed.audioRouting === "system" || parsed.audioRouting === "off"
        ? parsed.audioRouting
        : systemAudio ? "system" : "off";
    const captureEngine: CaptureEngine = parsed.captureEngine === "webcodecs" ? "webcodecs" : "auto";
    return {
      resolution,
      fps,
      bitrateMbps,
      lowLatency: typeof parsed.lowLatency === "boolean" ? parsed.lowLatency : initialSettings.lowLatency,
      systemAudio: audioRouting !== "off",
      audioRouting,
      audioChannels,
      adaptive: typeof parsed.adaptive === "boolean" ? parsed.adaptive : initialSettings.adaptive,
      codec,
      audioCodec,
      hdrMode,
      transport,
      captureEngine,
      allow4k,
      autoStart: typeof parsed.autoStart === "boolean" ? parsed.autoStart : initialSettings.autoStart,
      allowRemoteMute: typeof parsed.allowRemoteMute === "boolean" ? parsed.allowRemoteMute : true,
      allowRemoteInput: typeof parsed.allowRemoteInput === "boolean" ? parsed.allowRemoteInput : false,
      autoWakeTv: typeof parsed.autoWakeTv === "boolean" ? parsed.autoWakeTv : true,
      autoSwitchProfiles: typeof parsed.autoSwitchProfiles === "boolean" ? parsed.autoSwitchProfiles : true,
    };
  } catch {
    return initialSettings;
  }
}

export function loadLastTarget(): LastTarget | null {
  try {
    const raw = window.localStorage.getItem(LAST_TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastTarget>;
    if (typeof parsed.host === "string" && parsed.host && typeof parsed.port === "number" && typeof parsed.name === "string") {
      return { host: parsed.host, port: parsed.port, name: parsed.name };
    }
  } catch { /* Ignore corrupt storage */ }
  return null;
}
