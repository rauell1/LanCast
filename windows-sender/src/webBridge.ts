import { decodeHidEvent, encodeHidEvent, type HidInputEvent } from "../shared/hidInput";
import { buildWolMagicPacket, normalizeMacAddress } from "../shared/qrPairing";
import {
  VIRTUAL_DISPLAY_SOURCE_ID,
  type AdbDevice,
  type AppPrefs,
  type AudioAppTarget,
  type AudioCodecName,
  type CaptureSource,
  type CastStatus,
  type ConnectedReceiver,
  type ConnectRequest,
  type LanCastApi,
  type LanWebReceiverState,
  type MediaDropRequest,
  type NativeCaptureCapabilities,
  type PairResult,
  type ReceiverDevice,
  type RemoteAction,
  type TrayCommand,
  type TrustedReceiver,
  type UpdateCheckResult,
  type UpdateProgress,
  type VideoCodecName,
  type VirtualDisplayState,
} from "./types";

export const WEB_PREVIEW_PREFIX = "web-preview:";

const TRUST_STORAGE_KEY = "lancast.web.trusted.v1";
const PREFS_STORAGE_KEY = "lancast.web.prefs.v1";

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function makePreviewThumb(title: string, subtitle: string, accent: string, bg: string): string {
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg}"/>
          <stop offset="100%" stop-color="#0b0d14"/>
        </linearGradient>
      </defs>
      <rect width="320" height="180" fill="url(#g)"/>
      <rect x="18" y="20" width="284" height="140" rx="10" fill="rgba(255,255,255,0.03)" stroke="${accent}" stroke-opacity="0.35"/>
      <rect x="32" y="34" width="90" height="10" rx="5" fill="${accent}" fill-opacity="0.7"/>
      <rect x="32" y="54" width="210" height="8" rx="4" fill="rgba(255,255,255,0.16)"/>
      <rect x="32" y="70" width="160" height="8" rx="4" fill="rgba(255,255,255,0.1)"/>
      <text x="32" y="122" fill="#f2f3f8" font-family="sans-serif" font-size="14" font-weight="700">${title}</text>
      <text x="32" y="142" fill="#989cb0" font-family="sans-serif" font-size="11">${subtitle}</text>
    </svg>`,
  );
}

const DEFAULT_DEVICES: ReceiverDevice[] = [
  {
    id: "tv-living-room",
    name: "Living Room Android TV",
    ip: "192.168.1.45",
    port: 8989,
    udpPort: 8990,
    mac: "A4:7C:F2:19:88:01",
    features: ["fragments", "udp-media", "fec", "input-hid", "hdr10", "surround-51", "cec-wake", "qr-pair"],
    source: "mDNS",
    lastSeen: Date.now(),
    receiverId: "recv-living-room-01",
  },
  {
    id: "tv-bedroom",
    name: "Bedroom Google TV",
    ip: "192.168.1.72",
    port: 8989,
    udpPort: 8990,
    mac: "B8:27:EB:44:91:C2",
    features: ["fragments", "udp-media", "fec", "input-hid", "hdr10", "surround-51", "cec-wake"],
    source: "UDP",
    lastSeen: Date.now(),
    receiverId: "recv-bedroom-02",
  },
  {
    id: "tv-web-browser",
    name: "Zero-Install Web Receiver",
    ip: "127.0.0.1",
    port: 8989,
    udpPort: 8990,
    features: ["fragments", "udp-media", "fec", "input-hid", "qr-pair"],
    source: "LAN",
    lastSeen: Date.now(),
    receiverId: "recv-web-browser-03",
  },
];

const BASE_SOURCES: CaptureSource[] = [
  {
    id: `${WEB_PREVIEW_PREFIX}display-1`,
    name: "Display 1 (Preview Stream)",
    kind: "screen",
    displayIndex: 1,
    thumbnail: makePreviewThumb("Display 1 · 1920×1080", "Interactive web preview stream", "#7885ff", "#171c36"),
  },
  {
    id: "web-display-capture",
    name: "Share Browser Screen / Tab",
    kind: "screen",
    displayIndex: 2,
    thumbnail: makePreviewThumb("Screen / Window Capture", "Uses browser getDisplayMedia", "#68dca6", "#132422"),
  },
  {
    id: `${WEB_PREVIEW_PREFIX}window-browser`,
    name: "Browser — LanCast Dashboard",
    kind: "window",
    thumbnail: makePreviewThumb("LanCast Dashboard", "Single application window preview", "#8993ff", "#1a1b30"),
  },
  {
    id: `${WEB_PREVIEW_PREFIX}window-media`,
    name: "Media Player — 4K HDR Demo",
    kind: "window",
    thumbnail: makePreviewThumb("Media Player", "HDR10 & 5.1 surround audio preview", "#e9be76", "#261f1a"),
  },
  {
    id: `${WEB_PREVIEW_PREFIX}window-game`,
    name: "Steam — Cyberpunk 2077",
    kind: "window",
    thumbnail: makePreviewThumb("Steam · 120 FPS Gaming", "UDP + XOR-FEC & Gamepad passthrough", "#5eead4", "#102428"),
  },
];

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
  };
}

function getSafeStorage(override?: StorageLike): StorageLike {
  if (override) return override;
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch { /* Fallback to in-memory storage */ }
  return createMemoryStorage();
}

export interface WebBridgeOptions {
  storage?: StorageLike;
  enableTimers?: boolean;
}

/**
 * Browser fallback implementation of window.lancast supporting Protocol v3:
 * UDP+FEC transport, Multi-TV broadcast, Virtual Wireless Display, WoL/CEC wake,
 * HID gamepad/keyboard/mouse forwarding, and Zero-Install Web Receiver sync.
 */
export function createWebBridge(options: WebBridgeOptions = {}): LanCastApi {
  const storage = getSafeStorage(options.storage);
  const enableTimers = options.enableTimers ?? true;

  const statusListeners = new Set<(status: CastStatus) => void>();
  const controlListeners = new Set<(action: RemoteAction) => void>();
  const hidListeners = new Set<(event: HidInputEvent) => void>();
  const clipboardListeners = new Set<(text: string) => void>();
  const trayListeners = new Set<(command: TrayCommand) => void>();
  const deviceListeners = new Set<(devices: ReceiverDevice[]) => void>();
  const updateListeners = new Set<(progress: UpdateProgress) => void>();
  const powerListeners = new Set<(onBattery: boolean) => void>();

  let devices: ReceiverDevice[] = DEFAULT_DEVICES.map((d) => ({ ...d, lastSeen: Date.now() }));
  let connectedReceivers: ConnectedReceiver[] = [];
  let remoteInputEnabled = false;
  let lanReceiverState: LanWebReceiverState = {
    running: true,
    port: 8991,
    hostIp: "192.168.1.24",
    receiverUrl: "http://192.168.1.24:8991/?token=482910",
    phoneRemoteUrl: "http://192.168.1.24:8991/remote?token=482910",
    accessToken: "482910",
    connectedClients: 1,
  };
  let virtualDisplayState: VirtualDisplayState = {
    enabled: false,
    width: 1920,
    height: 1080,
    refreshHz: 60,
    driverAvailable: true,
    statusMessage: "Extended wireless display ready",
  };
  let epoch = 0;
  let fecRecoveredTotal = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  let status: CastStatus = {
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
    activeTransport: "udp-fec",
    fecRecovered: 0,
    connectedReceivers: [],
  };

  // Optional BroadcastChannel so a Zero-Install Web Receiver tab can exchange HID input with Sender.
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel("lancast-local-receiver");
      channel.onmessage = (ev: MessageEvent<{ kind?: string; bytes?: number[] }>) => {
        if (ev.data?.kind === "hid" && Array.isArray(ev.data.bytes) && remoteInputEnabled) {
          try {
            const decoded = decodeHidEvent(new Uint8Array(ev.data.bytes));
            for (const cb of hidListeners) cb(decoded);
          } catch { /* Ignore malformed HID */ }
        }
      };
    }
  } catch { channel = null; }

  const loadTrusted = (): TrustedReceiver[] => {
    try {
      const raw = storage.getItem(TRUST_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const saveTrusted = (list: TrustedReceiver[]) => {
    try { storage.setItem(TRUST_STORAGE_KEY, JSON.stringify(list)); } catch { /* Ignore */ }
  };

  const loadPrefs = (): AppPrefs => {
    try {
      const raw = storage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return { launchOnStartup: false, minimizeToTray: false };
      const parsed = JSON.parse(raw) as Partial<AppPrefs>;
      return {
        launchOnStartup: Boolean(parsed.launchOnStartup),
        minimizeToTray: Boolean(parsed.minimizeToTray),
      };
    } catch {
      return { launchOnStartup: false, minimizeToTray: false };
    }
  };

  const emitStatus = (next: CastStatus) => {
    status = {
      ...next,
      connectedReceivers: connectedReceivers.map((r) => ({ ...r })),
    };
    for (const cb of statusListeners) cb(status);
    try {
      channel?.postMessage({
        kind: "status",
        connected: status.connected,
        paired: status.paired,
        receiverName: status.receiverName,
        transport: status.activeTransport,
        latencyMs: status.latencyMs,
      });
    } catch { /* Ignore */ }
  };

  const emitDevices = () => {
    const snapshot = devices.map((d) => ({ ...d }));
    for (const cb of deviceListeners) cb(snapshot);
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    if (!enableTimers) return;
    let tick = 0;
    heartbeatTimer = setInterval(() => {
      if (!status.connected || !status.paired || connectedReceivers.length === 0) {
        stopHeartbeat();
        return;
      }
      tick += 1;
      const isUdp = status.activeTransport === "udp-fec";
      const baseMs = isUdp ? 3.8 : 6.4;
      const jitter = Math.sin(tick * 0.7) * (isUdp ? 0.6 : 1.4);
      if (isUdp && tick % 4 === 0) fecRecoveredTotal += 1;
      connectedReceivers = connectedReceivers.map((rec, idx) => ({
        ...rec,
        latencyMs: Math.round((baseMs + idx * 1.1 + jitter) * 10) / 10,
        fecRecovered: rec.transport === "udp-fec" ? fecRecoveredTotal : 0,
      }));
      emitStatus({
        ...status,
        latencyMs: connectedReceivers[0]?.latencyMs ?? baseMs,
        fecRecovered: fecRecoveredTotal,
        socketBufferedBytes: isUdp ? 6_000 : 24_000 + (tick % 3) * 6_000,
        tvStats: {
          p95JitterMs: isUdp ? 1.4 : 2.8,
          decodeMs: 3.9,
          videoQueueDepth: 1,
          audioBufferMs: isUdp ? 22 : 32,
          audioUnderruns: 0,
          droppedFrames: 0,
        },
      });
    }, 1_000);
  };

  const pairReceiver = async (request: ConnectRequest, append: boolean): Promise<PairResult> => {
    const host = request.host.trim();
    if (!host) throw new Error("Enter a TV IP address or pick a discovered TV.");

    const matched = devices.find((d) => d.ip === host);
    const receiverId = matched?.receiverId ?? `recv-${host.replace(/[^a-zA-Z0-9]/g, "-")}`;
    const receiverName = matched?.name ?? `LanCast TV (${host})`;

    const trustedList = loadTrusted();
    const alreadyTrusted = trustedList.some((entry) => entry.receiverId === receiverId);
    const pin = (request.pin ?? "").trim();

    if (!alreadyTrusted && !/^\d{4}$/.test(pin)) {
      throw new Error("Enter the 4-digit PIN displayed on your TV screen (for preview, any 4 digits like 1234 work).");
    }

    const mac = request.mac ? normalizeMacAddress(request.mac) ?? undefined : matched?.mac;
    const isTrusted = alreadyTrusted || request.remember;
    if (request.remember && !alreadyTrusted) {
      saveTrusted([...trustedList, { receiverId, name: receiverName, pairedAt: Date.now(), mac }]);
    }

    const transport: "udp-fec" | "tcp" = request.transport === "tcp" ? "tcp" : "udp-fec";
    const entry: ConnectedReceiver = {
      receiverId,
      name: receiverName,
      host,
      port: request.port,
      latencyMs: transport === "udp-fec" ? 3.8 : 6.4,
      transport,
      fecRecovered: 0,
    };

    if (append) {
      const exists = connectedReceivers.some((r) => r.receiverId === receiverId);
      connectedReceivers = exists
        ? connectedReceivers.map((r) => (r.receiverId === receiverId ? entry : r))
        : [...connectedReceivers, entry];
    } else {
      connectedReceivers = [entry];
      fecRecoveredTotal = 0;
    }

    const codecs: VideoCodecName[] = ["av1", "h265", "h264"];
    const audioCodecs: AudioCodecName[] = ["opus", "pcm_s24le", "pcm_s16le"];
    epoch += 1;

    const multiLabel = connectedReceivers.length > 1
      ? `${connectedReceivers.length} TVs synced (${connectedReceivers.map((r) => r.name).join(" + ")})`
      : `${receiverName} (${host}:${request.port})`;

    emitStatus({
      connected: true,
      paired: true,
      message: `Paired with ${multiLabel} via ${transport === "udp-fec" ? "UDP + FEC" : "TCP"}`,
      latencyMs: entry.latencyMs,
      backPressure: false,
      socketBufferedBytes: 0,
      reconnecting: false,
      epoch,
      receiverId: connectedReceivers[0].receiverId,
      receiverName: connectedReceivers.length > 1 ? `${connectedReceivers.length} TVs` : connectedReceivers[0].name,
      trusted: isTrusted,
      codecs,
      audioCodecs,
      activeTransport: transport,
      fecRecovered: fecRecoveredTotal,
    });
    startHeartbeat();

    return {
      receiverId,
      receiverName,
      trusted: isTrusted,
      codecs,
      audioCodecs,
      transport,
    };
  };

  return {
    sources: {
      list: async () => {
        const list = BASE_SOURCES.map((source) => ({ ...source }));
        if (virtualDisplayState.enabled) {
          list.unshift({
            id: VIRTUAL_DISPLAY_SOURCE_ID,
            name: `Extended Wireless TV (${virtualDisplayState.width}×${virtualDisplayState.height} @ ${virtualDisplayState.refreshHz} Hz)`,
            kind: "screen",
            displayIndex: 3,
            isVirtualDisplay: true,
            thumbnail: makePreviewThumb(
              `Virtual Display · ${virtualDisplayState.width}×${virtualDisplayState.height}`,
              `Extended 2nd monitor @ ${virtualDisplayState.refreshHz} Hz`,
              "#68dca6",
              "#10252a",
            ),
          });
        }
        return list;
      },
      select: async () => undefined,
    },
    cast: {
      connect: (request) => pairReceiver(request, false),
      connectExtra: (request) => pairReceiver(request, true),
      disconnectReceiver: async (receiverId) => {
        connectedReceivers = connectedReceivers.filter((r) => r.receiverId !== receiverId);
        if (connectedReceivers.length === 0) {
          stopHeartbeat();
          emitStatus({
            connected: false,
            paired: false,
            message: "Disconnected · Select a TV to cast",
            latencyMs: null,
            backPressure: false,
            socketBufferedBytes: 0,
            reconnecting: false,
            epoch,
            receiverId: null,
            receiverName: null,
            trusted: false,
            codecs: [],
            audioCodecs: [],
            activeTransport: "udp-fec",
            fecRecovered: 0,
          });
        } else {
          const primary = connectedReceivers[0];
          emitStatus({
            ...status,
            receiverId: primary.receiverId,
            receiverName: connectedReceivers.length > 1 ? `${connectedReceivers.length} TVs` : primary.name,
            message: `Casting to ${connectedReceivers.map((r) => r.name).join(" + ")}`,
          });
        }
      },
      sendPacket: async () => status.connected && status.paired,
      disconnect: async () => {
        stopHeartbeat();
        connectedReceivers = [];
        fecRecoveredTotal = 0;
        emitStatus({
          connected: false,
          paired: false,
          message: "Disconnected · Select a TV to cast",
          latencyMs: null,
          backPressure: false,
          socketBufferedBytes: 0,
          reconnecting: false,
          epoch,
          receiverId: null,
          receiverName: null,
          trusted: false,
          codecs: [],
          audioCodecs: [],
          activeTransport: "udp-fec",
          fecRecovered: 0,
        });
      },
      onStatus: (callback) => {
        statusListeners.add(callback);
        callback(status);
        return () => { statusListeners.delete(callback); };
      },
      onControl: (callback) => {
        controlListeners.add(callback);
        return () => { controlListeners.delete(callback); };
      },
      onHidInput: (callback) => {
        hidListeners.add(callback);
        return () => { hidListeners.delete(callback); };
      },
      setRemoteInputEnabled: async (enabled) => {
        remoteInputEnabled = enabled;
      },
      simulateHidInput: async (event) => {
        if (!remoteInputEnabled) return;
        const encoded = encodeHidEvent(event);
        const decoded = decodeHidEvent(encoded);
        for (const cb of hidListeners) cb(decoded);
      },
      sendCecWake: async (receiverId) => {
        const target = connectedReceivers.find((r) => r.receiverId === receiverId) ?? connectedReceivers[0];
        return target
          ? `Sent HDMI-CEC One-Touch Play wake to ${target.name}.`
          : "Sent HDMI-CEC wake command.";
      },
      sendClipboard: async (text, receiverId) => {
        const clean = text.trim();
        if (!clean) throw new Error("Enter text or a link to sync over LAN.");
        const target = connectedReceivers.find((r) => r.receiverId === receiverId) ?? connectedReceivers[0];
        try { channel?.postMessage({ kind: "clipboard", text: clean }); } catch { /* Ignore */ }
        return target
          ? `Encrypted & synced ${clean.length} chars to ${target.name} clipboard.`
          : `Queued ${clean.length} chars for LAN clipboard sync.`;
      },
      dropMedia: async (request: MediaDropRequest) => {
        const target = connectedReceivers.find((r) => r.receiverId === request.receiverId) ?? connectedReceivers[0];
        const kb = Math.max(1, Math.round(request.sizeBytes / 1024));
        const verb = request.kind === "apk" ? "Wi-Fi APK install prompt sent" : `${request.kind.toUpperCase()} sent`;
        return target
          ? `${verb}: ${request.fileName} (${kb} KB) → ${target.name}.`
          : `${verb}: ${request.fileName} (${kb} KB) queued for TV.`;
      },
      onClipboardReceived: (callback) => {
        clipboardListeners.add(callback);
        return () => { clipboardListeners.delete(callback); };
      },
      reportState: async () => undefined,
      onTrayCommand: (callback) => {
        trayListeners.add(callback);
        return () => { trayListeners.delete(callback); };
      },
    },
    wake: {
      sendWol: async (macAddress) => {
        const packet = buildWolMagicPacket(macAddress);
        const normalized = normalizeMacAddress(macAddress)!;
        return `Sent ${packet.byteLength}-byte Wake-on-LAN magic packet to ${normalized} (UDP port 9) + HDMI-CEC wake.`;
      },
    },
    virtualDisplay: {
      getState: async () => ({ ...virtualDisplayState }),
      setExtended: async (enabled, width, height, refreshHz) => {
        virtualDisplayState = {
          enabled,
          width: Math.min(3840, Math.max(1280, Math.round(width))),
          height: Math.min(2160, Math.max(720, Math.round(height))),
          refreshHz: refreshHz === 120 ? 120 : refreshHz === 30 ? 30 : 60,
          driverAvailable: true,
          statusMessage: enabled
            ? `Extended wireless display active (${width}×${height} @ ${refreshHz} Hz)`
            : "Extended display disabled",
        };
        return { ...virtualDisplayState };
      },
    },
    lanWebReceiver: {
      getState: async () => ({ ...lanReceiverState }),
      setEnabled: async (enabled) => {
        lanReceiverState = {
          ...lanReceiverState,
          running: enabled,
          connectedClients: enabled ? Math.max(1, lanReceiverState.connectedClients) : 0,
        };
        return { ...lanReceiverState };
      },
    },
    trust: {
      list: async () => loadTrusted(),
      forget: async (receiverId) => {
        const next = loadTrusted().filter((entry) => entry.receiverId !== receiverId);
        saveTrusted(next);
      },
      forgetAll: async () => {
        saveTrusted([]);
      },
    },
    capture: {
      prepare: async () => undefined,
      getCapabilities: async (): Promise<NativeCaptureCapabilities> => ({
        platform: "win32",
        videoBackend: "DXGI / Windows Graphics Capture",
        audioBackend: "WASAPI Process Loopback",
        perAppAudioSupported: true,
        virtualDisplayDriver: {
          installed: true,
          driverName: "Windows IDD Virtual Display",
          setupHint: "Ready to extend your desktop wirelessly at 1080p / 4K.",
        },
        gamepadBackend: {
          driverName: "ViGEmBus (XInput)",
          installed: true,
          setupHint: "Android TV Bluetooth controllers map directly to XInput slots #1–#4.",
        },
      }),
      listAudioApps: async (): Promise<AudioAppTarget[]> => [
        { id: "system", name: "All System Audio (Master Loopback)", category: "system" },
        { id: "browser", name: "Browser (Chrome / Edge)", category: "browser" },
        { id: "media", name: "Media Player (VLC / MPV)", category: "media" },
        { id: "game", name: "Steam / Active Game", category: "game" },
      ],
    },
    discovery: {
      onDevices: (callback) => {
        deviceListeners.add(callback);
        callback(devices.map((d) => ({ ...d })));
        return () => { deviceListeners.delete(callback); };
      },
      scanNow: async (knownHosts = []) => {
        const now = Date.now();
        devices = devices.map((d) => ({ ...d, lastSeen: now }));
        for (const host of knownHosts) {
          const clean = host.trim();
          if (clean && !devices.some((d) => d.ip === clean)) {
            devices.push({
              id: `tv-lan-${clean}`,
              name: `LanCast TV (${clean})`,
              ip: clean,
              port: 8989,
              udpPort: 8990,
              features: ["fragments", "udp-media", "fec", "input-hid", "hdr10", "surround-51", "cec-wake"],
              source: "LAN",
              lastSeen: now,
              receiverId: `recv-${clean.replace(/[^a-zA-Z0-9]/g, "-")}`,
            });
          }
        }
        emitDevices();
        return devices.length;
      },
    },
    adb: {
      listDevices: async (): Promise<AdbDevice[]> => [],
      forward: async () => {
        throw new Error("USB ADB forwarding is only available in the desktop app.");
      },
      removeForward: async () => undefined,
      installReceiver: async () => {
        throw new Error("USB APK installation is only available in the desktop app.");
      },
      launchReceiver: async () => undefined,
    },
    system: {
      openDisplaySettings: async () => undefined,
      checkForUpdates: async (): Promise<UpdateCheckResult> => ({
        currentVersion: "2.0.0",
        latestVersion: "2.0.0",
        updateAvailable: false,
        releaseUrl: "https://github.com/rauell1/LanCast/releases/latest",
        message: "LanCast v2.0.0 (Protocol v3) is up to date.",
      }),
      installUpdate: async () => "Direct installer updates are available in the desktop app.",
      onUpdateProgress: (callback) => {
        updateListeners.add(callback);
        return () => { updateListeners.delete(callback); };
      },
      onPowerState: (callback) => {
        powerListeners.add(callback);
        return () => { powerListeners.delete(callback); };
      },
      getPowerState: async () => false,
      getAppPrefs: async () => loadPrefs(),
      setAppPrefs: async (patch) => {
        const next: AppPrefs = { ...loadPrefs(), ...patch };
        try { storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next)); } catch { /* Ignore */ }
        return next;
      },
      openExternal: async () => undefined,
    },
  };
}

/** Installs the browser bridge on window.lancast when running outside Electron. */
export function ensureWebBridge(): void {
  if (typeof window !== "undefined" && !window.lancast) {
    window.lancast = createWebBridge();
  }
}
