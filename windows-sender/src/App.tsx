import { useCallback, useEffect, useRef, useState } from "react";
import { DeviceScanner } from "./components/DeviceScanner";
import { DrmTroubleshooter } from "./components/DrmTroubleshooter";
import { SourcePicker } from "./components/SourcePicker";
import { StreamSettingsPanel } from "./components/StreamSettings";
import { AdaptiveBitrateController } from "./adaptiveBitrate";
import { codecLabel } from "./codecs";
import { startCapture, type CaptureSession } from "./encoder";
import type { AdbDevice, CaptureSource, CastStatus, ReceiverDevice, RemoteAction, StreamSettings, TrustedReceiver } from "./types";

const initialSettings: StreamSettings = { resolution: 720, fps: 30, bitrateMbps: 5, lowLatency: true, systemAudio: true, adaptive: true, codec: "auto" };
const initialStatus: CastStatus = {
  connected: false, paired: false, message: "Find a TV to get started", latencyMs: null, backPressure: false,
  reconnecting: false, epoch: 0, receiverId: null, receiverName: null, trusted: false, codecs: [],
};
const REMOTE_BITRATE_STEP_MBPS = 2;

export default function App() {
  const [devices, setDevices] = useState<ReceiverDevice[]>([]);
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [manualIp, setManualIp] = useState("");
  const [pin, setPin] = useState("");
  const [settings, setSettings] = useState(initialSettings);
  const [status, setStatus] = useState(initialStatus);
  const [adbDevices, setAdbDevices] = useState<AdbDevice[]>([]);
  const [selectedAdbSerial, setSelectedAdbSerial] = useState("");
  const [busy, setBusy] = useState(false);
  const [captureReady, setCaptureReady] = useState(false);
  const [casting, setCasting] = useState(false);
  const [notice, setNotice] = useState("");
  const [trusted, setTrusted] = useState<TrustedReceiver[]>([]);
  const [remember, setRemember] = useState(true);
  const [liveBitrate, setLiveBitrate] = useState<number | null>(null);
  const [activeCodec, setActiveCodec] = useState<string | null>(null);
  const [remotePaused, setRemotePaused] = useState(false);
  const captureRef = useRef<CaptureSession | null>(null);
  const usbSerialRef = useRef<string | null>(null);
  const statusRef = useRef<CastStatus>(initialStatus);
  const settingsRef = useRef<StreamSettings>(initialSettings);
  const controllerRef = useRef<AdaptiveBitrateController | null>(null);
  settingsRef.current = settings;

  const refreshTrusted = useCallback(async () => {
    try { setTrusted(await window.lancast.trust.list()); } catch { setTrusted([]); }
  }, []);

  const refreshSources = useCallback(async () => {
    try {
      const next = await window.lancast.sources.list();
      setSources(next);
      setSelectedSourceId((current) => current && next.some((source) => source.id === current) ? current : next.find((source) => source.kind === "screen")?.id ?? next[0]?.id ?? "");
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
    let active = true;
    setCaptureReady(false);
    if (selectedSourceId) {
      void window.lancast.capture.prepare(selectedSourceId, settings.systemAudio)
        .then(() => { if (active) setCaptureReady(true); })
        .catch((error: unknown) => { if (active) setNotice(`Capture setup failed: ${messageOf(error)}`); });
    }
    return () => { active = false; };
  }, [selectedSourceId, settings.systemAudio]);

  useEffect(() => {
    const stopStatus = window.lancast.cast.onStatus((next) => {
      const previous = statusRef.current;
      statusRef.current = next;
      setStatus(next);
      if (next.paired && next.epoch !== previous.epoch) {
        void refreshTrusted();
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
        setRemotePaused(false);
        void current.stop();
      }
      if (!next.connected && !next.reconnecting && usbSerialRef.current) {
        const serial = usbSerialRef.current;
        usbSerialRef.current = null;
        void window.lancast.adb.removeForward(serial);
      }
    });
    const stopDiscovery = window.lancast.discovery.onDevices((next) => {
      setDevices(next);
      setSelectedDeviceId((current) => current && next.some((device) => device.id === current) ? current : next[0]?.id ?? "");
    });
    const stopControl = window.lancast.cast.onControl((action) => handleRemote(action));
    void refreshSources();
    void refreshAdb();
    void refreshTrusted();
    return () => { stopStatus(); stopDiscovery(); stopControl(); };
  }, [refreshSources, refreshAdb, refreshTrusted]);

  // Adaptive quality: sample the link once a second and steer the encoder bitrate.
  useEffect(() => {
    if (!casting) return;
    const timer = window.setInterval(() => {
      const capture = captureRef.current;
      const controller = controllerRef.current;
      const current = statusRef.current;
      if (!capture) return;
      const stats = capture.takeStats();
      if (!controller || !current.paired || current.reconnecting || capture.paused) return;
      const next = controller.report({ ...stats, backPressure: current.backPressure, latencyMs: current.latencyMs }, performance.now());
      if (next !== null) {
        capture.setBitrate(next);
        setLiveBitrate(next);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [casting]);

  const applyMaxBitrate = (mbps: number) => {
    const capture = captureRef.current;
    if (!capture) return;
    if (controllerRef.current) {
      const next = controllerRef.current.setMax(mbps);
      if (next !== null) { capture.setBitrate(next); setLiveBitrate(next); }
    } else {
      capture.setBitrate(mbps);
      setLiveBitrate(mbps);
    }
  };

  const handleRemote = (action: RemoteAction) => {
    const capture = captureRef.current;
    if (!capture) return;
    if (action === "pause") { capture.pause(); setRemotePaused(true); return; }
    if (action === "resume") { capture.resume(); setRemotePaused(false); return; }
    if (action === "keyframe") { capture.requestKeyFrame(); return; }
    const current = settingsRef.current;
    const delta = action === "quality-up" ? REMOTE_BITRATE_STEP_MBPS : -REMOTE_BITRATE_STEP_MBPS;
    const bitrateMbps = Math.min(15, Math.max(2, current.bitrateMbps + delta));
    if (bitrateMbps === current.bitrateMbps) return;
    setSettings({ ...current, bitrateMbps });
    applyMaxBitrate(bitrateMbps);
    setNotice(`TV remote set the maximum bitrate to ${bitrateMbps} Mbps.`);
  };

  const onSettingsChange = (next: StreamSettings) => {
    if (next.systemAudio !== settings.systemAudio) setCaptureReady(false);
    setSettings(next);
    if (!captureRef.current) return;
    if (next.bitrateMbps !== settings.bitrateMbps) applyMaxBitrate(next.bitrateMbps);
    if (next.adaptive !== settings.adaptive) {
      controllerRef.current = next.adaptive ? new AdaptiveBitrateController(next.bitrateMbps) : null;
      if (!next.adaptive) applyMaxBitrate(next.bitrateMbps);
    }
  };

  const connectWifi = async () => {
    const selected = devices.find((device) => device.id === selectedDeviceId);
    const host = manualIp.trim() || selected?.ip || "";
    const port = selected?.port ?? 8989;
    if (!host) { setNotice("Select a discovered TV or enter its IP address."); return; }
    setBusy(true);
    setNotice("");
    try { await window.lancast.cast.connect({ host, port, pin: pin || undefined, remember }); }
    catch (error) { setNotice(`Could not connect: ${messageOf(error)}`); }
    finally { setBusy(false); }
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

  const stopCasting = async () => {
    const current = captureRef.current;
    captureRef.current = null;
    controllerRef.current = null;
    setCasting(false);
    setLiveBitrate(null);
    setActiveCodec(null);
    setRemotePaused(false);
    try {
      if (current) await current.stop();
      else await window.lancast.cast.disconnect();
    } catch (error) { setNotice(`Disconnect: ${messageOf(error)}`); }
  };

  const beginCasting = async () => {
    if (!selectedSourceId) { setNotice("Select a display or application window first."); return; }
    if (!captureReady) { setNotice("Capture is still preparing. Wait a moment and try again."); return; }
    setNotice("");
    try {
      const stream = await startCapture(settings, status.codecs);
      captureRef.current = stream;
      controllerRef.current = settings.adaptive ? new AdaptiveBitrateController(settings.bitrateMbps) : null;
      setLiveBitrate(stream.bitrateMbps);
      setActiveCodec(codecLabel(stream.codec));
      setCasting(true);
      if (settings.systemAudio && !stream.audioAvailable) setNotice("Video is casting, but Windows did not provide loopback audio. You can continue video-only or check Windows audio capture settings.");
    } catch (error) {
      await window.lancast.cast.disconnect().catch(() => undefined);
      setNotice(`Could not start casting: ${messageOf(error)}`);
    }
  };

  const pairedDeviceName = status.receiverName ?? devices.find((device) => device.id === selectedDeviceId)?.name;
  const forgetReceiver = async (receiverId: string) => {
    await window.lancast.trust.forget(receiverId).catch(() => undefined);
    await refreshTrusted();
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark"><svg viewBox="0 0 36 36" aria-hidden="true"><rect x="2" y="2" width="32" height="32" rx="10" /><path d="M15 10v16l12-8z" /></svg></div>
          <div><div className="brand-name">LanCast</div><div className="brand-subtitle">LOCAL SCREEN CASTING</div></div>
        </div>
        <div className="topbar-center"><span className={`status-pill ${status.paired ? "good" : status.connected || status.reconnecting ? "waiting" : ""}`}><span className="status-light" />{status.paired ? `Connected${pairedDeviceName ? ` · ${pairedDeviceName}` : ""}` : status.reconnecting ? "Reconnecting" : status.connected ? "Pairing with TV" : "Not connected"}</span></div>
        <div className="topbar-actions"><span className="privacy-indicator"><span>●</span> {status.paired ? "Encrypted local connection" : "Local connection"}</span><button className="button button-quiet small-button" onClick={() => void window.lancast.system.openDisplaySettings()}>HDMI help</button></div>
      </header>

      <section className="hero-row">
        <div><span className="eyebrow">YOUR SCREEN, ON YOUR TV</span><h1>Cast directly.<br /><span>No cloud in between.</span></h1></div>
        <div className="hero-copy"><p>Share a display or app window to an Android TV receiver on your local network. Choose a device, tune the stream, and start when you’re ready.</p><div className="hero-note"><span className="hero-note-dot" /> Wi-Fi · USB/ADB · Direct local connection</div></div>
      </section>

      <div className="workspace-grid">
        <div className="workspace-main">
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
            onConnectWifi={() => void connectWifi()}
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
            onSelectSource={(id) => { setCaptureReady(false); setSelectedSourceId(id); }}
            settings={settings}
            onSettingsChange={onSettingsChange}
            isPaired={status.paired}
            captureReady={captureReady}
            isCasting={casting}
            onStart={() => void beginCasting()}
            onStop={() => void stopCasting()}
            onRefresh={() => void refreshSources()}
          />
        </div>
        <div className="workspace-side">
          <StreamSettingsPanel settings={settings} onChange={onSettingsChange} receiverCodecs={status.codecs} casting={casting} />
          <div className="live-status panel">
            <div className="live-status-head"><span className="live-label"><span className={casting ? "live-pulse" : "live-idle"} />{casting ? "LIVE STREAM" : "SESSION STATUS"}</span><span className="muted">LAN</span></div>
            <div className="status-message">{status.message}</div>
            <div className="stat-row"><span>Estimated one-way (RTT / 2)</span><strong>{status.latencyMs === null ? "n/a" : `${status.latencyMs.toFixed(0)} ms`}</strong></div>
            {casting && <div className="stat-row"><span>Codec</span><strong>{activeCodec ?? "n/a"}</strong></div>}
            {casting && <div className="stat-row"><span>{settings.adaptive ? "Live bitrate (adaptive)" : "Live bitrate"}</span><strong>{liveBitrate === null ? "n/a" : `${liveBitrate.toFixed(1)} Mbps`}</strong></div>}
            {status.paired && <div className="stat-row"><span>Link</span><strong>{status.trusted ? "Encrypted · trusted TV" : "Encrypted"}</strong></div>}
            {remotePaused && <div className="warning-inline">Paused from the TV remote. Press play on the remote to resume.</div>}
            {status.reconnecting && <div className="warning-inline">The connection dropped. LanCast keeps capturing and will resume as soon as the TV is back.</div>}
            {status.backPressure && <div className="warning-inline">Network is congested; some frames are being dropped to limit delay.</div>}
          </div>
        </div>
      </div>

      {notice && <div className="notice" role="status"><span>i</span>{notice}<button aria-label="Dismiss message" onClick={() => setNotice("")}>×</button></div>}
      <DrmTroubleshooter onOpenSettings={() => void window.lancast.system.openDisplaySettings()} />
      <footer className="footer"><span>LanCast · Free and open source</span><span>Video stays on your local network · No cloud relay</span><span>Bluetooth is not used for video</span></footer>
    </main>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
