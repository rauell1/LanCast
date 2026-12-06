import { useState } from "react";
import type { AudioCodecName, AudioCodecPreference, CaptureFps, CodecPreference, StreamSettings, VideoCodecName } from "../types";

interface Props {
  settings: StreamSettings;
  onChange: (settings: StreamSettings) => void;
  receiverCodecs: VideoCodecName[];
  receiverAudioCodecs: AudioCodecName[];
  casting: boolean;
}

const presets: Array<{ id: string; label: string; detail: string; patch: Partial<StreamSettings> }> = [
  { id: "office", label: "Everyday / Office", detail: "1080p · 30 FPS · Crisp text", patch: { resolution: 1080, fps: 30, bitrateMbps: 8, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "gaming", label: "Gaming", detail: "1080p · 120 FPS · Ultra-low lag", patch: { resolution: 1080, fps: 120, bitrateMbps: 22, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "cinema", label: "Cinema 4K", detail: "4K · 60 FPS · High detail", patch: { resolution: 2160, fps: 60, bitrateMbps: 35, lowLatency: false, adaptive: true, codec: "auto", audioCodec: "opus" } },
  { id: "weak", label: "Weak Wi-Fi", detail: "720p · 30 FPS · Most stable", patch: { resolution: 720, fps: 30, bitrateMbps: 4, lowLatency: true, adaptive: true, codec: "auto", audioCodec: "opus" } },
];

const codecs: Array<{ value: CodecPreference; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "av1", label: "AV1" },
  { value: "h265", label: "H.265" },
  { value: "h264", label: "H.264" },
];

const audioCodecs: Array<{ value: AudioCodecPreference; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "opus", label: "Opus" },
  { value: "pcm_s16le", label: "PCM" },
];

const resolutions: Array<{ value: StreamSettings["resolution"]; label: string; detail: string }> = [
  { value: 2160, label: "4K", detail: "Ethernet / USB" },
  { value: 1440, label: "1440p", detail: "5 GHz / AV1" },
  { value: 1080, label: "1080p", detail: "Crisp detail" },
  { value: 720, label: "720p", detail: "Recommended" },
  { value: 540, label: "540p", detail: "Weak Wi-Fi" },
];

const frameRates: readonly CaptureFps[] = [30, 60, 120];

export function StreamSettingsPanel({ settings, onChange, receiverCodecs, receiverAudioCodecs, casting }: Props) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const set = (change: Partial<StreamSettings>) => onChange({ ...settings, ...change });
  const codecNames = receiverCodecs.map((codec) => codec === "av1" ? "AV1" : codec === "h265" ? "H.265" : "H.264").join(", ");
  const isPresetActive = (patch: Partial<StreamSettings>) =>
    settings.resolution === patch.resolution && settings.fps === patch.fps && settings.bitrateMbps === patch.bitrateMbps;

  return (
    <section className="panel settings-panel">
      <div className="panel-heading"><div><span className="eyebrow">03 · QUALITY</span><h2>Stream quality</h2></div><span className="settings-glyph">⌘</span></div>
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
          <div className="setting-block">
            <div className="subheading"><span>Frame rate</span><span className="muted">{casting ? "Applies live" : "120 FPS for high-refresh TVs"}</span></div>
            <div className="segmented-control">
              {frameRates.map((fps) => <button key={fps} className={settings.fps === fps ? "active" : ""} onClick={() => set({ fps })}>{fps} FPS</button>)}
            </div>
          </div>
          <div className="setting-block bitrate-block">
            <div className="subheading"><span>{settings.adaptive ? "Maximum bitrate" : "Video bitrate"}</span><strong>{settings.bitrateMbps} Mbps</strong></div>
            <input className="range" type="range" min={2} max={50} step={1} value={settings.bitrateMbps} onChange={(event) => set({ bitrateMbps: Number(event.target.value) })} aria-label="Video bitrate in megabits per second" />
            <div className="range-labels"><span>2 · low bandwidth</span><span>50 · 4K60 / 1080p120</span></div>
          </div>
          <div className="setting-block">
            <div className="subheading"><span>Video codec</span><span className="muted">{receiverCodecs.length ? `TV decodes ${codecNames}` : "Auto picks AV1 → H.265 → H.264"}</span></div>
            <div className="segmented-control">
              {codecs.map((item) => <button key={item.value} className={settings.codec === item.value ? "active" : ""} onClick={() => set({ codec: item.value })}>{item.label}</button>)}
            </div>
          </div>
          <div className="setting-block">
            <div className="subheading"><span>Audio codec</span><span className="muted">{receiverAudioCodecs.includes("opus") ? "Opus saves ~1.4 Mbps over PCM" : "TV accepts PCM 16-bit"}</span></div>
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
        </>
      )}
    </section>
  );
}
