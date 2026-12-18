import type { HidInputEvent } from "../shared/hidInput";

export const TEST_PATTERN_SOURCE_ID = "lancast:test-pattern";
export const VIRTUAL_DISPLAY_SOURCE_ID = "web-preview:virtual-display";

export type SourceKind = "screen" | "window";
export type VideoCodecName = "h264" | "h265" | "av1";
export type CodecPreference = "auto" | VideoCodecName;
export type AudioCodecName = "opus" | "pcm_s16le" | "pcm_s24le";
export type AudioCodecPreference = "auto" | "opus" | "opus_510" | "pcm_s16le" | "pcm_s24le";
export type CaptureResolution = 540 | 720 | 1080 | 1440 | 2160;
export type CaptureFps = 30 | 60 | 120;
export type TransportMode = "auto" | "udp-fec" | "tcp";
export type HdrMode = "sdr" | "hdr10";
export type AudioChannels = 2 | 6 | 8;
export type AudioRoutingMode = "system" | "app-only" | "off";
export type CaptureEngine = "auto" | "dxgi-native" | "webcodecs";
export type RemoteAction = "pause" | "resume" | "quality-up" | "quality-down" | "keyframe" | "mute-toggle";

export interface CaptureSource {
  id: string;
  name: string;
  kind: SourceKind;
  thumbnail?: string;
  appIcon?: string;
  displayIndex?: number;
  isVirtualDisplay?: boolean;
}

export interface ReceiverDevice {
  id: string;
  name: string;
  ip: string;
  port: number;
  udpPort?: number;
  mac?: string;
  features?: string[];
  source: "UDP" | "mDNS" | "LAN";
  lastSeen: number;
  receiverId?: string;
}

export interface AdbDevice { serial: string; state: string; details: string }
export interface TrustedReceiver { receiverId: string; name: string; pairedAt: number; mac?: string }

export interface ConnectedReceiver {
  receiverId: string;
  name: string;
  host: string;
  port: number;
  latencyMs: number | null;
  transport: "udp-fec" | "tcp";
  fecRecovered: number;
}

export interface VirtualDisplayState {
  enabled: boolean;
  width: number;
  height: number;
  refreshHz: number;
  driverAvailable: boolean;
  statusMessage: string;
}

export interface StreamSettings {
  resolution: CaptureResolution;
  fps: CaptureFps;
  /** Upper bound in Mbps. With adaptive quality on, the live bitrate moves below this. */
  bitrateMbps: number;
  lowLatency: boolean;
  systemAudio: boolean;
  audioRouting?: AudioRoutingMode;
  audioChannels?: AudioChannels;
  adaptive: boolean;
  codec: CodecPreference;
  audioCodec: AudioCodecPreference;
  hdrMode?: HdrMode;
  transport?: TransportMode;
  captureEngine?: CaptureEngine;
  allow4k: boolean;
  autoStart: boolean;
  allowRemoteMute?: boolean;
  allowRemoteInput?: boolean;
  autoWakeTv?: boolean;
  autoSwitchProfiles?: boolean;
}

export interface LanWebReceiverState {
  running: boolean;
  port: number;
  hostIp: string;
  receiverUrl: string;
  phoneRemoteUrl: string;
  accessToken: string;
  connectedClients: number;
}

export interface NativeCaptureCapabilities {
  platform: string;
  videoBackend: string;
  audioBackend: string;
  perAppAudioSupported: boolean;
  virtualDisplayDriver: {
    installed: boolean;
    driverName: string;
    setupHint: string;
  };
  gamepadBackend: {
    driverName: string;
    installed: boolean;
    setupHint: string;
  };
}

export interface AudioAppTarget {
  id: string;
  name: string;
  category: "system" | "browser" | "media" | "game";
}

export interface MediaDropRequest {
  fileName: string;
  kind: "video" | "image" | "apk" | "link" | "file";
  sizeBytes: number;
  receiverId?: string;
}

export interface ClipboardHistoryEntry {
  id: string;
  direction: "sent" | "received";
  text: string;
  timestamp: number;
}

export interface AppPrefs {
  launchOnStartup: boolean;
  minimizeToTray: boolean;
}

export interface ReceiverStats {
  p95JitterMs: number;
  decodeMs: number;
  videoQueueDepth: number;
  audioBufferMs: number;
  audioUnderruns: number;
  droppedFrames: number;
  decodedFrames?: number;
  udpFrames?: number;
  /** The TV's own verdict on its picture (LanCast TV 2.0.6 and newer). */
  videoHealth?: TvVideoHealth;
}

export const TV_VIDEO_HEALTH = ["OK", "WAITING_FOR_FIRST_FRAME", "NO_VIDEO_ARRIVING", "NOT_DECODING"] as const;
export type TvVideoHealth = (typeof TV_VIDEO_HEALTH)[number];

export interface CastStatus {
  connected: boolean;
  paired: boolean;
  message: string;
  latencyMs: number | null;
  backPressure: boolean;
  /** Current bytes queued in the main-process socket buffer. */
  socketBufferedBytes: number;
  /** Latest telemetry reported by the TV receiver (when supported). */
  tvStats?: ReceiverStats | null;
  /** True while the sender is trying to restore a dropped session. */
  reconnecting: boolean;
  /** Increments on every successful pairing, so the renderer can resend CONFIG after a reconnect. */
  epoch: number;
  receiverId: string | null;
  receiverName: string | null;
  trusted: boolean;
  codecs: VideoCodecName[];
  audioCodecs: AudioCodecName[];
  activeTransport?: "udp-fec" | "tcp";
  fecRecovered?: number;
  connectedReceivers?: ConnectedReceiver[];
}

export interface ConnectRequest {
  host: string;
  port: number;
  pin?: string;
  remember: boolean;
  transport?: TransportMode;
  mac?: string;
  autoWake?: boolean;
}

export interface PairResult {
  receiverId: string;
  receiverName: string;
  trusted: boolean;
  codecs: VideoCodecName[];
  audioCodecs: AudioCodecName[];
  transport?: "udp-fec" | "tcp";
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  downloadUrl?: string | null;
  assetName?: string | null;
  releaseNotes?: string | null;
  message: string;
}

export interface UpdateProgress {
  percent: number | null;
  downloadedBytes: number;
  totalBytes: number;
  status: string;
}

export type TrayCommand = "toggle-pause" | "stop-casting";

export interface LanCastApi {
  sources: {
    list(): Promise<CaptureSource[]>;
    select(id: string): Promise<void>;
  };
  cast: {
    connect(request: ConnectRequest): Promise<PairResult>;
    connectExtra?(request: ConnectRequest): Promise<PairResult>;
    disconnectReceiver?(receiverId: string): Promise<void>;
    sendPacket(type: number, flags: number, timestampUs: number, payload: Uint8Array): Promise<boolean>;
    disconnect(): Promise<void>;
    onStatus(callback: (status: CastStatus) => void): () => void;
    onControl(callback: (action: RemoteAction) => void): () => void;
    onHidInput?(callback: (event: HidInputEvent) => void): () => void;
    setRemoteInputEnabled?(enabled: boolean): Promise<void>;
    simulateHidInput?(event: HidInputEvent): Promise<void>;
    sendCecWake?(receiverId?: string): Promise<string>;
    sendClipboard?(text: string, receiverId?: string): Promise<string>;
    dropMedia?(request: MediaDropRequest): Promise<string>;
    onClipboardReceived?(callback: (text: string) => void): () => void;
    reportState(state: { casting: boolean; paused: boolean }): Promise<void>;
    onTrayCommand(callback: (command: TrayCommand) => void): () => void;
  };
  wake?: {
    sendWol(macAddress: string, host?: string): Promise<string>;
  };
  virtualDisplay?: {
    getState(): Promise<VirtualDisplayState>;
    setExtended(enabled: boolean, width: number, height: number, refreshHz: number): Promise<VirtualDisplayState>;
  };
  lanWebReceiver?: {
    getState(): Promise<LanWebReceiverState>;
    setEnabled(enabled: boolean): Promise<LanWebReceiverState>;
  };
  trust: {
    list(): Promise<TrustedReceiver[]>;
    forget(receiverId: string): Promise<void>;
    forgetAll(): Promise<void>;
  };
  capture: {
    prepare(sourceId: string, systemAudio: boolean, audioRouting?: AudioRoutingMode): Promise<void>;
    getCapabilities?(): Promise<NativeCaptureCapabilities>;
    listAudioApps?(): Promise<AudioAppTarget[]>;
  };
  discovery: {
    onDevices(callback: (devices: ReceiverDevice[]) => void): () => void;
    scanNow(knownHosts?: string[]): Promise<number>;
  };
  adb: {
    listDevices(): Promise<AdbDevice[]>;
    forward(serial: string): Promise<void>;
    removeForward(serial: string): Promise<void>;
    installReceiver(serial: string): Promise<string>;
    launchReceiver(serial: string): Promise<void>;
  };
  system: {
    openDisplaySettings(): Promise<void>;
    checkForUpdates(): Promise<UpdateCheckResult>;
    installUpdate(downloadUrl: string, assetName?: string | null): Promise<string>;
    onUpdateProgress(callback: (progress: UpdateProgress) => void): () => void;
    onPowerState(callback: (onBattery: boolean) => void): () => void;
    getPowerState(): Promise<boolean>;
    getAppPrefs(): Promise<AppPrefs>;
    /** Version and OS details for diagnostics. Desktop app only. */
    getHostInfo?(): Promise<HostInfo>;
    setAppPrefs(prefs: Partial<AppPrefs>): Promise<AppPrefs>;
    openExternal(url: string): Promise<void>;
  };
  /** Present only in the desktop app; returns a target only during a packaged-app smoke test. */
  smoke?: {
    getTarget(): Promise<SmokeTarget | null>;
  };
}

export interface HostInfo {
  appVersion: string;
  platform: string;
  osRelease: string;
  arch: string;
  electron: string;
  chrome: string;
}

export interface SmokeTarget {
  host: string;
  port: number;
  pin: string;
}

declare global {
  interface Window { lancast: LanCastApi }
}
