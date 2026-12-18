import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, MessageChannelMain, nativeImage, powerMonitor, safeStorage, session as electronSession, shell, Tray } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CastSession } from "./castSession";
import { ReceiverDiscovery } from "./discovery";
import { CaptureSourceController } from "./encoder";
import { forwardReceiverPort, installReceiverApk, launchReceiver, listAdbDevices, removeReceiverForward } from "./adbBridge";
import { HidInputRouter } from "./hidInjector";
import { LanWebReceiverServer } from "./lanWebReceiverServer";
import { MultiCastManager } from "./multiCastManager";
import { listAudioAppTargets, probeNativeCaptureCapabilities } from "./nativeCaptureBackend";
import { TrustStore } from "./trustStore";
import { checkGitHubRelease, downloadReleaseAsset, isTrustedUrl } from "./updater";
import { VirtualDisplayManager } from "./virtualDisplay";
import { sendWakeOnLan } from "./wakeOnLan";
import { parseSmokeTarget } from "./smokeTest";
import { encodeHidEvent, type HidInputEvent } from "../shared/hidInput";
import type { AppPrefs, CastStatus, ConnectedReceiver, MediaDropRequest, TransportMode, TrayCommand } from "../src/types";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let appPrefs: AppPrefs = { launchOnStartup: false, minimizeToTray: false };
const smokeTarget = parseSmokeTarget(process.env.LANCAST_SMOKE_TEST);
if (smokeTarget) {
  // Keep smoke runs away from the user's real settings, trusted TVs and saved profiles.
  app.setPath("userData", path.join(app.getPath("temp"), `lancast-smoke-${process.pid}`));
}
const discovery = new ReceiverDiscovery();
const captureController = new CaptureSourceController();
const multiCast = new MultiCastManager();
const virtualDisplay = new VirtualDisplayManager();
const hidRouter = new HidInputRouter((event) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:hidInput", event);
});
let lanWebReceiver: LanWebReceiverServer;
let session: CastSession;
let trustStore: TrustStore;
const extraStatuses = new Map<string, ConnectedReceiver>();
let lastPrimaryStatus: CastStatus | null = null;
const forwardedSerials = new Set<string>();
let trayState = { casting: false, paused: false, receiverName: null as string | null, paired: false };

function appPrefsPath(): string {
  return path.join(app.getPath("userData"), "app-prefs.json");
}

function loadAppPrefs(): AppPrefs {
  try {
    const raw = fs.readFileSync(appPrefsPath(), "utf8");
    const parsed = JSON.parse(raw) as Partial<AppPrefs>;
    return {
      launchOnStartup: typeof parsed.launchOnStartup === "boolean" ? parsed.launchOnStartup : false,
      minimizeToTray: typeof parsed.minimizeToTray === "boolean" ? parsed.minimizeToTray : false,
    };
  } catch {
    return { launchOnStartup: false, minimizeToTray: false };
  }
}

function saveAppPrefs(next: AppPrefs): void {
  appPrefs = next;
  try {
    fs.writeFileSync(appPrefsPath(), JSON.stringify(next, null, 2), "utf8");
  } catch { /* Ignore disk write issues */ }
  try {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: next.launchOnStartup });
  } catch { /* Unsupported on some Linux desktops */ }
}

function sendTrayCommand(command: TrayCommand): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("tray:command", command);
}

function refreshTrayMenu(): void {
  if (!tray) return;
  const statusLabel = trayState.casting
    ? `${trayState.paused ? "Paused" : "Casting"}${trayState.receiverName ? ` · ${trayState.receiverName}` : ""}`
    : trayState.paired
      ? `Connected${trayState.receiverName ? ` · ${trayState.receiverName}` : ""}`
      : "Not connected";
  tray.setToolTip(`LanCast — ${statusLabel}`);
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: statusLabel, enabled: false },
    { type: "separator" },
    { label: "Show LanCast", click: () => { mainWindow?.show(); mainWindow?.focus(); } },
  ];
  if (trayState.casting) {
    items.push(
      { label: trayState.paused ? "Resume casting (Ctrl+Shift+P)" : "Pause casting (Ctrl+Shift+P)", click: () => sendTrayCommand("toggle-pause") },
      { label: "Stop casting", click: () => sendTrayCommand("stop-casting") },
    );
  }
  items.push(
    { type: "separator" },
    { label: "Quit", click: () => { app.quit(); } },
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function publishStatus(status: CastStatus): void {
  lastPrimaryStatus = status;
  if (smokeTarget) console.log(`[status] connected=${status.connected} paired=${status.paired} ${status.message}`);
  const connectedReceivers: ConnectedReceiver[] = [];
  if (status.paired && status.receiverId && status.receiverName) {
    connectedReceivers.push({
      receiverId: status.receiverId,
      name: status.receiverName,
      host: "LAN",
      port: 8989,
      latencyMs: status.latencyMs,
      transport: status.activeTransport ?? "tcp",
      fecRecovered: status.fecRecovered ?? 0,
    });
  }
  for (const extra of extraStatuses.values()) {
    if (!connectedReceivers.some((r) => r.receiverId === extra.receiverId)) connectedReceivers.push(extra);
  }
  const enriched: CastStatus = { ...status, connectedReceivers };
  trayState = { ...trayState, paired: enriched.paired, receiverName: enriched.receiverName };
  if (!enriched.connected && !enriched.reconnecting) {
    trayState = { ...trayState, casting: false, paused: false };
  }
  refreshTrayMenu();
  lanWebReceiver?.broadcastStatus({
    connected: enriched.connected,
    paired: enriched.paired,
    receiverName: enriched.receiverName,
    latencyMs: enriched.latencyMs,
    transport: enriched.activeTransport ?? "tcp",
    message: enriched.message,
  });
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:status", enriched);
}

function loadAppIcon(): Electron.NativeImage {
  const iconPath = path.join(__dirname, "../../build/icon.png");
  const fromFile = nativeImage.createFromPath(iconPath);
  if (!fromFile.isEmpty()) return fromFile;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 36 36"><rect x="2" y="2" width="32" height="32" rx="10" fill="#6d7cff"/><path d="M15 10v16l12-8z" fill="#fff"/></svg>`;
  return nativeImage.createFromBuffer(Buffer.from(svg));
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: "#0a0b10",
    title: "LanCast",
    icon: loadAppIcon(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Prevent Chromium from throttling capture/encode/timers when minimized to the system tray.
      backgroundThrottling: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.webContents.on("did-finish-load", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    port1.on("message", (event) => {
      const msg = event.data as { type?: number; flags?: number; timestampUs?: number; buffer?: ArrayBuffer } | null;
      if (!msg || typeof msg.type !== "number" || typeof msg.flags !== "number" || typeof msg.timestampUs !== "number" || !(msg.buffer instanceof ArrayBuffer)) return;
      const payload = new Uint8Array(msg.buffer);
      if (multiCast.size > 0) multiCast.broadcast(msg.type, msg.flags, msg.timestampUs, payload);
      else session?.send(msg.type, msg.flags, msg.timestampUs, payload);
    });
    port1.start();
    mainWindow.webContents.postMessage("cast:mediaPort", null, [port2]);
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  if (smokeTarget) {
    // Surface renderer logs on stdout so CI shows why a smoke run failed.
    mainWindow.webContents.on("console-message", (event) => console.log(`[renderer] ${event.message}`));
  }
  mainWindow.on("minimize", () => {
    // Only hide to tray when actively casting; otherwise minimize normally to the taskbar.
    if (trayState.casting && tray) mainWindow?.hide();
  });
  mainWindow.on("close", (event) => {
    if (appPrefs.minimizeToTray && tray && !isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      return;
    }
    // Closing the window stops casting and exits cleanly so sessions never get stuck in the background.
    if (trayState.casting) sendTrayCommand("stop-casting");
    void session?.disconnect();
  });
  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://127.0.0.1:5173";
  if (!app.isPackaged) void mainWindow.loadURL(devUrl);
  else void mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
}

function createTray(): void {
  try {
    const icon = loadAppIcon().resize({ width: 32, height: 32 });
    tray = new Tray(icon);
    refreshTrayMenu();
    tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
  } catch { tray = null; }
}

function registerIpc(): void {
  ipcMain.handle("smoke:getTarget", async () => smokeTarget);
  ipcMain.handle("sources:list", async () => captureController.listSources());
  ipcMain.handle("sources:select", async (_event, id: unknown) => {
    if (typeof id !== "string") throw new Error("Invalid capture source.");
    captureController.configure(id, false);
  });
  ipcMain.handle("capture:prepare", async (_event, sourceId: unknown, systemAudio: unknown) => {
    if (typeof sourceId !== "string" || typeof systemAudio !== "boolean") throw new Error("Invalid capture configuration.");
    captureController.configure(sourceId, systemAudio);
  });
  ipcMain.handle("capture:getCapabilities", async () => probeNativeCaptureCapabilities());
  ipcMain.handle("capture:listAudioApps", async () => listAudioAppTargets());
  ipcMain.handle("cast:connect", async (_event, request: unknown) => {
    if (!request || typeof request !== "object") throw new Error("Invalid connection details.");
    const { host, port, pin, remember, transport, mac, autoWake } = request as Record<string, unknown>;
    if (typeof host !== "string" || typeof port !== "number" || (pin !== undefined && typeof pin !== "string") || typeof remember !== "boolean") {
      throw new Error("Invalid connection details.");
    }
    if (autoWake === true && typeof mac === "string" && mac.trim()) {
      await sendWakeOnLan(mac).catch(() => undefined);
    }
    const result = await session.connect({
      host,
      port,
      pin: pin || undefined,
      remember,
      autoReconnect: true,
      transport: transport === "tcp" || transport === "udp-fec" || transport === "auto" ? (transport as TransportMode) : "auto",
    });
    multiCast.add(result.receiverId, session);
    if (autoWake === true) session.sendCecWake();
    return result;
  });
  ipcMain.handle("cast:connectExtra", async (_event, request: unknown) => {
    if (!request || typeof request !== "object") throw new Error("Invalid connection details.");
    const { host, port, pin, remember, transport } = request as Record<string, unknown>;
    if (typeof host !== "string" || typeof port !== "number" || (pin !== undefined && typeof pin !== "string") || typeof remember !== "boolean") {
      throw new Error("Invalid connection details.");
    }
    const result = await multiCast.connectExtra(
      () => new CastSession(
        (st) => {
          if (st.paired && st.receiverId && st.receiverName) {
            extraStatuses.set(st.receiverId, {
              receiverId: st.receiverId,
              name: st.receiverName,
              host,
              port,
              latencyMs: st.latencyMs,
              transport: st.activeTransport ?? "tcp",
              fecRecovered: st.fecRecovered ?? 0,
            });
          } else if (st.receiverId) {
            extraStatuses.delete(st.receiverId);
          }
          if (lastPrimaryStatus) publishStatus(lastPrimaryStatus);
        },
        trustStore,
        (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:control", action); },
        undefined,
        (payload) => { hidRouter.ingestPacket(payload); },
      ),
      {
        host,
        port,
        pin: pin || undefined,
        remember,
        autoReconnect: true,
        transport: transport === "tcp" || transport === "udp-fec" || transport === "auto" ? (transport as TransportMode) : "auto",
      },
    );
    extraStatuses.set(result.receiverId, {
      receiverId: result.receiverId,
      name: result.receiverName,
      host,
      port,
      latencyMs: null,
      transport: result.transport ?? "tcp",
      fecRecovered: 0,
    });
    if (lastPrimaryStatus) publishStatus(lastPrimaryStatus);
    return result;
  });
  ipcMain.handle("cast:disconnectReceiver", async (_event, receiverId: unknown) => {
    if (typeof receiverId !== "string") return;
    if (lastPrimaryStatus?.receiverId === receiverId) {
      await session.disconnect();
      multiCast.remove(receiverId);
      return;
    }
    multiCast.remove(receiverId);
    extraStatuses.delete(receiverId);
    if (lastPrimaryStatus) publishStatus(lastPrimaryStatus);
  });
  ipcMain.handle("cast:setRemoteInputEnabled", async (_event, enabled: unknown) => {
    hidRouter.setEnabled(Boolean(enabled));
  });
  ipcMain.handle("cast:simulateHidInput", async (_event, event: unknown) => {
    if (!event || typeof event !== "object") return;
    hidRouter.ingestPacket(encodeHidEvent(event as HidInputEvent));
  });
  ipcMain.handle("cast:sendCecWake", async () => {
    const ok = session.sendCecWake();
    return ok ? "Sent HDMI-CEC One-Touch Play wake packet to TV." : "Connect to a TV first to send HDMI-CEC wake.";
  });
  ipcMain.handle("cast:sendClipboard", async (_event, text: unknown) => {
    if (typeof text !== "string" || !text.trim()) throw new Error("Enter text to sync to your TV clipboard.");
    const ok = session.sendClipboardSync(text);
    if (!ok) throw new Error("Connect to a TV before syncing clipboard text.");
    return `Synced ${text.length} characters to TV clipboard (AES-256-GCM encrypted).`;
  });
  ipcMain.handle("cast:dropMedia", async (_event, request: unknown) => {
    if (!request || typeof request !== "object") throw new Error("Invalid media drop payload.");
    const drop = request as MediaDropRequest;
    const ok = session.sendMediaDrop(drop);
    if (!ok) throw new Error("Connect to a TV before dropping files or APKs.");
    return `Queued ${drop.kind.toUpperCase()} "${drop.fileName}" over encrypted LAN channel.`;
  });
  ipcMain.handle("wake:sendWol", async (_event, macAddress: unknown, host: unknown) => {
    if (typeof macAddress !== "string") throw new Error("Enter a valid MAC address.");
    await sendWakeOnLan(macAddress, typeof host === "string" && host.trim() ? host.trim() : "255.255.255.255");
    return `Sent 102-byte Wake-on-LAN magic packet to ${macAddress}.`;
  });
  ipcMain.handle("virtualDisplay:getState", async () => virtualDisplay.getState());
  ipcMain.handle("virtualDisplay:setExtended", async (_event, enabled: unknown, width: unknown, height: unknown, refreshHz: unknown) => {
    return virtualDisplay.setExtended(Boolean(enabled), Number(width) || 1920, Number(height) || 1080, Number(refreshHz) || 60);
  });
  ipcMain.handle("webReceiver:getState", async () => lanWebReceiver.getState());
  ipcMain.handle("webReceiver:setEnabled", async (_event, enabled: unknown) => {
    return enabled ? lanWebReceiver.start() : lanWebReceiver.stop();
  });
  ipcMain.handle("cast:reportState", async (_event, state: unknown) => {
    if (!state || typeof state !== "object") return;
    const { casting, paused } = state as Record<string, unknown>;
    if (typeof casting === "boolean" && typeof paused === "boolean") {
      trayState = { ...trayState, casting, paused };
      refreshTrayMenu();
    }
  });
  ipcMain.handle("trust:list", async () => trustStore.list());
  ipcMain.handle("trust:forget", async (_event, receiverId: unknown) => {
    if (typeof receiverId === "string") trustStore.forget(receiverId);
  });
  ipcMain.handle("trust:forgetAll", async () => { trustStore.forgetAll(); });
  ipcMain.handle("cast:sendPacket", async (_event, type: unknown, flags: unknown, timestamp: unknown, payload: unknown) => {
    if (typeof type !== "number" || typeof flags !== "number" || typeof timestamp !== "number" || !(payload instanceof Uint8Array)) return false;
    if (multiCast.size > 0) return multiCast.broadcast(type, flags, timestamp, payload);
    return session.send(type, flags, timestamp, payload);
  });
  ipcMain.handle("cast:disconnect", async () => {
    extraStatuses.clear();
    await multiCast.disconnectAll();
    await session.disconnect();
  });
  ipcMain.handle("discovery:scan", async (_event, knownHosts: unknown) => {
    const hosts = Array.isArray(knownHosts) ? knownHosts.filter((h): h is string => typeof h === "string") : [];
    return discovery.scanLan(hosts);
  });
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
    if (process.platform === "win32") await shell.openExternal("ms-settings:display");
    else if (process.platform === "darwin") await shell.openExternal("x-apple.systempreferences:com.apple.Displays-Settings.extension");
  });
  ipcMain.handle("system:checkForUpdates", async () => checkGitHubRelease(app.getVersion()));
  ipcMain.handle("system:getHostInfo", async () => ({
    appVersion: app.getVersion(),
    platform: process.platform,
    osRelease: os.release(),
    arch: process.arch,
    electron: process.versions.electron ?? "",
    chrome: process.versions.chrome ?? "",
  }));
  ipcMain.handle("system:installUpdate", async (_event, downloadUrl: unknown, assetName: unknown) => {
    if (typeof downloadUrl !== "string") throw new Error("Invalid update download URL.");
    const filePath = await downloadReleaseAsset(
      downloadUrl,
      typeof assetName === "string" ? assetName : null,
      (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("system:updateProgress", progress);
      },
    );
    // Launch the downloaded installer/portable EXE directly and exit LanCast so files aren't locked.
    if (process.platform === "win32") {
      try {
        const child = spawn(filePath, [], { detached: true, stdio: "ignore", windowsHide: false });
        child.unref();
      } catch {
        const launchError = await shell.openPath(filePath);
        if (launchError) throw new Error(`Could not launch update installer: ${launchError}`);
      }
      setTimeout(() => { app.quit(); }, 450);
    } else {
      const launchError = await shell.openPath(filePath);
      if (launchError) throw new Error(`Could not launch update: ${launchError}`);
    }
    return `Downloaded and launched ${path.basename(filePath)}.`;
  });
  ipcMain.handle("system:openExternal", async (_event, url: unknown) => {
    if (typeof url === "string" && (isTrustedUrl(url, "https://github.com", "/rauell1/LanCast/") || isTrustedUrl(url, "https://rauell1.github.io", "/LanCast/"))) {
      await shell.openExternal(url);
    }
  });
  ipcMain.handle("system:getPowerState", () => powerMonitor.isOnBatteryPower());
  ipcMain.handle("system:getAppPrefs", () => appPrefs);
  ipcMain.handle("system:setAppPrefs", (_event, patch: unknown) => {
    if (!patch || typeof patch !== "object") return appPrefs;
    const obj = patch as Partial<AppPrefs>;
    const next: AppPrefs = {
      launchOnStartup: typeof obj.launchOnStartup === "boolean" ? obj.launchOnStartup : appPrefs.launchOnStartup,
      minimizeToTray: typeof obj.minimizeToTray === "boolean" ? obj.minimizeToTray : appPrefs.minimizeToTray,
    };
    saveAppPrefs(next);
    return next;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  appPrefs = loadAppPrefs();
  trustStore = new TrustStore(path.join(app.getPath("userData"), "trusted-receivers.json"), {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (sealed) => safeStorage.decryptString(sealed),
  });
  session = new CastSession(
    (status) => publishStatus(status),
    trustStore,
    (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:control", action); },
    undefined,
    (payload) => { hidRouter.ingestPacket(payload); },
  );
  lanWebReceiver = new LanWebReceiverServer({
    onHidPacket: (payload) => { hidRouter.ingestPacket(payload); },
    onControl: (action) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:control", action); },
    onClipboard: (text) => {
      try { clipboard.writeText(text); } catch { /* Ignore */ }
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cast:clipboardReceived", text);
    },
    getStatusSnapshot: () => ({
      connected: lastPrimaryStatus?.connected ?? false,
      paired: lastPrimaryStatus?.paired ?? false,
      receiverName: lastPrimaryStatus?.receiverName ?? null,
      latencyMs: lastPrimaryStatus?.latencyMs ?? null,
      transport: lastPrimaryStatus?.activeTransport ?? "tcp",
      message: lastPrimaryStatus?.message ?? "Ready on LAN",
    }),
  });
  void virtualDisplay.detectDriver();
  registerIpc();
  // Install the local capture broker used by getDisplayMedia in the renderer.
  electronSession.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    void captureController.resolveDisplayRequest(callback);
  });
  createWindow();
  createTray();
  try {
    globalShortcut.register("CommandOrControl+Shift+P", () => {
      if (trayState.casting) sendTrayCommand("toggle-pause");
    });
  } catch { /* Shortcut already claimed by another app. */ }
  // Automatically stop casting when the laptop goes to sleep or the screen is locked.
  powerMonitor.on("suspend", () => {
    if (trayState.casting) sendTrayCommand("stop-casting");
  });
  powerMonitor.on("lock-screen", () => {
    if (trayState.casting) sendTrayCommand("stop-casting");
  });
  powerMonitor.on("on-battery", () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("system:powerState", true);
  });
  powerMonitor.on("on-ac", () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("system:powerState", false);
  });
  discovery.start((devices) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("discovery:devices", devices);
  });
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else { mainWindow?.show(); mainWindow?.focus(); } });
});

app.on("before-quit", () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  discovery.stop();
  void lanWebReceiver?.stop();
  void multiCast.disconnectAll();
  void session?.disconnect();
  for (const serial of forwardedSerials) void removeReceiverForward(serial);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
