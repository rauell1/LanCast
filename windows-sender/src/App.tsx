import { useCallback, useEffect, useRef, useState } from "react";
import { matchAutoProfile } from "../shared/autoProfiles";
import { describeHidEvent, type HidInputEvent } from "../shared/hidInput";
import { parsePairingUri } from "../shared/qrPairing";
import { CommandPalette } from "./components/CommandPalette";
import { DeviceScanner, type LastTarget } from "./components/DeviceScanner";
import { DrmTroubleshooter } from "./components/DrmTroubleshooter";
import { LanToolsDrawer } from "./components/LanToolsDrawer";
import { SourcePicker } from "./components/SourcePicker";
import { StreamSettingsPanel } from "./components/StreamSettings";
import { LiveStatusPanel, type NetworkAdvice } from "./components/LiveStatusPanel";
import type { TelemetryPoint } from "./components/TelemetryChart";
import { TopBar } from "./components/TopBar";
import { UpdateBanner } from "./components/UpdateBanner";
import { WorkspaceHeader } from "./components/WorkspaceHeader";
import { buildDiagnostics } from "./diagnostics";
import { buildPaletteCommands } from "./app/paletteCommands";
import {
  initialStatus,
  LAST_TARGET_STORAGE_KEY,
  loadInitialMode,
  loadLastTarget,
  loadSavedSettings,
  SETTINGS_STORAGE_KEY,
} from "./app/settingsStorage";
import { WebReceiverView } from "./components/WebReceiverView";
import { AdaptiveBitrateController, computeSteppedQuality } from "./adaptiveBitrate";
import { audioCodecLabel, codecLabel } from "./codecs";
import { startCapture, type CaptureSession } from "./encoder";
import { applyTvProfile, saveTvProfile } from "./tvProfiles";
import {
  TEST_PATTERN_SOURCE_ID,
  type AdbDevice,
  type AppPrefs,
  CaptureResolution,
  CaptureSource,
  CastStatus,
  type ClipboardHistoryEntry,
  type HostInfo,
  type LanWebReceiverState,
  type NativeCaptureCapabilities,
  ReceiverDevice,
  RemoteAction,
  StreamSettings,
  TrayCommand,
  TrustedReceiver,
  UpdateCheckResult,
  UpdateProgress,
} from "./types";

const REMOTE_BITRATE_STEP_MBPS = 2;
const TROUBLESHOOTING_URL = "https://rauell1.github.io/LanCast/troubleshooting.html";

export default function App() {
  const [appMode, setAppMode] = useState<"sender" | "receiver">(loadInitialMode);
  const [devices, setDevices] = useState<ReceiverDevice[]>([]);
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [manualIp, setManualIp] = useState("");
  const [pin, setPin] = useState("");
  const [settings, setSettings] = useState<StreamSettings>(loadSavedSettings);
  const [lastTarget, setLastTarget] = useState<LastTarget | null>(loadLastTarget);
  const [status, setStatus] = useState(initialStatus);
  const [hidEvents, setHidEvents] = useState<string[]>([]);
  const [adbDevices, setAdbDevices] = useState<AdbDevice[]>([]);
  const [selectedAdbSerial, setSelectedAdbSerial] = useState("");
  const [busy, setBusy] = useState(false);
  const [scanningLan, setScanningLan] = useState(false);
  const [captureReady, setCaptureReady] = useState(false);
  const [casting, setCasting] = useState(false);
  const [notice, setNotice] = useState("");
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [audioActive, setAudioActive] = useState(false);
  const [trusted, setTrusted] = useState<TrustedReceiver[]>([]);
  const [remember, setRemember] = useState(true);
  const [liveBitrate, setLiveBitrate] = useState<number | null>(null);
  const [activeCodec, setActiveCodec] = useState<string | null>(null);
  const [activeAudioCodec, setActiveAudioCodec] = useState<string | null>(null);
  const [activePipeline, setActivePipeline] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>([]);
  const [paused, setPaused] = useState(false);
  const [onBattery, setOnBattery] = useState(false);
  const [appPrefs, setAppPrefs] = useState<AppPrefs>({ launchOnStartup: false, minimizeToTray: false });
  const [testingNetwork, setTestingNetwork] = useState(false);
  const [networkAdvice, setNetworkAdvice] = useState<NetworkAdvice | null>(null);
  const [showDrmHelp, setShowDrmHelp] = useState(false);
  const [showLanTools, setShowLanTools] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lanServer, setLanServer] = useState<LanWebReceiverState | null>(null);
  const [nativeCapabilities, setNativeCapabilities] = useState<NativeCaptureCapabilities | null>(null);
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardHistoryEntry[]>([]);
  const [activeAutoProfile, setActiveAutoProfile] = useState<string | null>(null);

  const captureRef = useRef<CaptureSession | null>(null);
  const usbSerialRef = useRef<string | null>(null);
  const statusRef = useRef<CastStatus>(initialStatus);
  const settingsRef = useRef<StreamSettings>(settings);
  const selectedSourceRef = useRef<string>(selectedSourceId);
  const controllerRef = useRef<AdaptiveBitrateController | null>(null);
  const swappingRef = useRef(false);
  const userStoppedRef = useRef(false);
  const autoConnectTriedRef = useRef(false);
  const smokeModeRef = useRef(false);
  const lastTvUnderrunsRef = useRef(0);
  settingsRef.current = settings;
  selectedSourceRef.current = selectedSourceId;

  useEffect(() => {
    try { window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings)); } catch { /* Ignore */ }
    if (statusRef.current.paired && statusRef.current.receiverId) {
      saveTvProfile(statusRef.current.receiverId, settings);
    }
  }, [settings]);

  useEffect(() => {
    void window.lancast.cast.reportState({ casting, paused }).catch(() => undefined);
  }, [casting, paused]);

  const refreshTrusted = useCallback(async () => {
    try { setTrusted(await window.lancast.trust.list()); } catch { setTrusted([]); }
  }, []);

  const refreshSources = useCallback(async () => {
    try {
      const next = await window.lancast.sources.list();
      setSources(next);
      // The built-in test pattern is never in the OS source list, so keep it selected across refreshes.
      setSelectedSourceId((current) => current && (current === TEST_PATTERN_SOURCE_ID || next.some((source) => source.id === current)) ? current : next.find((source) => source.kind === "screen")?.id ?? next[0]?.id ?? "");
      if (next.length === 0) setNotice("Windows did not report any capturable screens or windows.");
    } catch (error) { setNotice(`Could not list capture sources: ${messageOf(error)}`); }
  }, []);

  const refreshAdb = useCallback(async () => {
    try {
      const next = await window.lancast.adb.listDevices();
      setAdbDevices(next);
      setSelectedAdbSerial((current) => current && next.some((device) => device.serial === current) ? current : next.find((device) => device.state === "device")?.serial ?? next[0]?.serial ?? "");
    } catch (error) {
      setAdbDevices([]);
      setNotice(messageOf(error));
    }
  }, []);

  useEffect(() => {
    void window.lancast.cast.setRemoteInputEnabled?.(Boolean(settings.allowRemoteInput)).catch(() => undefined);
  }, [settings.allowRemoteInput]);

  useEffect(() => {
    if (swappingRef.current) return;
    let active = true;
    setCaptureReady(false);
    if (selectedSourceId === TEST_PATTERN_SOURCE_ID) {
      setCaptureReady(true);
      return;
    }
    if (selectedSourceId) {
      void window.lancast.capture.prepare(selectedSourceId, settings.systemAudio, settings.audioRouting)
        .then(() => { if (active) setCaptureReady(true); })
        .catch((error: unknown) => { if (active) setNotice(`Capture setup failed: ${messageOf(error)}`); });
    }
    return () => { active = false; };
  }, [selectedSourceId, settings.systemAudio, settings.audioRouting]);

  const hotSwapCapture = useCallback(async (nextSourceId: string, nextSettings: StreamSettings, keepController = false) => {
    const previous = captureRef.current;
    if (!previous || !statusRef.current.paired || swappingRef.current || !nextSourceId) return;
    swappingRef.current = true;
    setNotice("Switching screen…");
    try {
      const wasPaused = previous.paused;
      // Release the previous Windows capture/loopback tracks first so getDisplayMedia never collides on Windows.
      captureRef.current = null;
      await previous.stop(false);
      if (nextSourceId !== TEST_PATTERN_SOURCE_ID) {
        await window.lancast.capture.prepare(nextSourceId, nextSettings.systemAudio, nextSettings.audioRouting);
      }
      setCaptureReady(true);
      const stream = await startCapture(
        nextSettings,
        statusRef.current.codecs,
        statusRef.current.audioCodecs,
        undefined,
        nextSourceId,
      );
      if (wasPaused) stream.pause();
      captureRef.current = stream;
      if (!keepController) {
        controllerRef.current = nextSettings.adaptive ? new AdaptiveBitrateController(nextSettings.bitrateMbps) : null;
      }
      setLiveBitrate(stream.bitrateMbps);
      setActiveCodec(codecLabel(stream.codec, nextSettings.hdrMode ?? "sdr"));
      setActiveAudioCodec(
        stream.audioAvailable
          ? audioCodecLabel(stream.audioCodec, stream.opusBitrateKbps, nextSettings.audioChannels ?? 2)
          : "Video only",
      );
      setAudioActive(stream.audioAvailable);
      setActivePipeline(
        stream.capturePipeline === "worker"
          ? "Off-Thread Worker GPU"
          : stream.capturePipeline === "direct"
            ? "Direct GPU TrackProcessor"
            : "Video fallback",
      );
      setPaused(stream.paused);
      setNotice("");
    } catch (error) {
      setCasting(false);
      setLiveBitrate(null);
      setActiveCodec(null);
      setActiveAudioCodec(null);
      setAudioActive(false);
      setAudioLevel(0);
      setActivePipeline(null);
      setNotice(`Could not switch source: ${messageOf(error)}`);
    } finally {
      swappingRef.current = false;
    }
  }, []);

  const stopCasting = useCallback(async () => {
    userStoppedRef.current = true;
    const current = captureRef.current;
    captureRef.current = null;
    controllerRef.current = null;
    setCasting(false);
    setLiveBitrate(null);
    setActiveCodec(null);
    setActiveAudioCodec(null);
    setAudioActive(false);
    setAudioLevel(0);
    setActivePipeline(null);
    setTelemetry([]);
    setPaused(false);
    try {
      if (current) await current.stop(true);
      else await window.lancast.cast.disconnect();
    } catch (error) { setNotice(`Disconnect: ${messageOf(error)}`); }
  }, []);

  const togglePause = useCallback(() => {
    const capture = captureRef.current;
    if (!capture) return;
    if (capture.paused) {
      capture.resume(true);
      setPaused(false);
    } else {
      capture.pause(true);
      setPaused(true);
    }
  }, []);

  const applyMaxBitrate = useCallback((mbps: number) => {
    const capture = captureRef.current;
    if (!capture) return;
    if (controllerRef.current) {
      const next = controllerRef.current.setMax(mbps);
      if (next !== null) { capture.setBitrate(next); setLiveBitrate(next); }
    } else {
      capture.setBitrate(mbps);
      setLiveBitrate(mbps);
    }
  }, []);

  const handleRemote = useCallback((action: RemoteAction) => {
    const capture = captureRef.current;
    if (!capture) return;
    if (action === "pause") { capture.pause(); setPaused(true); return; }
    if (action === "resume") { capture.resume(); setPaused(false); return; }
    if (action === "keyframe") { capture.requestKeyFrame(); return; }
    const current = settingsRef.current;
    if (action === "mute-toggle") {
      if (current.allowRemoteMute === false) return;
      const next = { ...current, systemAudio: !current.systemAudio };
      setSettings(next);
      setNotice(next.systemAudio ? "TV remote unmuted PC cast audio." : "TV remote muted PC cast audio.");
      void hotSwapCapture(selectedSourceRef.current, next);
      return;
    }
    const delta = action === "quality-up" ? REMOTE_BITRATE_STEP_MBPS : -REMOTE_BITRATE_STEP_MBPS;
    const bitrateMbps = Math.min(100, Math.max(2, current.bitrateMbps + delta));
    if (bitrateMbps === current.bitrateMbps) return;
    setSettings({ ...current, bitrateMbps });
    applyMaxBitrate(bitrateMbps);
    setNotice(`TV remote set the maximum bitrate to ${bitrateMbps} Mbps.`);
  }, [applyMaxBitrate, hotSwapCapture]);

  useEffect(() => {
    const stopStatus = window.lancast.cast.onStatus((next) => {
      const previous = statusRef.current;
      statusRef.current = next;
      setStatus(next);
      if (next.paired && next.epoch !== previous.epoch) {
        void refreshTrusted();
        if (next.receiverId && next.receiverId !== previous.receiverId) {
          const { settings: tvSettings, matched } = applyTvProfile(next.receiverId, settingsRef.current);
          if (matched) setSettings(tvSettings);
        }
        // A reconnect gives the TV a fresh decoder: send CONFIG again and start from a keyframe.
        if (captureRef.current && previous.epoch !== 0) void captureRef.current.resync();
      }
      if (!next.connected && !next.reconnecting && captureRef.current) {
        const current = captureRef.current;
        captureRef.current = null;
        controllerRef.current = null;
        setCasting(false);
        setLiveBitrate(null);
        setActiveCodec(null);
        setActiveAudioCodec(null);
        setAudioActive(false);
        setAudioLevel(0);
        setActivePipeline(null);
        setTelemetry([]);
        setPaused(false);
        void current.stop(false);
      }
      if (!next.connected && !next.reconnecting && usbSerialRef.current) {
        const serial = usbSerialRef.current;
        usbSerialRef.current = null;
        void window.lancast.adb.removeForward(serial);
      }
    });
    const stopDiscovery = window.lancast.discovery.onDevices((next) => {
      setDevices(next);
      setSelectedDeviceId((current) => {
        const chosen = current && next.some((device) => device.id === current) ? current : next[0]?.id ?? "";
        const found = next.find((device) => device.id === chosen);
        if (found) setManualIp((ip) => ip.trim() ? ip : found.ip);
        return chosen;
      });
    });
    const stopControl = window.lancast.cast.onControl((action) => handleRemote(action));
    const stopHid = window.lancast.cast.onHidInput?.((event: HidInputEvent) => {
      const label = `${new Date().toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })} · ${describeHidEvent(event)}`;
      setHidEvents((prev) => [label, ...prev.slice(0, 4)]);
    });
    const stopTray = window.lancast.cast.onTrayCommand((command: TrayCommand) => {
      if (command === "toggle-pause") togglePause();
      else if (command === "stop-casting") void stopCasting();
    });
    const stopUpdateProgress = window.lancast.system.onUpdateProgress((progress) => {
      setUpdateProgress(progress);
    });
    const stopPowerState = window.lancast.system.onPowerState((battery) => {
      setOnBattery(battery);
    });
    const stopClipboard = window.lancast.cast.onClipboardReceived?.((text) => {
      setClipboardHistory((prev) => [
        { id: `${Date.now()}-${Math.random()}`, text, direction: "received", timestamp: Date.now() },
        ...prev.slice(0, 7),
      ]);
      setNotice("Received clipboard text over encrypted LAN.");
    });
    void window.lancast.system.getPowerState().then((battery) => setOnBattery(battery)).catch(() => undefined);
    void window.lancast.system.getAppPrefs().then((prefs) => setAppPrefs(prefs)).catch(() => undefined);
    void window.lancast.lanWebReceiver?.getState().then((state) => setLanServer(state)).catch(() => undefined);
    void window.lancast.capture.getCapabilities?.().then((caps) => setNativeCapabilities(caps)).catch(() => undefined);
    void refreshSources();
    void refreshAdb();
    void refreshTrusted();
    // Kick off a fast known-host/LAN scan on startup using the last known TV IP if available.
    const saved = loadLastTarget();
    if (saved?.host) void window.lancast.discovery.scanNow([saved.host]).catch(() => undefined);
    // Silently check GitHub Releases on startup so updates surface automatically.
    void window.lancast.system.checkForUpdates()
      .then((result) => { if (result.updateAvailable) setUpdateResult(result); })
      .catch(() => undefined);
    return () => { stopStatus(); stopDiscovery(); stopControl(); stopHid?.(); stopTray(); stopUpdateProgress(); stopPowerState(); stopClipboard?.(); };
  }, [refreshSources, refreshAdb, refreshTrusted, handleRemote, togglePause, stopCasting]);

  // Smooth live audio meter while casting (only triggers React state update when level moves meaningfully).
  useEffect(() => {
    if (!casting || !audioActive) { setAudioLevel(0); return; }
    const timer = window.setInterval(() => {
      const next = captureRef.current?.audioLevel ?? 0;
      setAudioLevel((prev) => (Math.abs(next - prev) > 0.02 ? next : prev));
    }, 150);
    return () => window.clearInterval(timer);
  }, [casting, audioActive]);

  // Adaptive quality: sample the link once a second and steer the encoder bitrate.
  useEffect(() => {
    if (!casting) return;
    const timer = window.setInterval(() => {
      const capture = captureRef.current;
      const controller = controllerRef.current;
      const current = statusRef.current;
      if (!capture) return;
      const stats = capture.takeStats();
      if (smokeModeRef.current) {
        console.log(`[smoke] pipeline=${capture.capturePipeline} codec=${capture.codec} ${JSON.stringify(stats)}`);
      }
      const bitrateBps = Math.max(100_000, capture.bitrateMbps * 1_000_000);
      const socketQueueMs = (current.socketBufferedBytes * 8 / bitrateBps) * 1_000;
      setTelemetry((prev) => {
        const nextPoint: TelemetryPoint = {
          tsMs: Date.now(),
          bitrateMbps: capture.bitrateMbps,
          latencyMs: current.latencyMs,
          fps: stats.sentFrames,
          captureFps: stats.captureFrames,
          encodeMs: stats.encodeMs,
          encoderQueue: stats.encoderQueue,
          socketQueueMs,
          audioPacketsPerSec: stats.audioPackets,
          dropped: stats.droppedFrames,
          droppedByEncoderQueue: stats.droppedByEncoderQueue,
          droppedByPendingIpc: stats.droppedByPendingIpc,
          droppedByBackPressure: stats.droppedByBackPressure,
        };
        return [...prev.slice(-119), nextPoint];
      });
      if (!controller || !current.paired || current.reconnecting || capture.paused) return;
      const tvUnderruns = current.tvStats?.audioUnderruns ?? 0;
      const tvUnderrunDelta = Math.max(0, tvUnderruns - lastTvUnderrunsRef.current);
      lastTvUnderrunsRef.current = tvUnderruns;
      const next = controller.report(
        {
          ...stats,
          backPressure: current.backPressure,
          latencyMs: current.latencyMs,
          tvP95JitterMs: current.tvStats?.p95JitterMs ?? null,
          tvUnderrunDelta,
        },
        performance.now(),
      );
      if (next !== null) {
        capture.setBitrate(next);
        setLiveBitrate(next);
      }
      const step = controller.consumeQualityStep();
      if (step.action !== "none" && !swappingRef.current) {
        const base = settingsRef.current;
        const effective = computeSteppedQuality({ maxHeight: base.resolution, fps: base.fps }, step.tier);
        const effectiveSettings: StreamSettings = {
          ...base,
          resolution: effective.maxHeight as CaptureResolution,
          fps: effective.fps as StreamSettings["fps"],
          bitrateMbps: Math.max(2, Math.round(controller.bitrateMbps)),
        };
        setNotice(
          step.action === "step-down"
            ? `Wi-Fi is congested; stepping stream down to ${effective.maxHeight}p ${effective.fps} FPS to keep audio smooth.`
            : `Wi-Fi recovered; stepping stream back up to ${effective.maxHeight}p ${effective.fps} FPS.`,
        );
        void hotSwapCapture(selectedSourceRef.current, effectiveSettings, true);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [casting, hotSwapCapture]);

  const onSettingsChange = (next: StreamSettings) => {
    const prev = settingsRef.current;
    if (next.systemAudio !== prev.systemAudio || next.audioRouting !== prev.audioRouting) setCaptureReady(false);
    setSettings(next);
    if (!captureRef.current) return;
    const needsRestart =
      next.resolution !== prev.resolution ||
      next.fps !== prev.fps ||
      next.codec !== prev.codec ||
      next.audioCodec !== prev.audioCodec ||
      next.systemAudio !== prev.systemAudio ||
      next.audioRouting !== prev.audioRouting ||
      next.audioChannels !== prev.audioChannels ||
      next.hdrMode !== prev.hdrMode ||
      next.captureEngine !== prev.captureEngine ||
      next.lowLatency !== prev.lowLatency;
    if (needsRestart) {
      void hotSwapCapture(selectedSourceRef.current, next);
      return;
    }
    if (next.bitrateMbps !== prev.bitrateMbps) applyMaxBitrate(next.bitrateMbps);
    if (next.adaptive !== prev.adaptive) {
      controllerRef.current = next.adaptive ? new AdaptiveBitrateController(next.bitrateMbps) : null;
      if (!next.adaptive) applyMaxBitrate(next.bitrateMbps);
    }
  };

  const onSelectSource = (id: string) => {
    setCaptureReady(false);
    setSelectedSourceId(id);
    let effectiveSettings = settingsRef.current;
    if (effectiveSettings.autoSwitchProfiles ?? true) {
      const source = sources.find((s) => s.id === id);
      if (source) {
        const matched = matchAutoProfile(source, effectiveSettings.allow4k);
        if (matched) {
          effectiveSettings = { ...effectiveSettings, ...matched.patch };
          setSettings(effectiveSettings);
          setActiveAutoProfile(matched.label);
          setNotice(`Auto-profile applied: ${matched.label} (${matched.reason})`);
        } else {
          setActiveAutoProfile(null);
        }
      }
    } else {
      setActiveAutoProfile(null);
    }
    if (captureRef.current && id) {
      void hotSwapCapture(id, effectiveSettings);
    }
  };

  const handleToggleLanServer = async (enabled: boolean) => {
    if (!window.lancast.lanWebReceiver) {
      setNotice("LAN Web Receiver server is unavailable in this host.");
      return;
    }
    try {
      const next = await window.lancast.lanWebReceiver.setEnabled(enabled);
      setLanServer(next);
      setNotice(
        next.running
          ? `LAN Web Receiver & Phone Remote listening on ${next.phoneRemoteUrl}`
          : "LAN Web Receiver & Phone Remote server stopped.",
      );
    } catch (error) {
      setNotice(`LAN server error: ${messageOf(error)}`);
    }
  };

  const handleSendClipboard = async (text: string) => {
    try {
      const message = (await window.lancast.cast.sendClipboard?.(text)) ?? "Clipboard sent.";
      setClipboardHistory((prev) => [
        { id: `${Date.now()}-${Math.random()}`, text, direction: "sent", timestamp: Date.now() },
        ...prev.slice(0, 7),
      ]);
      setNotice(message);
    } catch (error) {
      setNotice(`Clipboard sync failed: ${messageOf(error)}`);
    }
  };

  const saveLastTarget = (host: string, port: number, name: string) => {
    if (host === "127.0.0.1") return;
    const entry: LastTarget = { host, port, name };
    setLastTarget(entry);
    try { window.localStorage.setItem(LAST_TARGET_STORAGE_KEY, JSON.stringify(entry)); } catch { /* Ignore */ }
  };

  const connectToHost = async (
    host: string,
    port: number,
    overrides?: { pin?: string; mac?: string },
  ) => {
    userStoppedRef.current = false;
    setBusy(true);
    setNotice("");
    try {
      const matched = devices.find((d) => d.ip === host);
      const mac = overrides?.mac ?? matched?.mac;
      if (settingsRef.current.autoWakeTv && mac && window.lancast.wake) {
        void window.lancast.wake.sendWol(mac, host).catch(() => undefined);
      }
      const result = await window.lancast.cast.connect({
        host,
        port,
        pin: (overrides?.pin ?? pin) || undefined,
        remember,
        transport: settingsRef.current.transport ?? "auto",
        mac,
        autoWake: settingsRef.current.autoWakeTv ?? true,
      });
      saveLastTarget(host, port, result.receiverName);
    } catch (error) { setNotice(`Could not connect: ${messageOf(error)}`); }
    finally { setBusy(false); }
  };

  const handlePairFromQr = async (uri: string) => {
    let payload;
    try {
      payload = parsePairingUri(uri);
    } catch (error) {
      setNotice(messageOf(error));
      return;
    }
    setManualIp(payload.host);
    setPin(payload.pin);
    setAppMode("sender");
    await connectToHost(payload.host, payload.port, { pin: payload.pin, mac: payload.mac });
  };

  const handleConnectExtra = async (device: ReceiverDevice, pinOverride?: string) => {
    if (!window.lancast.cast.connectExtra) {
      setNotice("Multi-TV broadcast is not available in this host.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const result = await window.lancast.cast.connectExtra({
        host: device.ip,
        port: device.port,
        pin: (pinOverride ?? pin) || undefined,
        remember,
        transport: settingsRef.current.transport ?? "auto",
        mac: device.mac,
      });
      setNotice(`Added ${result.receiverName} to the Multi-TV cast.`);
    } catch (error) {
      setNotice(`Could not add TV: ${messageOf(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnectReceiver = async (receiverId: string) => {
    const activeCount = statusRef.current.connectedReceivers?.length ?? 0;
    if (activeCount <= 1 || !window.lancast.cast.disconnectReceiver) {
      await stopCasting();
      return;
    }
    await window.lancast.cast.disconnectReceiver(receiverId).catch(() => undefined);
  };

  const handleWakeDevice = async (device: ReceiverDevice) => {
    try {
      const messages: string[] = [];
      if (device.mac && window.lancast.wake) {
        messages.push(await window.lancast.wake.sendWol(device.mac, device.ip));
      } else if (window.lancast.cast.sendCecWake) {
        messages.push(await window.lancast.cast.sendCecWake(device.receiverId));
      }
      setNotice(messages.join(" ") || `Sent wake signal to ${device.name}.`);
    } catch (error) {
      setNotice(`Could not wake ${device.name}: ${messageOf(error)}`);
    }
  };

  const scanLanNow = async () => {
    setScanningLan(true);
    setNotice("");
    try {
      const hints = [manualIp.trim(), lastTarget?.host ?? ""].filter(Boolean);
      const count = await window.lancast.discovery.scanNow(hints);
      if (count === 0) setNotice("No LanCast TVs found on your network. Make sure LanCast TV is open on the same Wi-Fi.");
    } catch (error) {
      setNotice(`Network scan failed: ${messageOf(error)}`);
    } finally {
      setScanningLan(false);
    }
  };

  const connectWifi = async () => {
    const selected = devices.find((device) => device.id === selectedDeviceId);
    const host = manualIp.trim() || selected?.ip || "";
    const port = selected?.port ?? 8989;
    if (!host) { setNotice("Select a discovered TV or enter its IP address."); return; }
    await connectToHost(host, port);
  };

  const reconnectLast = async () => {
    if (!lastTarget) return;
    setManualIp(lastTarget.host);
    await connectToHost(lastTarget.host, lastTarget.port);
  };

  const connectUsb = async () => {
    if (!selectedAdbSerial) return;
    setBusy(true);
    setNotice("");
    try {
      await window.lancast.adb.forward(selectedAdbSerial);
      usbSerialRef.current = selectedAdbSerial;
      await window.lancast.cast.connect({ host: "127.0.0.1", port: 8989, pin: pin || undefined, remember });
    } catch (error) {
      await window.lancast.adb.removeForward(selectedAdbSerial).catch(() => undefined);
      usbSerialRef.current = null;
      setNotice(`USB connection failed: ${messageOf(error)}`);
    } finally { setBusy(false); }
  };

  const installReceiver = async () => {
    if (!selectedAdbSerial) return;
    setBusy(true);
    setNotice("Choose a LanCast TV APK to install over USB…");
    try { setNotice(await window.lancast.adb.installReceiver(selectedAdbSerial)); }
    catch (error) { setNotice(`APK install failed: ${messageOf(error)}`); }
    finally { setBusy(false); }
  };

  const checkUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const result = await window.lancast.system.checkForUpdates();
      setUpdateResult(result);
      if (!result.updateAvailable) setNotice(result.message);
    } catch (error) {
      setNotice(`Update check failed: ${messageOf(error)}`);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const installUpdate = async () => {
    if (!updateResult?.downloadUrl) {
      setNotice("No direct Windows installer asset was found on this release yet. Try again in a moment.");
      return;
    }
    setInstallingUpdate(true);
    setUpdateProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0, status: "Starting direct download…" });
    try {
      const message = await window.lancast.system.installUpdate(updateResult.downloadUrl, updateResult.assetName);
      setNotice(message);
    } catch (error) {
      setNotice(`Direct update failed: ${messageOf(error)}`);
      setUpdateProgress(null);
    } finally {
      setInstallingUpdate(false);
    }
  };

  const beginCasting = useCallback(async () => {
    if (!selectedSourceId) { setNotice("Select a display or application window first."); return; }
    if (!captureReady) { setNotice("Capture is still preparing. Wait a moment and try again."); return; }
    userStoppedRef.current = false;
    setNotice("");
    try {
      const stream = await startCapture(settingsRef.current, statusRef.current.codecs, statusRef.current.audioCodecs, undefined, selectedSourceId);
      captureRef.current = stream;
      controllerRef.current = settingsRef.current.adaptive ? new AdaptiveBitrateController(settingsRef.current.bitrateMbps) : null;
      setLiveBitrate(stream.bitrateMbps);
      setActiveCodec(codecLabel(stream.codec, settingsRef.current.hdrMode ?? "sdr"));
      setActiveAudioCodec(
        stream.audioAvailable
          ? audioCodecLabel(stream.audioCodec, stream.opusBitrateKbps, settingsRef.current.audioChannels ?? 2)
          : "Video only",
      );
      setAudioActive(stream.audioAvailable);
      setActivePipeline(
        stream.capturePipeline === "worker"
          ? "Off-Thread Worker GPU"
          : stream.capturePipeline === "direct"
            ? "Direct GPU TrackProcessor"
            : "Video fallback",
      );
      setTelemetry([]);
      setPaused(false);
      setCasting(true);
      if (settingsRef.current.systemAudio && !stream.audioAvailable) setNotice("Video is casting, but the system did not provide loopback audio. You can continue video-only or check audio capture settings.");
    } catch (error) {
      await window.lancast.cast.disconnect().catch(() => undefined);
      setNotice(`Could not start casting: ${messageOf(error)}`);
    }
  }, [selectedSourceId, captureReady]);

  useEffect(() => {
    if (smokeModeRef.current && notice) console.log(`[notice] ${notice}`);
  }, [notice]);

  // Relay the TV's own black-screen diagnosis so the person at the PC sees it too.
  const tvVideoHealth = status.tvStats?.videoHealth;
  const lastTvVideoHealthRef = useRef(tvVideoHealth);
  useEffect(() => {
    if (tvVideoHealth === lastTvVideoHealthRef.current) return;
    lastTvVideoHealthRef.current = tvVideoHealth;
    if (!casting) return;
    if (tvVideoHealth === "NO_VIDEO_ARRIVING") {
      setNotice("The TV is connected but says no video is reaching it. Try TCP under Media transport, or reconnect.");
    } else if (tvVideoHealth === "NOT_DECODING") {
      setNotice("The TV is receiving video but can't decode it. Try H.264 as the video codec, or a lower resolution or bitrate.");
    }
  }, [tvVideoHealth, casting]);

  // Packaged-app smoke test: pair with the local fake TV and cast the test pattern (see electron/smokeTest.ts).
  useEffect(() => {
    let active = true;
    void window.lancast.smoke?.getTarget().then((target) => {
      if (!active || !target) return;
      smokeModeRef.current = true;
      autoConnectTriedRef.current = true;
      setSelectedSourceId(TEST_PATTERN_SOURCE_ID);
      void connectToHost(target.host, target.port, { pin: target.pin });
    }).catch(() => undefined);
    return () => { active = false; };
    // Runs once on launch; connectToHost reads live state through refs.
  }, []);

  // Auto-connect to a trusted discovered TV (or last remembered TV) on launch.
  useEffect(() => {
    if (!settings.autoStart || userStoppedRef.current || autoConnectTriedRef.current || busy || status.connected || status.reconnecting) return;
    const trustedDevice = devices.find((d) => d.receiverId && trusted.some((t) => t.receiverId === d.receiverId));
    const target = trustedDevice
      ? { host: trustedDevice.ip, port: trustedDevice.port }
      : lastTarget && trusted.length > 0
        ? { host: lastTarget.host, port: lastTarget.port }
        : null;
    if (!target) return;
    autoConnectTriedRef.current = true;
    void connectToHost(target.host, target.port);
  }, [settings.autoStart, devices, trusted, lastTarget, busy, status.connected, status.reconnecting]);

  // Auto-start casting in high quality as soon as paired and capture is ready.
  useEffect(() => {
    if (!settings.autoStart || userStoppedRef.current || !status.paired || !captureReady || !selectedSourceId || casting || captureRef.current || swappingRef.current) return;
    void beginCasting();
  }, [settings.autoStart, status.paired, captureReady, selectedSourceId, casting, beginCasting]);

  const exportPerfLog = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      role: "sender",
      settings: {
        resolution: settings.resolution,
        fps: settings.fps,
        maxBitrateMbps: settings.bitrateMbps,
        codec: activeCodec,
        audioCodec: activeAudioCodec,
        capturePipeline: activePipeline,
        adaptive: settings.adaptive,
        lowLatency: settings.lowLatency,
      },
      samples: telemetry,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `lancast-sender-perf-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setNotice("Performance log exported (no PIN, tokens, keys, or screen content included).");
  };

  const copyDiagnostics = async () => {
    let host: HostInfo | null = null;
    try { host = (await window.lancast.system.getHostInfo?.()) ?? null; } catch { /* Browser preview */ }
    const report = buildDiagnostics({
      generatedAt: new Date(),
      host,
      status: statusRef.current,
      casting,
      paused,
      settings: settingsRef.current,
      activeCodec,
      activeAudioCodec,
      activePipeline,
      telemetry,
      notice,
    });
    try {
      await navigator.clipboard.writeText(report);
      setNotice("Diagnostics copied. Paste them into your bug report (no PIN, keys, TV address or screen content included).");
    } catch (error) {
      setNotice(`Could not copy diagnostics: ${messageOf(error)}`);
    }
  };

  const runNetworkTest = async () => {
    if (!statusRef.current.paired || testingNetwork) return;
    setTestingNetwork(true);
    setNetworkAdvice(null);
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const val = statusRef.current.latencyMs;
      if (val !== null && Number.isFinite(val)) samples.push(val);
      if (i < 4) await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    setTestingNetwork(false);
    if (samples.length === 0) {
      setNotice("Could not measure TV latency yet. Wait a couple of seconds after connecting and try again.");
      return;
    }
    const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length;
    if (avgMs < 8) {
      setNetworkAdvice({
        label: "Apply Best quality",
        summary: `Fast local link (${avgMs.toFixed(1)} ms one-way). Recommended: 1080p 60 FPS at 28 Mbps.`,
        patch: { resolution: 1080, fps: 60, bitrateMbps: 28, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" },
      });
    } else if (avgMs < 20) {
      setNetworkAdvice({
        label: "Apply Smooth",
        summary: `Good Wi-Fi link (${avgMs.toFixed(1)} ms one-way). Recommended: 1080p 60 FPS at 14 Mbps adaptive.`,
        patch: { resolution: 1080, fps: 60, bitrateMbps: 14, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" },
      });
    } else {
      setNetworkAdvice({
        label: "Apply Weak Wi-Fi",
        summary: `High Wi-Fi latency (${avgMs.toFixed(1)} ms one-way). Recommended: 720p 30 FPS at 6 Mbps adaptive.`,
        patch: { resolution: 720, fps: 30, bitrateMbps: 6, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" },
      });
    }
  };

  const pairedDeviceName = status.receiverName ?? devices.find((device) => device.id === selectedDeviceId)?.name;
  const forgetReceiver = async (receiverId: string) => {
    await window.lancast.trust.forget(receiverId).catch(() => undefined);
    await refreshTrusted();
  };

  // Live session duration timer while casting
  useEffect(() => {
    if (!casting) {
      setElapsedSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds((sec) => sec + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [casting]);

  const toggleCastMute = useCallback(() => {
    const current = settingsRef.current;
    const isMuted = current.audioRouting === "off" || !current.systemAudio;
    const next: StreamSettings = {
      ...current,
      audioRouting: isMuted ? "system" : "off",
      systemAudio: isMuted,
    };
    setSettings(next);
    setNotice(isMuted ? "Cast audio unmuted." : "Cast audio muted.");
    if (captureRef.current) {
      void hotSwapCapture(selectedSourceRef.current, next);
    }
  }, [hotSwapCapture]);

  const requestKeyframe = useCallback(() => {
    const capture = captureRef.current;
    if (!capture) return;
    capture.requestKeyFrame();
    setNotice("Requested fresh IDR keyframe from encoder.");
  }, []);

  const stepBitrate = useCallback(
    (deltaMbps: number) => {
      const current = settingsRef.current;
      const bitrateMbps = Math.min(100, Math.max(2, current.bitrateMbps + deltaMbps));
      if (bitrateMbps === current.bitrateMbps) return;
      setSettings({ ...current, bitrateMbps });
      applyMaxBitrate(bitrateMbps);
      setNotice(`Live bitrate cap set to ${bitrateMbps} Mbps.`);
    },
    [applyMaxBitrate],
  );

  // Global keyboard shortcuts (Ctrl+K Command Palette, Ctrl+Shift+P Pause, M Mute, K Keyframe, ? Help)
  useEffect(() => {
    const onGlobalKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable),
      );
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShowMoreMenu(false);
        setShowPalette((open) => !open);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
        if (captureRef.current) {
          event.preventDefault();
          togglePause();
        }
        return;
      }
      if (inEditable || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "?") {
        event.preventDefault();
        setShowPalette(true);
      } else if (event.key.toLowerCase() === "m" && captureRef.current) {
        event.preventDefault();
        toggleCastMute();
      } else if (event.key.toLowerCase() === "k" && captureRef.current) {
        event.preventDefault();
        requestKeyframe();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [togglePause, toggleCastMute, requestKeyframe]);

  // Sample gamepad packet for the remote input preview: shows the feed works without a TV.
  const sendTestHidEvent = () => {
    void window.lancast.cast.simulateHidInput?.({
      kind: "gamepad",
      padIndex: 0,
      buttonsMask: 1,
      lx: 0.75,
      ly: -0.25,
      rx: 0,
      ry: 0,
      lt: 0,
      rt: 0.85,
    });
  };

  // Built on every render: memoising it on a partial dependency list left the actions holding
  // stale state (Copy diagnostics reported old telemetry once the 120-point buffer was full).
  const paletteCommands = buildPaletteCommands({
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
  });

  return (
    <main className="app-shell">
      <TopBar
        appMode={appMode}
        showLanTools={showLanTools}
        showDrmHelp={showDrmHelp}
        status={status}
        pairedDeviceName={pairedDeviceName}
        moreMenuOpen={showMoreMenu}
        checkingUpdate={checkingUpdate}
        onShowSender={() => {
          setAppMode("sender");
          setShowDrmHelp(false);
          setShowLanTools(false);
        }}
        onShowReceiver={() => {
          setAppMode("receiver");
          setShowDrmHelp(false);
          setShowLanTools(false);
        }}
        onToggleLanTools={() => {
          if (appMode !== "sender") setAppMode("sender");
          setShowDrmHelp(false);
          setShowLanTools((open) => !open);
        }}
        onToggleDrmHelp={() => {
          if (appMode !== "sender") setAppMode("sender");
          setShowLanTools(false);
          setShowDrmHelp((open) => !open);
        }}
        onDisconnect={() => void stopCasting()}
        onMoreMenuOpenChange={setShowMoreMenu}
        onOpenPalette={() => setShowPalette(true)}
        onCheckUpdates={() => void checkUpdates()}
        onOpenDisplaySettings={() => void window.lancast.system.openDisplaySettings()}
        onOpenTroubleshooting={() => void window.lancast.system.openExternal(TROUBLESHOOTING_URL)}
      />

      <UpdateBanner
        result={updateResult}
        progress={updateProgress}
        installing={installingUpdate}
        onInstall={() => void installUpdate()}
        onDismiss={() => {
          setUpdateResult(null);
          setUpdateProgress(null);
        }}
      />

      {appMode === "receiver" ? (
        <WebReceiverView
          lanServerUrl={lanServer?.running ? lanServer.receiverUrl : null}
          onQuickPairUri={(uri) => void handlePairFromQr(uri)}
          onEmitHid={(event) => {
            if (settings.allowRemoteInput) {
              void window.lancast.cast.simulateHidInput?.(event);
            }
          }}
        />
      ) : (
        <>
          <WorkspaceHeader
            paired={status.paired}
            pairedDeviceName={pairedDeviceName}
            sourceSelected={Boolean(selectedSourceId)}
            casting={casting}
            paused={paused}
            onOpenPalette={() => setShowPalette(true)}
          />

          <LanToolsDrawer
            open={showLanTools}
            paired={status.paired}
            pairedTvName={status.paired ? pairedDeviceName : null}
            lanServer={lanServer}
            clipboardHistory={clipboardHistory}
            onClose={() => setShowLanTools(false)}
            onToggleLanServer={(enabled) => void handleToggleLanServer(enabled)}
            onSendClipboard={handleSendClipboard}
            onOpenWebReceiver={() => {
              setShowLanTools(false);
              setAppMode("receiver");
            }}
          />

          <DrmTroubleshooter
            open={showDrmHelp}
            onClose={() => setShowDrmHelp(false)}
            onOpenSettings={() => void window.lancast.system.openDisplaySettings()}
          />

          <div className="workspace-grid">
            <DeviceScanner
              devices={devices}
              selectedDeviceId={selectedDeviceId}
              onSelectDevice={(id) => { setSelectedDeviceId(id); const device = devices.find((item) => item.id === id); if (device) setManualIp(device.ip); }}
              manualIp={manualIp}
              onManualIpChange={setManualIp}
              pin={pin}
              onPinChange={setPin}
              status={status.message}
              connected={status.connected}
              paired={status.paired}
              busy={busy}
              onConnectDevice={(device, pinOverride) => {
                setSelectedDeviceId(device.id);
                setManualIp(device.ip);
                void connectToHost(device.ip, device.port, { pin: pinOverride, mac: device.mac });
              }}
              onConnectWifi={() => void connectWifi()}
              onConnectExtra={(device, pinOverride) => void handleConnectExtra(device, pinOverride)}
              connectedReceivers={status.connectedReceivers ?? []}
              onDisconnectReceiver={(receiverId) => void handleDisconnectReceiver(receiverId)}
              onPairFromQr={(uri) => void handlePairFromQr(uri)}
              onWakeDevice={(device) => void handleWakeDevice(device)}
              autoWakeTv={settings.autoWakeTv ?? true}
              onAutoWakeTvChange={(value) => onSettingsChange({ ...settings, autoWakeTv: value })}
              scanningLan={scanningLan}
              onScanLan={() => void scanLanNow()}
              lastTarget={lastTarget}
              onReconnectLast={() => void reconnectLast()}
              adbDevices={adbDevices}
              selectedAdbSerial={selectedAdbSerial}
              onSelectAdb={setSelectedAdbSerial}
              onRefreshAdb={() => void refreshAdb()}
              onConnectUsb={() => void connectUsb()}
              onInstallUsb={() => void installReceiver()}
              trusted={trusted}
              remember={remember}
              onRememberChange={setRemember}
              onForget={(id) => void forgetReceiver(id)}
            />

            <SourcePicker
              sources={sources}
              selectedSourceId={selectedSourceId}
              onSelectSource={onSelectSource}
              settings={settings}
              onSettingsChange={onSettingsChange}
              isPaired={status.paired}
              captureReady={captureReady}
              isCasting={casting}
              paused={paused}
              liveBitrate={liveBitrate}
              elapsedSeconds={elapsedSeconds}
              audioLevel={audioLevel}
              audioActive={audioActive}
              onStart={() => void beginCasting()}
              onStop={() => void stopCasting()}
              onTogglePause={togglePause}
              onToggleMute={toggleCastMute}
              onRequestKeyframe={requestKeyframe}
              onStepBitrate={stepBitrate}
              onRefresh={() => void refreshSources()}
            />

            <div className="workspace-side">
              <StreamSettingsPanel
                settings={settings}
                onChange={onSettingsChange}
                receiverCodecs={status.codecs}
                receiverAudioCodecs={status.audioCodecs}
                casting={casting}
                onBattery={onBattery}
                pairedTvName={status.paired ? pairedDeviceName : null}
                appPrefs={appPrefs}
                onAppPrefsChange={(patch) => {
                  void window.lancast.system.setAppPrefs(patch).then((next) => setAppPrefs(next)).catch(() => undefined);
                }}
                nativeCapabilities={nativeCapabilities}
                activeAutoProfile={activeAutoProfile}
              />
              <LiveStatusPanel
                status={status}
                settings={settings}
                casting={casting}
                paused={paused}
                elapsedSeconds={elapsedSeconds}
                activeCodec={activeCodec}
                activeAudioCodec={activeAudioCodec}
                activePipeline={activePipeline}
                liveBitrate={liveBitrate}
                hidEvents={hidEvents}
                telemetry={telemetry}
                testingNetwork={testingNetwork}
                networkAdvice={networkAdvice}
                onTestHidEvent={sendTestHidEvent}
                onRunNetworkTest={() => void runNetworkTest()}
                onApplyNetworkAdvice={(advice) => {
                  onSettingsChange({ ...settingsRef.current, ...advice.patch });
                  setNetworkAdvice(null);
                  setNotice("Recommended network preset applied.");
                }}
                onExportLog={exportPerfLog}
                onCopyDiagnostics={() => void copyDiagnostics()}
                onResetStats={() => {
                  setTelemetry([]);
                  setNotice("Telemetry history cleared.");
                }}
                onTogglePause={togglePause}
              />
            </div>
          </div>
        </>
      )}

      <CommandPalette
        open={showPalette}
        commands={paletteCommands}
        onClose={() => setShowPalette(false)}
      />

      {notice && <div className="notice" role="status"><span>i</span>{notice}<button aria-label="Dismiss message" onClick={() => setNotice("")}>×</button></div>}
      <footer className="footer">
        <span>LanCast · Free and open source</span>
        <span>Video stays on your local network · No cloud relay</span>
        <span>Bluetooth is not used for video</span>
      </footer>
    </main>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
