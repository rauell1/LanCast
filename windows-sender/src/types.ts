export type SourceKind = "screen" | "window";
export interface CaptureSource { id: string; name: string; kind: SourceKind }
export interface ReceiverDevice { id: string; name: string; ip: string; port: number; source: "UDP" | "mDNS"; lastSeen: number }
export interface AdbDevice { serial: string; state: string; details: string }
export interface StreamSettings {
  resolution: 1080 | 720 | 540;
  fps: 30 | 60;
  bitrateMbps: number;
  lowLatency: boolean;
  systemAudio: boolean;
}
export interface CastStatus {
  connected: boolean;
  paired: boolean;
  message: string;
  latencyMs: number | null;
  backPressure: boolean;
}
export interface LanCastApi {
  sources: {
    list(): Promise<CaptureSource[]>;
    select(id: string): Promise<void>;
  };
  cast: {
    connect(host: string, port: number, pin: string): Promise<void>;
    sendPacket(type: number, flags: number, timestampUs: number, payload: Uint8Array): Promise<boolean>;
    disconnect(): Promise<void>;
    onStatus(callback: (status: CastStatus) => void): () => void;
  };
  capture: {
    prepare(sourceId: string, systemAudio: boolean): Promise<void>;
  };
  discovery: {
    onDevices(callback: (devices: ReceiverDevice[]) => void): () => void;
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
  };
}

declare global {
  interface Window { lancast: LanCastApi }
}
