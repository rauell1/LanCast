import { useState } from "react";
import type {
  AppPrefs,
  AudioAppTarget,
  AudioChannels,
  AudioCodecName,
  AudioCodecPreference,
  CaptureEngine,
  CaptureFps,
  CodecPreference,
  HdrMode,
  NativeCaptureCapabilities,
  StreamSettings,
  TransportMode,
  VideoCodecName,
} from "../types";

interface Props {
  settings: StreamSettings;
  onChange: (settings: StreamSettings) => void;
  receiverCodecs: VideoCodecName[];
  receiverAudioCodecs: AudioCodecName[];
  casting: boolean;
  onBattery?: boolean;
  pairedTvName?: string | null;
  appPrefs?: AppPrefs;
  onAppPrefsChange?: (patch: Partial<AppPrefs>) => void;
  nativeCapabilities?: NativeCaptureCapabilities | null;
  audioApps?: AudioAppTarget[];
  activeAutoProfile?: string | null;
}

const presets: Array<{ id: string; label: string; detail: string; patch: Partial<StreamSettings> }> = [
  { id: "smooth", label: "Smooth (Default)", detail: "1080p · 60 FPS · Adaptive", patch: { resolution: 1080, fps: 60, bitrateMbps: 14, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus", hdrMode: "sdr", transport: "auto" } },
  { id: "lowlat", label: "Low latency", detail: "1080p · 60 FPS · UDP+FEC", patch: { resolution: 1080, fps: 60, bitrateMbps: 16, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus", transport: "udp-fec" } },
  { id: "quality", label: "Cinema HDR10", detail: "1080p · 60 FPS · HDR10 + 5.1", patch: { resolution: 1080, fps: 60, bitrateMbps: 28, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus", hdrMode: "hdr10", audioChannels: 6 } },
  { id: "text", label: "Sharp text", detail: "1080p · 30 FPS · Desktop", patch: { resolution: 1080, fps: 30, bitrateMbps: 12, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus", hdrMode: "sdr" } },
];

const codecs: Array<{ value: CodecPreference; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "av1", label: "AV1" },
  { value: "h265", label: "H.265" },
  { value: "h264", label: "H.264" },
];

const audioCodecs: Array<{ value: AudioCodecPreference; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "opus", label: "Opus 256k" },
  { value: "opus_510", label: "Opus 510k" },
  { value: "pcm_s24le", label: "PCM 24-bit" },
  { value: "pcm_s16le", label: "PCM 16-bit" },
];

const transports: Array<{ value: TransportMode; label: string }> = [
  { value: "auto", label: "Auto (UDP+FEC)" },
  { value: "udp-fec", label: "UDP + FEC" },
  { value: "tcp", label: "TCP" },
];

const hdrModes: Array<{ value: HdrMode; label: string }> = [
  { value: "sdr", label: "SDR (8-bit)" },
  { value: "hdr10", label: "HDR10 (10-bit)" },
];

const channelLayouts: Array<{ value: AudioChannels; label: string }> = [
  { value: 2, label: "Stereo 2.0" },
  { value: 6, label: "5.1 Surround" },
  { value: 8, label: "7.1 Surround" },
];

const captureEngines: Array<{ value: CaptureEngine; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "dxgi-native", label: "DXGI Native" },
  { value: "webcodecs", label: "WebCodecs" },
];

const baseResolutions: Array<{ value: StreamSettings["resolution"]; label: string; detail: string }> = [
  { value: 1440, label: "1440p", detail: "5 GHz / AV1" },
  { value: 1080, label: "1080p", detail: "Recommended HD" },
  { value: 720, label: "720p", detail: "Balanced" },
  { value: 540, label: "540p", detail: "Weak Wi-Fi" },
];

const frameRates: readonly CaptureFps[] = [30, 60, 120];

export function StreamSettingsPanel({
  settings,
  onChange,
  receiverCodecs,
  receiverAudioCodecs,
  casting,
  onBattery = false,
  pairedTvName = null,
  appPrefs,
  onAppPrefsChange,
  nativeCapabilities = null,
  audioApps = [],
  activeAutoProfile = null,
}: Props) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advancedTab, setAdvancedTab] = useState<"video" | "audio" | "system">("video");
  const [selectedAudioApp, setSelectedAudioApp] = useState("system");
  const set = (change: Partial<StreamSettings>) => onChange({ ...settings, ...change });
  const codecNames = receiverCodecs.map((codec) => codec === "av1" ? "AV1" : codec === "h265" ? "H.265" : "H.264").join(", ");
  const isPresetActive = (patch: Partial<StreamSettings>) =>
    settings.resolution === patch.resolution &&
    settings.fps === patch.fps &&
    settings.bitrateMbps === patch.bitrateMbps &&
    (patch.hdrMode === undefined || (settings.hdrMode ?? "sdr") === patch.hdrMode);
  const resolutions = settings.allow4k
    ? [{ value: 2160 as const, label: "4K", detail: "4K TV" }, ...baseResolutions]
    : baseResolutions;

  const toggle4k = (enabled: boolean) => {
    set({
      allow4k: enabled,
      resolution: !enabled && settings.resolution === 2160 ? 1080 : settings.resolution,
    });
  };

  const activeTransport = settings.transport ?? "auto";
  const activeHdr = settings.hdrMode ?? "sdr";
  const activeChannels = settings.audioChannels ?? 2;
  const activeCapture = settings.captureEngine ?? "auto";

  const summaryBits = [
    settings.resolution === 2160 ? "4K" : `${settings.resolution}p`,
    `${settings.fps} FPS`,
    activeTransport === "tcp" ? "TCP" : "UDP+FEC",
    activeHdr === "hdr10" ? "HDR10" : null,
    activeChannels > 2 ? (activeChannels === 8 ? "7.1" : "5.1") : null,
  ].filter(Boolean).join(" · ");

  return (
    <section className="panel settings-panel">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">03. Quality</span>
          <h2>Stream quality</h2>
        </div>
        {pairedTvName ? (
          <span className="muted-meta">Saved for {pairedTvName}</span>
        ) : (
          <span className="muted-meta">{casting ? "Applies live" : "Presets"}</span>
        )}
      </div>

      <div className="setting-block" style={{ marginTop: 0 }}>
        <div className="choice-grid presets-grid">
          {presets.map((preset) => (
            <button key={preset.id} className={`choice-card ${isPresetActive(preset.patch) ? "active" : ""}`} onClick={() => set(preset.patch)}>
              <strong>{preset.label}</strong>
              <small>{preset.detail}</small>
            </button>
          ))}
        </div>
      </div>

      <label className="toggle-row compact-toggle">
        <div className="toggle-copy">
          <strong>Auto-connect &amp; start casting</strong>
          <span>Reconnect to trusted TV and start streaming on launch</span>
        </div>
        <span className="switch">
          <input type="checkbox" checked={settings.autoStart} onChange={(event) => set({ autoStart: event.target.checked })} />
          <span className="switch-track" />
        </span>
      </label>

      <label className="toggle-row compact-toggle">
        <div className="toggle-copy">
          <strong>Auto-switch profiles by app</strong>
          <span>
            {activeAutoProfile
              ? `Active match: ${activeAutoProfile}`
              : "Switch Gaming 120Hz, Cinema HDR10, or Office automatically"}
          </span>
        </div>
        <span className="switch">
          <input
            type="checkbox"
            checked={settings.autoSwitchProfiles ?? true}
            onChange={(event) => set({ autoSwitchProfiles: event.target.checked })}
          />
          <span className="switch-track" />
        </span>
      </label>

      {onBattery && (
        <div className="warning-inline" style={{ marginTop: 10, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span>Running on battery. 30 FPS lowers laptop power draw.</span>
          {settings.fps > 30 && (
            <button className="button button-quiet small-button" onClick={() => set({ fps: 30, bitrateMbps: Math.min(settings.bitrateMbps, 10) })}>
              Use 30 FPS
            </button>
          )}
        </div>
      )}

      <button
        className="disclosure-toggle"
        onClick={() => setShowAdvanced((open) => !open)}
        aria-expanded={showAdvanced}
      >
        <span>Customize transport, HDR10, surround &amp; codecs</span>
        <span className="muted-meta mono-num">{summaryBits} {showAdvanced ? "▴" : "▾"}</span>
      </button>

      {showAdvanced && (
        <div className="advanced-drawer">
          <div className="segmented-control" role="tablist" aria-label="Advanced quality categories">
            <button role="tab" aria-selected={advancedTab === "video"} className={advancedTab === "video" ? "active" : ""} onClick={() => setAdvancedTab("video")}>
              Video &amp; Link
            </button>
            <button role="tab" aria-selected={advancedTab === "audio"} className={advancedTab === "audio" ? "active" : ""} onClick={() => setAdvancedTab("audio")}>
              Audio
            </button>
            <button role="tab" aria-selected={advancedTab === "system"} className={advancedTab === "system" ? "active" : ""} onClick={() => setAdvancedTab("system")}>
              Input &amp; System
            </button>
          </div>

          {advancedTab === "video" && (
            <div className="advanced-pane">
              <div className="setting-block">
                <div className="subheading"><span>Media transport</span><span className="muted-meta">XOR-FEC removes Wi-Fi stutter</span></div>
                <div className="segmented-control" role="group" aria-label="Media transport">
                  {transports.map((item) => (
                    <button key={item.value} className={activeTransport === item.value ? "active" : ""} onClick={() => set({ transport: item.value })}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="subheading"><span>Color &amp; HDR</span><span className="muted-meta">BT.2020 + ST.2084 PQ</span></div>
                <div className="segmented-control" role="group" aria-label="Color and HDR mode">
                  {hdrModes.map((item) => (
                    <button key={item.value} className={activeHdr === item.value ? "active" : ""} onClick={() => set({ hdrMode: item.value })}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="subheading"><span>Capture engine</span><span className="muted-meta">Zero-copy NVENC / AMF / QSV</span></div>
                <div className="segmented-control" role="group" aria-label="Capture engine">
                  {captureEngines.map((item) => (
                    <button key={item.value} className={activeCapture === item.value ? "active" : ""} onClick={() => set({ captureEngine: item.value })}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="subheading"><span>Resolution</span><span className="muted-meta">{casting ? "Applies live" : "Max output"}</span></div>
                <div className="choice-grid resolution-grid">
                  {resolutions.map((item) => (
                    <button key={item.value} className={`choice-card compact-choice ${settings.resolution === item.value ? "active" : ""}`} onClick={() => set({ resolution: item.value })}>
                      <strong>{item.label}</strong>
                      <small>{item.detail}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="subheading"><span>Frame rate</span><span className="muted-meta">60 FPS recommended</span></div>
                <div className="segmented-control">
                  {frameRates.map((fps) => <button key={fps} className={settings.fps === fps ? "active" : ""} onClick={() => set({ fps })}>{fps} FPS</button>)}
                </div>
              </div>

              <div className="setting-block bitrate-block">
                <div className="subheading">
                  <span>{settings.adaptive ? "Maximum bitrate" : "Video bitrate"}</span>
                  <strong className="mono-num">{settings.bitrateMbps} Mbps</strong>
                </div>
                <input className="range" type="range" min={2} max={100} step={1} value={settings.bitrateMbps} onChange={(event) => set({ bitrateMbps: Number(event.target.value) })} aria-label="Video bitrate in megabits per second" />
                <div className="range-labels"><span>2 Mbps · low bandwidth</span><span>50 Wi-Fi / 100 Ethernet</span></div>
              </div>

              <div className="setting-block">
                <div className="subheading"><span>Video codec</span><span className="muted-meta">{receiverCodecs.length ? `TV decodes ${codecNames}` : "Auto AV1 → H.265 → H.264"}</span></div>
                <div className="segmented-control">
                  {codecs.map((item) => <button key={item.value} className={settings.codec === item.value ? "active" : ""} onClick={() => set({ codec: item.value })}>{item.label}</button>)}
                </div>
              </div>

              <label className="toggle-row compact-toggle">
                <div className="toggle-copy">
                  <strong>Enable 4K (2160p) option</strong>
                  <span>Only enable if both PC and TV hardware-decode 4K</span>
                </div>
                <span className="switch"><input type="checkbox" checked={settings.allow4k} onChange={(event) => toggle4k(event.target.checked)} /><span className="switch-track" /></span>
              </label>
            </div>
          )}

          {advancedTab === "audio" && (
            <div className="advanced-pane">
              <div className="setting-block">
                <div className="subheading"><span>Surround sound</span><span className="muted-meta">Opus multichannel / PCM</span></div>
                <div className="segmented-control" role="group" aria-label="Audio channel layout">
                  {channelLayouts.map((item) => (
                    <button key={item.value} className={activeChannels === item.value ? "active" : ""} onClick={() => set({ audioChannels: item.value })}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-block">
                <div className="subheading">
                  <span>Audio codec</span>
                  <span className="muted-meta">{receiverAudioCodecs.includes("pcm_s24le") ? "Opus 510k or 24-bit PCM" : "Opus Hi-Fi / PCM"}</span>
                </div>
                <div className="segmented-control">
                  {audioCodecs.map((item) => <button key={item.value} className={settings.audioCodec === item.value ? "active" : ""} onClick={() => set({ audioCodec: item.value })}>{item.label}</button>)}
                </div>
              </div>

              {audioApps.length > 0 && (
                <div className="setting-block">
                  <div className="subheading">
                    <span>Per-app loopback source</span>
                    <span className="muted-meta">{nativeCapabilities?.audioBackend ?? "WASAPI Process Loopback"}</span>
                  </div>
                  <select
                    className="native-select"
                    value={selectedAudioApp}
                    onChange={(e) => {
                      setSelectedAudioApp(e.target.value);
                      set({ audioRouting: e.target.value === "system" ? "system" : "app-only", systemAudio: true });
                    }}
                    aria-label="Per-app audio loopback target"
                  >
                    {audioApps.map((appItem) => (
                      <option key={appItem.id} value={appItem.id}>{appItem.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <label className="toggle-row compact-toggle">
                <div className="toggle-copy">
                  <strong>TV remote mute control</strong>
                  <span>Let the TV remote Mute button toggle PC cast audio</span>
                </div>
                <span className="switch"><input type="checkbox" checked={settings.allowRemoteMute ?? true} onChange={(event) => set({ allowRemoteMute: event.target.checked })} /><span className="switch-track" /></span>
              </label>
            </div>
          )}

          {advancedTab === "system" && (
            <div className="advanced-pane">
              <label className="toggle-row compact-toggle" style={{ marginTop: 10 }}>
                <div className="toggle-copy">
                  <strong>Two-way TV Gamepad / KB / Mouse</strong>
                  <span>Forward Bluetooth controllers &amp; keyboard from your TV back to this PC</span>
                </div>
                <span className="switch">
                  <input
                    type="checkbox"
                    checked={settings.allowRemoteInput ?? false}
                    onChange={(event) => set({ allowRemoteInput: event.target.checked })}
                    aria-label="Two-way TV Gamepad, Keyboard, and Mouse input"
                  />
                  <span className="switch-track" />
                </span>
              </label>

              <label className="toggle-row compact-toggle">
                <div className="toggle-copy">
                  <strong>Adaptive quality</strong>
                  <span>Lower bitrate when Wi-Fi struggles, recover automatically</span>
                </div>
                <span className="switch"><input type="checkbox" checked={settings.adaptive} onChange={(event) => set({ adaptive: event.target.checked })} /><span className="switch-track" /></span>
              </label>

              <label className="toggle-row compact-toggle">
                <div className="toggle-copy">
                  <strong>Low-latency mode</strong>
                  <span>Prioritize input responsiveness over jitter buffering</span>
                </div>
                <span className="switch"><input type="checkbox" checked={settings.lowLatency} onChange={(event) => set({ lowLatency: event.target.checked })} /><span className="switch-track" /></span>
              </label>

              {appPrefs && onAppPrefsChange && (
                <>
                  <label className="toggle-row compact-toggle">
                    <div className="toggle-copy">
                      <strong>Launch with Windows</strong>
                      <span>Start LanCast automatically when you sign in</span>
                    </div>
                    <span className="switch"><input type="checkbox" checked={appPrefs.launchOnStartup} onChange={(event) => onAppPrefsChange({ launchOnStartup: event.target.checked })} /><span className="switch-track" /></span>
                  </label>
                  <label className="toggle-row compact-toggle">
                    <div className="toggle-copy">
                      <strong>Minimize to tray on close</strong>
                      <span>Keep LanCast running quietly in the system tray</span>
                    </div>
                    <span className="switch"><input type="checkbox" checked={appPrefs.minimizeToTray} onChange={(event) => onAppPrefsChange({ minimizeToTray: event.target.checked })} /><span className="switch-track" /></span>
                  </label>
                </>
              )}
              {nativeCapabilities && (
                <div className="native-cap-card" aria-label="Native OS capture and driver status">
                  <div className="subheading" style={{ marginBottom: 6 }}>
                    <span>Native OS backends &amp; drivers</span>
                    <span className="muted-meta mono-num">{nativeCapabilities.platform}</span>
                  </div>
                  <div className="stat-row">
                    <span>Capture engine</span>
                    <strong>{nativeCapabilities.videoBackend}</strong>
                  </div>
                  <div className="stat-row">
                    <span>Audio loopback</span>
                    <strong>{nativeCapabilities.audioBackend}</strong>
                  </div>
                  <div className="stat-row">
                    <span>Virtual display IDD</span>
                    <strong>{nativeCapabilities.virtualDisplayDriver.installed ? nativeCapabilities.virtualDisplayDriver.driverName : "Setup needed"}</strong>
                  </div>
                  <div className="stat-row">
                    <span>Gamepad passthrough</span>
                    <strong>{nativeCapabilities.gamepadBackend.installed ? nativeCapabilities.gamepadBackend.driverName : "Setup needed"}</strong>
                  </div>
                  <p className="muted-meta" style={{ margin: "6px 0 0" }}>
                    {nativeCapabilities.gamepadBackend.setupHint}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

