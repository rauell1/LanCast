import { contextBridge, ipcRenderer } from "electron";
import type { HidInputEvent } from "../shared/hidInput";
import type {
  AdbDevice,
  AppPrefs,
  AudioAppTarget,
  CaptureSource,
  CastStatus,
  LanCastApi,
  LanWebReceiverState,
  MediaDropRequest,
  NativeCaptureCapabilities,
  HostInfo,
  SmokeTarget,
  PairResult,
  ReceiverDevice,
  RemoteAction,
  TrayCommand,
  TrustedReceiver,
  UpdateCheckResult,
  UpdateProgress,
  VirtualDisplayState,
} from "../src/types";

let mediaPort: MessagePort | null = null;
ipcRenderer.on("cast:mediaPort", (event) => {
  mediaPort = event.ports[0] ?? null;
  mediaPort?.start();
});

const api: LanCastApi = {
  sources: {
    list: () => ipcRenderer.invoke("sources:list") as Promise<CaptureSource[]>,
    select: (id) => ipcRenderer.invoke("sources:select", id) as Promise<void>,
  },
  cast: {
    connect: (request) => ipcRenderer.invoke("cast:connect", request) as Promise<PairResult>,
    connectExtra: (request) => ipcRenderer.invoke("cast:connectExtra", request) as Promise<PairResult>,
    disconnectReceiver: (receiverId) => ipcRenderer.invoke("cast:disconnectReceiver", receiverId) as Promise<void>,
    sendPacket: (type, flags, timestampUs, payload) => {
      // MessagePort fast path for high-rate VIDEO (5) and AUDIO (6) frames: no invoke round trip.
      // The buffer is cloned, not transferred: Electron's MessagePortMain cannot receive transferred
      // ArrayBuffers and delivers such messages as null, which silently dropped all media (black TV).
      if (mediaPort && (type === 5 || type === 6)) {
        const buffer = payload.byteOffset === 0 && payload.byteLength === payload.buffer.byteLength
          ? payload.buffer
          : payload.slice().buffer;
        mediaPort.postMessage({ type, flags, timestampUs, buffer });
        return Promise.resolve(true);
      }
      return ipcRenderer.invoke("cast:sendPacket", type, flags, timestampUs, payload) as Promise<boolean>;
    },
    disconnect: () => ipcRenderer.invoke("cast:disconnect") as Promise<void>,
    onStatus: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: CastStatus) => callback(value);
      ipcRenderer.on("cast:status", listener);
      return () => ipcRenderer.removeListener("cast:status", listener);
    },
    onControl: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: RemoteAction) => callback(value);
      ipcRenderer.on("cast:control", listener);
      return () => ipcRenderer.removeListener("cast:control", listener);
    },
    onHidInput: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: HidInputEvent) => callback(value);
      ipcRenderer.on("cast:hidInput", listener);
      return () => ipcRenderer.removeListener("cast:hidInput", listener);
    },
    setRemoteInputEnabled: (enabled) => ipcRenderer.invoke("cast:setRemoteInputEnabled", enabled) as Promise<void>,
    simulateHidInput: (event) => ipcRenderer.invoke("cast:simulateHidInput", event) as Promise<void>,
    sendCecWake: (receiverId) => ipcRenderer.invoke("cast:sendCecWake", receiverId) as Promise<string>,
    sendClipboard: (text, receiverId) => ipcRenderer.invoke("cast:sendClipboard", text, receiverId) as Promise<string>,
    dropMedia: (request: MediaDropRequest) => ipcRenderer.invoke("cast:dropMedia", request) as Promise<string>,
    onClipboardReceived: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: string) => callback(value);
      ipcRenderer.on("cast:clipboardReceived", listener);
      return () => ipcRenderer.removeListener("cast:clipboardReceived", listener);
    },
    reportState: (state) => ipcRenderer.invoke("cast:reportState", state) as Promise<void>,
    onTrayCommand: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: TrayCommand) => callback(value);
      ipcRenderer.on("tray:command", listener);
      return () => ipcRenderer.removeListener("tray:command", listener);
    },
  },
  wake: {
    sendWol: (macAddress, host) => ipcRenderer.invoke("wake:sendWol", macAddress, host) as Promise<string>,
  },
  virtualDisplay: {
    getState: () => ipcRenderer.invoke("virtualDisplay:getState") as Promise<VirtualDisplayState>,
    setExtended: (enabled, width, height, refreshHz) =>
      ipcRenderer.invoke("virtualDisplay:setExtended", enabled, width, height, refreshHz) as Promise<VirtualDisplayState>,
  },
  lanWebReceiver: {
    getState: () => ipcRenderer.invoke("webReceiver:getState") as Promise<LanWebReceiverState>,
    setEnabled: (enabled) => ipcRenderer.invoke("webReceiver:setEnabled", enabled) as Promise<LanWebReceiverState>,
  },
  trust: {
    list: () => ipcRenderer.invoke("trust:list") as Promise<TrustedReceiver[]>,
    forget: (receiverId) => ipcRenderer.invoke("trust:forget", receiverId) as Promise<void>,
    forgetAll: () => ipcRenderer.invoke("trust:forgetAll") as Promise<void>,
  },
  capture: {
    prepare: (sourceId, systemAudio, audioRouting) =>
      ipcRenderer.invoke("capture:prepare", sourceId, systemAudio, audioRouting) as Promise<void>,
    getCapabilities: () => ipcRenderer.invoke("capture:getCapabilities") as Promise<NativeCaptureCapabilities>,
    listAudioApps: () => ipcRenderer.invoke("capture:listAudioApps") as Promise<AudioAppTarget[]>,
  },
  discovery: {
    onDevices: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: ReceiverDevice[]) => callback(value);
      ipcRenderer.on("discovery:devices", listener);
      return () => ipcRenderer.removeListener("discovery:devices", listener);
    },
    scanNow: (knownHosts) => ipcRenderer.invoke("discovery:scan", knownHosts) as Promise<number>,
  },
  adb: {
    listDevices: () => ipcRenderer.invoke("adb:list") as Promise<AdbDevice[]>,
    forward: (serial) => ipcRenderer.invoke("adb:forward", serial) as Promise<void>,
    removeForward: (serial) => ipcRenderer.invoke("adb:removeForward", serial) as Promise<void>,
    installReceiver: (serial) => ipcRenderer.invoke("adb:installReceiver", serial) as Promise<string>,
    launchReceiver: (serial) => ipcRenderer.invoke("adb:launchReceiver", serial) as Promise<void>,
  },
  system: {
    openDisplaySettings: () => ipcRenderer.invoke("system:displaySettings") as Promise<void>,
    checkForUpdates: () => ipcRenderer.invoke("system:checkForUpdates") as Promise<UpdateCheckResult>,
    installUpdate: (downloadUrl, assetName) => ipcRenderer.invoke("system:installUpdate", downloadUrl, assetName) as Promise<string>,
    onUpdateProgress: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: UpdateProgress) => callback(value);
      ipcRenderer.on("system:updateProgress", listener);
      return () => ipcRenderer.removeListener("system:updateProgress", listener);
    },
    openExternal: (url) => ipcRenderer.invoke("system:openExternal", url) as Promise<void>,
    getPowerState: () => ipcRenderer.invoke("system:getPowerState") as Promise<boolean>,
    getAppPrefs: () => ipcRenderer.invoke("system:getAppPrefs") as Promise<AppPrefs>,
    getHostInfo: () => ipcRenderer.invoke("system:getHostInfo") as Promise<HostInfo>,
    setAppPrefs: (prefs) => ipcRenderer.invoke("system:setAppPrefs", prefs) as Promise<AppPrefs>,
    onPowerState: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: boolean) => callback(value);
      ipcRenderer.on("system:powerState", listener);
      return () => ipcRenderer.removeListener("system:powerState", listener);
    },
  },
  smoke: {
    getTarget: () => ipcRenderer.invoke("smoke:getTarget") as Promise<SmokeTarget | null>,
  },
};

contextBridge.exposeInMainWorld("lancast", api);
