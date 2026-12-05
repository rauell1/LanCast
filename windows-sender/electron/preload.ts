import { contextBridge, ipcRenderer } from "electron";
import type { AdbDevice, CaptureSource, CastStatus, LanCastApi, ReceiverDevice } from "../src/types";

const api: LanCastApi = {
  sources: {
    list: () => ipcRenderer.invoke("sources:list") as Promise<CaptureSource[]>,
    select: (id) => ipcRenderer.invoke("sources:select", id) as Promise<void>,
  },
  cast: {
    connect: (host, port, pin) => ipcRenderer.invoke("cast:connect", host, port, pin) as Promise<void>,
    sendPacket: (type, flags, timestampUs, payload) => ipcRenderer.invoke("cast:sendPacket", type, flags, timestampUs, payload) as Promise<boolean>,
    disconnect: () => ipcRenderer.invoke("cast:disconnect") as Promise<void>,
    onStatus: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, value: CastStatus) => callback(value);
      ipcRenderer.on("cast:status", listener);
      return () => ipcRenderer.removeListener("cast:status", listener);
    },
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
  },
};

contextBridge.exposeInMainWorld("lancast", api);
