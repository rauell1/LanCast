import { contextBridge, ipcRenderer } from "electron";
import type {
  AdbDevice,
  AppPrefs,
  CaptureSource,
  CastStatus,
  LanCastApi,
  PairResult,
  ReceiverDevice,
  RemoteAction,
  TrayCommand,
  TrustedReceiver,
  UpdateCheckResult,
  UpdateProgress,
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
    sendPacket: (type, flags, timestampUs, payload) => {
      // Zero-copy MessagePort fast-path for high-rate VIDEO (5) and AUDIO (6) frames.
      if (mediaPort && (type === 5 || type === 6)) {
        const buffer = payload.byteOffset === 0 && payload.byteLength === payload.buffer.byteLength
          ? payload.buffer
          : payload.slice().buffer;
        mediaPort.postMessage({ type, flags, timestampUs, buffer }, [buffer]);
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
    reportState: (state) => ipcRenderer.invoke("cast:reportState", state) as Promise<void>,
    onTrayCommand: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: TrayCommand) => callback(value);
      ipcRenderer.on("tray:command", listener);
      return () => ipcRenderer.removeListener("tray:command", listener);
    },
  },
  trust: {
    list: () => ipcRenderer.invoke("trust:list") as Promise<TrustedReceiver[]>,
    forget: (receiverId) => ipcRenderer.invoke("trust:forget", receiverId) as Promise<void>,
    forgetAll: () => ipcRenderer.invoke("trust:forgetAll") as Promise<void>,
  },
  capture: {
    prepare: (sourceId, systemAudio) => ipcRenderer.invoke("capture:prepare", sourceId, systemAudio) as Promise<void>,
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
    setAppPrefs: (prefs) => ipcRenderer.invoke("system:setAppPrefs", prefs) as Promise<AppPrefs>,
    onPowerState: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: boolean) => callback(value);
      ipcRenderer.on("system:powerState", listener);
      return () => ipcRenderer.removeListener("system:powerState", listener);
    },
  },
};

contextBridge.exposeInMainWorld("lancast", api);
