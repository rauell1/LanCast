import { useState } from "react";
import { TEST_PATTERN_SOURCE_ID, type CaptureSource, type StreamSettings } from "../types";

interface Props {
  sources: CaptureSource[];
  selectedSourceId: string;
  onSelectSource: (id: string) => void;
  settings: StreamSettings;
  onSettingsChange: (settings: StreamSettings) => void;
  isPaired: boolean;
  captureReady: boolean;
  isCasting: boolean;
  audioLevel: number;
  audioActive: boolean;
  onStart: () => void;
  onStop: () => void;
  onRefresh: () => void;
}

export function SourcePicker(props: Props) {
  const screens = props.sources.filter((source) => source.kind === "screen");
  const windows = props.sources.filter((source) => source.kind === "window");
  const [tab, setTab] = useState<"screen" | "window">("screen");
  const [query, setQuery] = useState("");
  const updateAudio = (systemAudio: boolean) => props.onSettingsChange({ ...props.settings, systemAudio });

  const visibleSources = (tab === "screen" ? screens : windows).filter((source) =>
    tab === "screen" || !query.trim() || source.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <section className="panel source-panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">02 · SOURCE</span>
          <h2>What do you want to cast?</h2>
        </div>
        <button className="icon-button" onClick={props.onRefresh} aria-label="Refresh capture previews" title="Refresh live previews">↻</button>
      </div>

      <div className="segmented-control" style={{ marginBottom: 12 }}>
        <button className={tab === "screen" ? "active" : ""} onClick={() => { setTab("screen"); props.onRefresh(); }}>
          Displays ({screens.length})
        </button>
        <button className={tab === "window" ? "active" : ""} onClick={() => { setTab("window"); props.onRefresh(); }}>
          App windows ({windows.length})
        </button>
      </div>

      {tab === "window" && (
        <div className="window-toolbar">
          <input
            className="window-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter open apps (e.g. Chrome, VLC, PowerPoint)…"
            aria-label="Filter open application windows"
          />
          <span className="window-privacy-pill">Private · shares only the chosen app</span>
        </div>
      )}

      {visibleSources.length === 0 ? (
        <div className="empty-device" style={{ marginBottom: 14 }}>
          <span className="empty-radar">▣</span>
          <div>
            <strong>{tab === "screen" ? "No displays found" : "No matching windows"}</strong>
            <span>{tab === "screen" ? "Click refresh to scan your monitors again." : "Try clearing the filter or click refresh to rescan open apps."}</span>
          </div>
        </div>
      ) : (
        <div className="source-grid" role="listbox" aria-label={tab === "screen" ? "Available displays" : "Available application windows"}>
          {visibleSources.map((source) => {
            const selected = source.id === props.selectedSourceId;
            return (
              <button
                key={source.id}
                className={`source-card ${selected ? "selected" : ""}`}
                onClick={() => props.onSelectSource(source.id)}
                role="option"
                aria-selected={selected}
                title={source.name}
              >
                <div className="source-thumb-wrap">
                  {source.thumbnail ? (
                    <img className="source-thumb" src={source.thumbnail} alt={`Preview of ${source.name}`} />
                  ) : (
                    <div className="source-thumb-fallback">Preview unavailable</div>
                  )}
                  {source.kind === "screen" && source.displayIndex && (
                    <span className="source-corner-badge">Display {source.displayIndex}</span>
                  )}
                  {selected && (
                    <span className={`source-state-badge ${props.isCasting ? "is-live" : ""}`}>
                      {props.isCasting ? "● ON TV" : "Selected"}
                    </span>
                  )}
                </div>
                <div className="source-card-meta">
                  {source.appIcon && <img className="source-app-icon" src={source.appIcon} alt="" aria-hidden="true" />}
                  <span className="source-card-title">{source.name}</span>
                </div>
              </button>
            );
          })}
          {tab === "screen" && (
            <button
              className={`source-card ${props.selectedSourceId === TEST_PATTERN_SOURCE_ID ? "selected" : ""}`}
              onClick={() => props.onSelectSource(TEST_PATTERN_SOURCE_ID)}
              role="option"
              aria-selected={props.selectedSourceId === TEST_PATTERN_SOURCE_ID}
              title="Built-in A/V sync & latency test pattern"
            >
              <div className="source-thumb-wrap">
                <div className="source-thumb-fallback" style={{ background: "linear-gradient(135deg, #151a30, #0d101b)", color: "#bfc6ff", fontWeight: 700, fontSize: 11 }}>
                  TEST PATTERN · 1s FLASH + BEEP
                </div>
                <span className="source-corner-badge">Diagnostics</span>
                {props.selectedSourceId === TEST_PATTERN_SOURCE_ID && (
                  <span className={`source-state-badge ${props.isCasting ? "is-live" : ""}`}>
                    {props.isCasting ? "● ON TV" : "Selected"}
                  </span>
                )}
              </div>
              <div className="source-card-meta">
                <span className="source-card-title">Built-in A/V Test Pattern</span>
              </div>
            </button>
          )}
        </div>
      )}

      <div className="audio-toggle-row">
        <div className="audio-icon">♫</div>
        <div className="audio-copy">
          <strong>Send audio to TV only</strong>
          <span>
            {props.isCasting && props.audioActive
              ? "Playing on TV (laptop muted until turned off)"
              : "Mutes laptop speakers while casting audio to the TV"}
          </span>
          {props.isCasting && props.audioActive && (
            <div className="audio-meter" aria-label="Live audio transmission level">
              <div className="audio-meter-fill" style={{ width: `${Math.min(100, Math.round(props.audioLevel * 100))}%` }} />
            </div>
          )}
        </div>
        <label className="switch"><input type="checkbox" checked={props.settings.systemAudio} onChange={(event) => updateAudio(event.target.checked)} /><span className="switch-track" /></label>
      </div>
      {props.settings.systemAudio && !props.isCasting && (
        <div className="audio-note">Transmits Windows system audio over encrypted Opus (128 kbps) alongside video.</div>
      )}
      <button className={`button button-start ${props.isCasting ? "is-casting" : ""}`} onClick={props.isCasting ? props.onStop : props.onStart} disabled={!props.isCasting && (!props.isPaired || !props.selectedSourceId || !props.captureReady)}>
        <span className="start-symbol">{props.isCasting ? "■" : "▶"}</span>
        {props.isCasting ? "Stop casting" : !props.isPaired ? "Connect to a TV first" : !props.captureReady ? "Preparing capture…" : "Start casting"}
      </button>
      <p className="fine-print">{props.isCasting ? "Click any display or app preview above to switch what’s on the TV live without disconnecting." : "Capture availability depends on Windows and the selected app. Protected video may appear black; LanCast does not bypass content protection."}</p>
    </section>
  );
}
