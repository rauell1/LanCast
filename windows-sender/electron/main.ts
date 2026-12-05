import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, session as electronSession, shell, Tray } from "electron";
import path from "node:path";
import { CastSession } from "./castSession";
import { ReceiverDiscovery } from "./discovery";
import { CaptureSourceController } from "./encoder";
import { forwardReceiverPort, installReceiverApk, launchReceiver, listAdbDevices, removeReceiverForward } from "./adbBridge";
import { TrustStore } from "./trustStore";
import type { CastStatus } from "../src/types";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
const discovery = new ReceiverDiscovery();
const captureController = new CaptureSourceController();
let session: CastSession;
let trustStore: TrustStore;
const forwardedSerials = new Set<string>();

function publishStatus(status: CastStatus): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:status", status);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: "#0a0b10",
    title: "LanCast",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.on("minimize", () => { mainWindow?.hide(); });
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  if (!app.isPackaged) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
}

function createTray(): void {
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="2" y="2" width="28" height="28" rx="8" fill="#6d7cff"/><path d="M13 9v14l11-7z" fill="#fff"/></svg>`;
    const icon = nativeImage.createFromBuffer(Buffer.from(svg));
    tray = new Tray(icon);
    tray.setToolTip("LanCast — local screen casting");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Show LanCast", click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { type: "separator" },
      { label: "Quit", click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
  } catch { tray = null; }
}

function registerIpc(): void {
  ipcMain.handle("sources:list", async () => captureController.listSources());
  ipcMain.handle("sources:select", async (_event, id: unknown) => {
    if (typeof id !== "string") throw new Error("Invalid capture source.");
    captureController.configure(id, false);
  });
  ipcMain.handle("capture:prepare", async (_event, sourceId: unknown, systemAudio: unknown) => {
    if (typeof sourceId !== "string" || typeof systemAudio !== "boolean") throw new Error("Invalid capture configuration.");
    captureController.configure(sourceId, systemAudio);
  });
  ipcMain.handle("cast:connect", async (_event, request: unknown) => {
    if (!request || typeof request !== "object") throw new Error("Invalid connection details.");
    const { host, port, pin, remember } = request as Record<string, unknown>;
    if (typeof host !== "string" || typeof port !== "number" || (pin !== undefined && typeof pin !== "string") || typeof remember !== "boolean") {
      throw new Error("Invalid connection details.");
    }
    return session.connect({ host, port, pin: pin || undefined, remember, autoReconnect: true });
  });
  ipcMain.handle("trust:list", async () => trustStore.list());
  ipcMain.handle("trust:forget", async (_event, receiverId: unknown) => {
    if (typeof receiverId === "string") trustStore.forget(receiverId);
  });
  ipcMain.handle("trust:forgetAll", async () => { trustStore.forgetAll(); });
  ipcMain.handle("cast:sendPacket", async (_event, type: unknown, flags: unknown, timestamp: unknown, payload: unknown) => {
    if (typeof type !== "number" || typeof flags !== "number" || typeof timestamp !== "number" || !(payload instanceof Uint8Array)) return false;
    return session.send(type, flags, timestamp, payload);
  });
  ipcMain.handle("cast:disconnect", async () => { await session.disconnect(); });
  ipcMain.handle("adb:list", async () => listAdbDevices());
  ipcMain.handle("adb:forward", async (_event, serial: unknown) => {
    if (typeof serial !== "string") throw new Error("Choose a USB device first.");
    await forwardReceiverPort(serial);
    forwardedSerials.add(serial);
  });
  ipcMain.handle("adb:removeForward", async (_event, serial: unknown) => {
    if (typeof serial !== "string") return;
    await removeReceiverForward(serial);
    forwardedSerials.delete(serial);
  });
  ipcMain.handle("adb:installReceiver", async (_event, serial: unknown) => {
    if (typeof serial !== "string") throw new Error("Choose a USB device first.");
    const options = {
      title: "Select the LanCast TV APK",
      filters: [{ name: "Android package", extensions: ["apk"] }],
      properties: ["openFile"] as Array<"openFile">,
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return "APK installation cancelled.";
    const message = await installReceiverApk(serial, result.filePaths[0]);
    try {
      await launchReceiver(serial);
      return `${message} LanCast TV has been opened on the television.`;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return `${message} Automatic launch failed: ${detail}`;
    }
  });
  ipcMain.handle("adb:launchReceiver", async (_event, serial: unknown) => {
    if (typeof serial !== "string") throw new Error("Choose a USB device first.");
    await launchReceiver(serial);
  });
  ipcMain.handle("system:displaySettings", async () => {
    await shell.openExternal("ms-settings:display");
  });
}

app.whenReady().then(() => {
  trustStore = new TrustStore(path.join(app.getPath("userData"), "trusted-receivers.json"), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (sealed) => safeStorage.decryptString(sealed),
  });
  session = new CastSession(
    (status) => publishStatus(status),
    trustStore,
    (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:control", action); },
  );
  registerIpc();
  // Install the local capture broker used by getDisplayMedia in the renderer.
  electronSession.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    void captureController.resolveDisplayRequest(callback);
  });
  createWindow();
  createTray();
  discovery.start((devices) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("discovery:devices", devices);
  });
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else { mainWindow?.show(); mainWindow?.focus(); } });
});

app.on("before-quit", () => {
  isQuitting = true;
  discovery.stop();
  void session?.disconnect();
  for (const serial of forwardedSerials) void removeReceiverForward(serial);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
