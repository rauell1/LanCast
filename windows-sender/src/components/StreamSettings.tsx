import { useState } from "react";
import type { AppPrefs, AudioCodecName, AudioCodecPreference, CaptureFps, CodecPreference, StreamSettings, VideoCodecName } from "../types";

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
}

const presets: Array<{ id: string; label: string; detail: string; patch: Partial<StreamSettings> }> = [
  { id: "smooth", label: "Smooth (Default)", detail: "1080p · 60 FPS · Adaptive", patch: { resolution: 1080, fps: 60, bitrateMbps: 14, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "lowlat", label: "Low latency", detail: "1080p · 60 FPS · Gaming", patch: { resolution: 1080, fps: 60, bitrateMbps: 16, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "quality", label: "Best quality", detail: "1080p · 60 FPS · 28 Mbps", patch: { resolution: 1080, fps: 60, bitrateMbps: 28, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "text", label: "Sharp text", detail: "1080p · 30 FPS · Desktop", patch: { resolution: 1080, fps: 30, bitrateMbps: 12, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" } },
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
}: Props) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const set = (change: Partial<StreamSettings>) => onChange({ ...settings, ...change });
  const codecNames = receiverCodecs.map((codec) => codec === "av1" ? "AV1" : codec === "h265" ? "H.265" : "H.264").join(", ");
  const isPresetActive = (patch: Partial<StreamSettings>) =>
    settings.resolution === patch.resolution && settings.fps === patch.fps && settings.bitrateMbps === patch.bitrateMbps;
  const resolutions = settings.allow4k
    ? [{ value: 2160 as const, label: "4K", detail: "Requires 4K TV" }, ...baseResolutions]
    : baseResolutions;

  const toggle4k = (enabled: boolean) => {
    set({
      allow4k: enabled,
      resolution: !enabled && settings.resolution === 2160 ? 1080 : settings.resolution,
    });
  };

  return (
    <section className="panel settings-panel">
      <div className="panel-heading"><div><span className="eyebrow">03 · QUALITY</span><h2>Stream quality</h2>{pairedTvName && <span className="muted" style={{ fontSize: 12 }}>Profile saved for {pairedTvName}</span>}</div><span className="settings-glyph">⌘</span></div>
      <div className="setting-block" style={{ marginTop: 0 }}>
        <div className="subheading"><span>Quick presets</span><span className="muted">{casting ? "Applies live" : "Pick one and go"}</span></div>
        <div className="choice-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
          {presets.map((preset) => (
            <button key={preset.id} className={`choice-card ${isPresetActive(preset.patch) ? "active" : ""}`} onClick={() => set(preset.patch)}>
              <strong>{preset.label}</strong><small>{preset.detail}</small>
            </button>
          ))}
        </div>
      </div>

      <label className="audio-toggle-row compact-toggle">
        <div className="latency-icon">⚡</div>
        <div className="audio-copy">
          <strong>Auto-connect & start casting</strong>
          <span>Automatically connect to your trusted TV and cast on launch</span>
        </div>
        <span className="switch"><input type="checkbox" checked={settings.autoStart} onChange={(event) => set({ autoStart: event.target.checked })} /><span className="switch-track" /></span>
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
        <span>Customize resolution, FPS & codecs</span>
        <span className="muted">{settings.resolution === 2160 ? "4K" : `${settings.resolution}p`} · {settings.fps} FPS · {settings.bitrateMbps} Mbps {showAdvanced ? "▴" : "▾"}</span>
      </button>

      {showAdvanced && (
        <>
          <div className="setting-block">
            <div className="subheading"><span>Resolution</span><span className="muted">{casting ? "Applies live" : "Maximum output"}</span></div>
            <div className="choice-grid resolution-grid">
              {resolutions.map((item) => <button key={item.value} className={`choice-card ${settings.resolution === item.value ? "active" : ""}`} onClick={() => set({ resolution: item.value })}>
                <strong>{item.label}</strong><small>{item.detail}</small>
              </button>)}
            </div>
          </div>
          <label className="audio-toggle-row compact-toggle">
            <div className="latency-icon">4K</div>
            <div className="audio-copy">
              <strong>Enable 4K (2160p) option</strong>
              <span>Optional: only enable if both your PC and TV decode 4K</span>
            </div>
            <span className="switch"><input type="checkbox" checked={settings.allow4k} onChange={(event) => toggle4k(event.target.checked)} /><span className="switch-track" /></span>
          </label>
          <div className="setting-block">
            <div className="subheading"><span>Frame rate</span><span className="muted">{casting ? "Applies live" : "60 FPS recommended"}</span></div>
            <div className="segmented-control">
              {frameRates.map((fps) => <button key={fps} className={settings.fps === fps ? "active" : ""} onClick={() => set({ fps })}>{fps} FPS</button>)}
            </div>
          </div>
          <div className="setting-block bitrate-block">
            <div className="subheading"><span>{settings.adaptive ? "Maximum bitrate" : "Video bitrate"}</span><strong>{settings.bitrateMbps} Mbps</strong></div>
            <input className="range" type="range" min={2} max={100} step={1} value={settings.bitrateMbps} onChange={(event) => set({ bitrateMbps: Number(event.target.value) })} aria-label="Video bitrate in megabits per second" />
            <div className="range-labels"><span>2 · low bandwidth</span><span>50 Wi-Fi / 100 USB &amp; Ethernet</span></div>
          </div>
          <div className="setting-block">
            <div className="subheading"><span>Video codec</span><span className="muted">{receiverCodecs.length ? `TV decodes ${codecNames}` : "Auto picks AV1 → H.265 → H.264"}</span></div>
            <div className="segmented-control">
              {codecs.map((item) => <button key={item.value} className={settings.codec === item.value ? "active" : ""} onClick={() => set({ codec: item.value })}>{item.label}</button>)}
            </div>
          </div>
          <div className="setting-block">
            <div className="subheading"><span>Audio codec</span><span className="muted">{receiverAudioCodecs.includes("pcm_s24le") ? "Opus up to 510k or Lossless 24-bit PCM" : receiverAudioCodecs.includes("opus") ? "Opus up to 510 kbps full-band stereo" : "TV accepts PCM 16-bit"}</span></div>
            <div className="segmented-control">
              {audioCodecs.map((item) => <button key={item.value} className={settings.audioCodec === item.value ? "active" : ""} onClick={() => set({ audioCodec: item.value })}>{item.label}</button>)}
            </div>
          </div>
          <label className="audio-toggle-row compact-toggle">
            <div className="latency-icon">≈</div><div className="audio-copy"><strong>Adaptive quality</strong><span>Lower the bitrate when Wi-Fi struggles, raise it when it recovers</span></div>
            <span className="switch"><input type="checkbox" checked={settings.adaptive} onChange={(event) => set({ adaptive: event.target.checked })} /><span className="switch-track" /></span>
          </label>
          <label className="audio-toggle-row compact-toggle">
            <div className="latency-icon">↯</div><div className="audio-copy"><strong>Low-latency mode</strong><span>Prioritize responsiveness over buffering</span></div>
            <span className="switch"><input type="checkbox" checked={settings.lowLatency} onChange={(event) => set({ lowLatency: event.target.checked })} /><span className="switch-track" /></span>
          </label>
          <label className="audio-toggle-row compact-toggle">
            <div className="latency-icon">♫</div><div className="audio-copy"><strong>TV remote mute control</strong><span>Let the TV remote Mute button toggle PC cast audio</span></div>
            <span className="switch"><input type="checkbox" checked={settings.allowRemoteMute ?? true} onChange={(event) => set({ allowRemoteMute: event.target.checked })} /><span className="switch-track" /></span>
          </label>
          {appPrefs && onAppPrefsChange && (
            <>
              <label className="audio-toggle-row compact-toggle">
                <div className="latency-icon">↗</div><div className="audio-copy"><strong>Launch with Windows</strong><span>Start LanCast automatically when you sign in</span></div>
                <span className="switch"><input type="checkbox" checked={appPrefs.launchOnStartup} onChange={(event) => onAppPrefsChange({ launchOnStartup: event.target.checked })} /><span className="switch-track" /></span>
              </label>
              <label className="audio-toggle-row compact-toggle">
                <div className="latency-icon">▾</div><div className="audio-copy"><strong>Minimize to tray on close</strong><span>Keep LanCast running quietly in the system tray</span></div>
                <span className="switch"><input type="checkbox" checked={appPrefs.minimizeToTray} onChange={(event) => onAppPrefsChange({ minimizeToTray: event.target.checked })} /><span className="switch-track" /></span>
              </label>
            </>
          )}
        </>
      )}
    </section>
  );
}
