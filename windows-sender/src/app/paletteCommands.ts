import type { Dispatch, SetStateAction } from "react";
import type { ExecutableCommand } from "../components/CommandPalette";
import type { TelemetryPoint } from "../components/TelemetryChart";
import type { CastStatus, LanWebReceiverState, StreamSettings } from "../types";

type Action = () => unknown;

/** Everything the command palette reads from or does to the app. */
export interface PaletteContext {
  appMode: "sender" | "receiver";
  setAppMode: Dispatch<SetStateAction<"sender" | "receiver">>;
  casting: boolean;
  paused: boolean;
  captureReady: boolean;
  selectedSourceId: string;
  settings: StreamSettings;
  settingsRef: { readonly current: StreamSettings };
  status: CastStatus;
  lanServer: LanWebReceiverState | null;
  telemetry: readonly TelemetryPoint[];
  testingNetwork: boolean;
  showDrmHelp: boolean;
  setShowDrmHelp: Dispatch<SetStateAction<boolean>>;
  showLanTools: boolean;
  setShowLanTools: Dispatch<SetStateAction<boolean>>;
  onSettingsChange: (next: StreamSettings) => void;
  beginCasting: Action;
  stopCasting: Action;
  togglePause: Action;
  toggleCastMute: Action;
  requestKeyframe: Action;
  scanLanNow: Action;
  runNetworkTest: Action;
  exportPerfLog: Action;
  copyDiagnostics: Action;
  handleToggleLanServer: (enabled: boolean) => unknown;
}

/** The Ctrl+K command list. */
export function buildPaletteCommands({
  appMode,
  beginCasting,
  captureReady,
  casting,
  copyDiagnostics,
  exportPerfLog,
  handleToggleLanServer,
  lanServer,
  onSettingsChange,
  paused,
  requestKeyframe,
  runNetworkTest,
  scanLanNow,
  selectedSourceId,
  setAppMode,
  setShowDrmHelp,
  setShowLanTools,
  settings,
  settingsRef,
  showDrmHelp,
  showLanTools,
  status,
  stopCasting,
  telemetry,
  testingNetwork,
  toggleCastMute,
  togglePause,
}: PaletteContext): ExecutableCommand[] {
  return [
    {
      id: "scan-lan",
      label: "Scan local network for TVs",
      category: "Connection",
      keywords: "discover mdns wifi receivers",
      run: () => void scanLanNow(),
    },
    {
      id: "toggle-cast",
      label: casting ? "Stop casting" : "Start casting",
      category: "Stream",
      keywords: "play stop broadcast stream",
      disabled: !casting && (!status.paired || !selectedSourceId || !captureReady),
      detail: !casting && !status.paired ? "Connect a TV first" : undefined,
      run: () => void (casting ? stopCasting() : beginCasting()),
    },
    {
      id: "toggle-pause",
      label: paused ? "Resume stream (disable Privacy Shield)" : "Pause stream (Privacy Shield)",
      category: "Stream",
      keywords: "privacy shield hide screen pause resume",
      shortcut: "Ctrl+Shift+P",
      disabled: !casting,
      run: togglePause,
    },
    {
      id: "toggle-mute",
      label: settings.audioRouting === "off" ? "Unmute cast audio" : "Mute cast audio",
      category: "Stream",
      keywords: "audio sound silence speakers",
      shortcut: "M",
      run: toggleCastMute,
    },
    {
      id: "force-keyframe",
      label: "Send IDR keyframe (refresh picture)",
      category: "Stream",
      keywords: "idr video glitch refresh decode",
      shortcut: "K",
      disabled: !casting,
      run: requestKeyframe,
    },
    {
      id: "preset-smooth",
      label: "Apply Smooth (Default) preset",
      category: "Quality",
      keywords: "1080p 60fps adaptive balanced",
      run: () => onSettingsChange({ ...settingsRef.current, resolution: 1080, fps: 60, bitrateMbps: 14, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus", hdrMode: "sdr", transport: "auto" }),
    },
    {
      id: "preset-lowlat",
      label: "Apply Low latency gaming preset",
      category: "Quality",
      keywords: "gaming fast udp fec 60fps",
      run: () => onSettingsChange({ ...settingsRef.current, resolution: 1080, fps: 60, bitrateMbps: 16, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus", transport: "udp-fec" }),
    },
    {
      id: "preset-hdr",
      label: "Apply Cinema preset (high bitrate, Hi-Fi audio)",
      category: "Quality",
      keywords: "cinema movie film video quality",
      run: () => onSettingsChange({ ...settingsRef.current, resolution: 1080, fps: 60, bitrateMbps: 28, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus_510", hdrMode: "sdr", audioChannels: 2 }),
    },
    {
      id: "network-test",
      label: "Run network latency test",
      category: "Quality",
      keywords: "ping speed wifi diagnostics benchmark",
      disabled: !status.paired || testingNetwork,
      run: () => void runNetworkTest(),
    },
    {
      id: "switch-receiver",
      label: appMode === "receiver" ? "Switch to Sender workspace" : "Open Zero-Install Web Receiver",
      category: "Navigation",
      keywords: "tv browser qr receiver mode",
      run: () => {
        setAppMode(appMode === "receiver" ? "sender" : "receiver");
        setShowDrmHelp(false);
        setShowLanTools(false);
      },
    },
    {
      id: "toggle-lan-tools",
      label: showLanTools ? "Close Phone Remote, Clipboard & Media Drop" : "Open Phone Remote, Clipboard & Media Drop",
      category: "Navigation",
      keywords: "phone remote qr clipboard drop apk lan server",
      run: () => {
        setAppMode("sender");
        setShowDrmHelp(false);
        setShowLanTools((open) => !open);
      },
    },
    {
      id: "toggle-lan-server",
      label: lanServer?.running ? "Stop LAN Web Receiver server" : "Start LAN Web Receiver server",
      category: "Connection",
      keywords: "http server port 8991 phone remote qr",
      run: () => void handleToggleLanServer(!(lanServer?.running ?? false)),
    },
    {
      id: "toggle-drm",
      label: showDrmHelp ? "Close Help & DRM drawer" : "Open Help & DRM troubleshooting",
      category: "Navigation",
      keywords: "black screen netflix hdcp drm help",
      run: () => {
        setAppMode("sender");
        setShowLanTools(false);
        setShowDrmHelp((open) => !open);
      },
    },
    {
      id: "export-perf",
      label: "Export performance telemetry log (JSON)",
      category: "Quality",
      keywords: "json download stats diagnostics",
      disabled: telemetry.length === 0,
      run: exportPerfLog,
    },
    {
      id: "copy-diagnostics",
      label: "Copy diagnostics for a bug report",
      category: "Quality",
      keywords: "support bug report help debug black screen",
      run: () => void copyDiagnostics(),
    },
    {
      id: "disconnect",
      label: "Disconnect from TV",
      category: "Connection",
      keywords: "close session disconnect stop",
      disabled: !status.connected && !status.reconnecting,
      run: () => void stopCasting(),
    },
  ];
}
