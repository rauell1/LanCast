export const TEST_PATTERN_SOURCE_ID = "lancast:test-pattern";

export type SourceKind = "screen" | "window";
export type VideoCodecName = "h264" | "h265" | "av1";
export type CodecPreference = "auto" | VideoCodecName;
export type AudioCodecName = "opus" | "pcm_s16le" | "pcm_s24le";
export type AudioCodecPreference = "auto" | "opus" | "opus_510" | "pcm_s16le" | "pcm_s24le";
export type CaptureResolution = 540 | 720 | 1080 | 1440 | 2160;
export type CaptureFps = 30 | 60 | 120;
export type RemoteAction = "pause" | "resume" | "quality-up" | "quality-down" | "keyframe" | "mute-toggle";

export interface CaptureSource {
  id: string;
  name: string;
  kind: SourceKind;
  thumbnail?: string;
  appIcon?: string;
  displayIndex?: number;
}
export interface ReceiverDevice { id: string; name: string; ip: string; port: number; source: "UDP" | "mDNS" | "LAN"; lastSeen: number; receiverId?: string }
export interface AdbDevice { serial: string; state: string; details: string }
export interface TrustedReceiver { receiverId: string; name: string; pairedAt: number }

export interface StreamSettings {
  resolution: CaptureResolution;
  fps: CaptureFps;
  /** Upper bound in Mbps. With adaptive quality on, the live bitrate moves below this. */
  bitrateMbps: number;
  lowLatency: boolean;
  systemAudio: boolean;
  adaptive: boolean;
  codec: CodecPreference;
  audioCodec: AudioCodecPreference;
  allow4k: boolean;
  autoStart: boolean;
  allowRemoteMute?: boolean;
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
}

export interface CastStatus {
  connected: boolean;
  paired: boolean;
  message: string;
  latencyMs: number | null;
  backPressure: boolean;
  /** Current bytes queued in the main-process TCP socket buffer. */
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
}

export interface ConnectRequest {
  host: string;
  port: number;
  pin?: string;
  remember: boolean;
}

export interface PairResult {
  receiverId: string;
  receiverName: string;
  trusted: boolean;
  codecs: VideoCodecName[];
  audioCodecs: AudioCodecName[];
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
    sendPacket(type: number, flags: number, timestampUs: number, payload: Uint8Array): Promise<boolean>;
    disconnect(): Promise<void>;
    onStatus(callback: (status: CastStatus) => void): () => void;
    onControl(callback: (action: RemoteAction) => void): () => void;
    reportState(state: { casting: boolean; paused: boolean }): Promise<void>;
    onTrayCommand(callback: (command: TrayCommand) => void): () => void;
  };
  trust: {
    list(): Promise<TrustedReceiver[]>;
    forget(receiverId: string): Promise<void>;
    forgetAll(): Promise<void>;
  };
  capture: {
    prepare(sourceId: string, systemAudio: boolean): Promise<void>;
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
    setAppPrefs(prefs: Partial<AppPrefs>): Promise<AppPrefs>;
    openExternal(url: string): Promise<void>;
  };
}

declare global {
  interface Window { lancast: LanCastApi }
}
