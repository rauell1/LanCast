import type { CodecPreference, StreamSettings, VideoCodecName } from "../types";

interface Props { settings: StreamSettings; onChange: (settings: StreamSettings) => void; receiverCodecs: VideoCodecName[]; casting: boolean }

const codecs: Array<{ value: CodecPreference; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "h264", label: "H.264" },
  { value: "h265", label: "H.265" },
];

const resolutions: Array<{ value: StreamSettings["resolution"]; label: string; detail: string }> = [
  { value: 1080, label: "1080p", detail: "Crisp detail" },
  { value: 720, label: "720p", detail: "Recommended" },
  { value: 540, label: "540p", detail: "Weak Wi-Fi" },
];

export function StreamSettingsPanel({ settings, onChange, receiverCodecs, casting }: Props) {
  const set = (change: Partial<StreamSettings>) => onChange({ ...settings, ...change });
  return (
    <section className="panel settings-panel">
      <div className="panel-heading"><div><span className="eyebrow">03 · QUALITY</span><h2>Stream settings</h2></div><span className="settings-glyph">⌘</span></div>
      <div className="setting-block">
        <div className="subheading"><span>Resolution</span><span className="muted">Maximum output</span></div>
        <div className="choice-grid resolution-grid">
          {resolutions.map((item) => <button key={item.value} className={`choice-card ${settings.resolution === item.value ? "active" : ""}`} onClick={() => set({ resolution: item.value })}>
            <strong>{item.label}</strong><small>{item.detail}</small>
          </button>)}
        </div>
      </div>
      <div className="setting-block">
        <div className="subheading"><span>Frame rate</span><span className="muted">Higher uses more bandwidth</span></div>
        <div className="segmented-control">
          {[30, 60].map((fps) => <button key={fps} className={settings.fps === fps ? "active" : ""} onClick={() => set({ fps: fps as 30 | 60 })}>{fps} FPS</button>)}
        </div>
      </div>
      <div className="setting-block bitrate-block">
        <div className="subheading"><span>{settings.adaptive ? "Maximum bitrate" : "Video bitrate"}</span><strong>{settings.bitrateMbps} Mbps</strong></div>
        <input className="range" type="range" min={2} max={15} step={1} value={settings.bitrateMbps} onChange={(event) => set({ bitrateMbps: Number(event.target.value) })} aria-label="Video bitrate in megabits per second" />
        <div className="range-labels"><span>2 · less bandwidth</span><span>15 · sharper image</span></div>
      </div>
      <div className="setting-block">
        <div className="subheading"><span>Codec</span><span className="muted">{receiverCodecs.length ? `TV decodes ${receiverCodecs.map((codec) => codec === "h265" ? "H.265" : "H.264").join(" and ")}` : "Auto picks H.265 when both sides support it"}</span></div>
        <div className="segmented-control">
          {codecs.map((item) => <button key={item.value} disabled={casting} className={settings.codec === item.value ? "active" : ""} onClick={() => set({ codec: item.value })}>{item.label}</button>)}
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
      <div className="quality-hint"><span>✦</span><p>For 2.4 GHz Wi-Fi, try 720p at 30 FPS and 4 to 6 Mbps. Actual quality depends on the sender encoder, receiver, and network.</p></div>
    </section>
  );
}
