import { useState } from "react";
import { LivePreviewMonitor } from "./LivePreviewMonitor";
import {
  TEST_PATTERN_SOURCE_ID,
  type AudioRoutingMode,
  type CaptureSource,
  type StreamSettings,
  type VirtualDisplayState,
} from "../types";

interface Props {
  sources: CaptureSource[];
  selectedSourceId: string;
  onSelectSource: (id: string) => void;
  settings: StreamSettings;
  onSettingsChange: (settings: StreamSettings) => void;
  virtualDisplay: VirtualDisplayState;
  onToggleVirtualDisplay: (enabled: boolean) => void;
  isPaired: boolean;
  captureReady: boolean;
  isCasting: boolean;
  paused: boolean;
  liveBitrate: number | null;
  elapsedSeconds: number;
  audioLevel: number;
  audioActive: boolean;
  onStart: () => void;
  onStop: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onRequestKeyframe: () => void;
  onStepBitrate: (deltaMbps: number) => void;
  onRefresh: () => void;
}

const audioModes: Array<{ value: AudioRoutingMode; label: string }> = [
  { value: "system", label: "System (TV only)" },
  { value: "app-only", label: "Selected app only" },
  { value: "off", label: "Audio off" },
];

export function SourcePicker(props: Props) {
  const screens = props.sources.filter((source) => source.kind === "screen");
  const windows = props.sources.filter((source) => source.kind === "window");
  const [tab, setTab] = useState<"screen" | "window">("screen");
  const [query, setQuery] = useState("");

  const audioRouting: AudioRoutingMode = props.settings.audioRouting ?? (props.settings.systemAudio ? "system" : "off");
  const setAudioRouting = (mode: AudioRoutingMode) => {
    props.onSettingsChange({
      ...props.settings,
      audioRouting: mode,
      systemAudio: mode !== "off",
    });
  };

  const visibleSources = (tab === "screen" ? screens : windows).filter((source) =>
    tab === "screen" || !query.trim() || source.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const activeSourceName =
    props.selectedSourceId === TEST_PATTERN_SOURCE_ID
      ? "Built-in A/V Test Pattern"
      : props.sources.find((s) => s.id === props.selectedSourceId)?.name ?? "Active Display";

  return (
    <section className="panel source-panel">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">02. Source &amp; Audio</span>
          <h2>What do you want to cast?</h2>
        </div>
        <button className="button button-quiet small-button" onClick={props.onRefresh} aria-label="Refresh capture previews">
          Refresh
        </button>
      </div>

      {props.isCasting && (
        <LivePreviewMonitor
          sourceName={activeSourceName}
          resolution={props.settings.resolution}
          fps={props.settings.fps}
          bitrateMbps={props.liveBitrate ?? props.settings.bitrateMbps}
          paused={props.paused}
          muted={audioRouting === "off"}
          audioLevel={props.audioLevel}
          elapsedSeconds={props.elapsedSeconds}
          onTogglePause={props.onTogglePause}
          onToggleMute={props.onToggleMute}
          onRequestKeyframe={props.onRequestKeyframe}
          onStepBitrate={props.onStepBitrate}
        />
      )}

      <div className="segmented-control" style={{ marginBottom: 12 }}>
        <button className={tab === "screen" ? "active" : ""} onClick={() => { setTab("screen"); props.onRefresh(); }}>
          Displays ({screens.length})
        </button>
        <button className={tab === "window" ? "active" : ""} onClick={() => { setTab("window"); props.onRefresh(); }}>
          App windows ({windows.length})
        </button>
      </div>

      {tab === "screen" && (
        <label className={`toggle-row virtual-display-card ${props.virtualDisplay.enabled ? "is-active" : ""}`}>
          <div className="toggle-copy">
            <strong>Extend TV as 2nd wireless monitor</strong>
            <span>
              {props.virtualDisplay.enabled
                ? `Active · ${props.virtualDisplay.width}×${props.virtualDisplay.height} @ ${props.virtualDisplay.refreshHz} Hz virtual display`
                : "Create a virtual monitor so you can drag windows to your TV"}
            </span>
          </div>
          <span className="switch">
            <input
              type="checkbox"
              checked={props.virtualDisplay.enabled}
              onChange={(event) => props.onToggleVirtualDisplay(event.target.checked)}
              aria-label="Extend TV as 2nd wireless monitor"
            />
            <span className="switch-track" />
          </span>
        </label>
      )}

      {tab === "window" && (
        <div className="window-toolbar">
          <input
            className="window-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter open apps (Chrome, VLC, PowerPoint)…"
            aria-label="Filter open application windows"
          />
          <span className="muted-meta">Private · chosen app only</span>
        </div>
      )}

      {visibleSources.length === 0 ? (
        <div className="empty-device" style={{ marginBottom: 14 }}>
          <div>
            <strong>{tab === "screen" ? "No displays found" : "No matching windows"}</strong>
            <span>{tab === "screen" ? "Click Refresh to scan your monitors again." : "Clear the filter or click Refresh to rescan open apps."}</span>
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
                    <img className="source-thumb" src={source.thumbnail} alt={`Preview of ${source.name}`} referrerPolicy="no-referrer" />
                  ) : (
                    <div className="source-thumb-fallback">Preview unavailable</div>
                  )}
                  <div className="source-scrim" aria-hidden="true" />
                  <span className="source-label-overlay">
                    {source.isVirtualDisplay
                      ? "Virtual 2nd Monitor"
                      : source.kind === "screen" && source.displayIndex
                        ? `Display ${source.displayIndex}`
                        : "Window"}
                  </span>
                  {selected && (
                    <span className={`source-state-tag ${props.isCasting ? "is-live" : ""}`}>
                      {props.isCasting ? "On TV" : "Selected"}
                    </span>
                  )}
                </div>
                <div className="source-card-meta">
                  {source.appIcon && <img className="source-app-icon" src={source.appIcon} alt="" aria-hidden="true" referrerPolicy="no-referrer" />}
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
                <div className="source-thumb-fallback pattern-thumb">
                  TEST PATTERN · 1s FLASH + BEEP
                </div>
                <div className="source-scrim" aria-hidden="true" />
                <span className="source-label-overlay">Diagnostics</span>
                {props.selectedSourceId === TEST_PATTERN_SOURCE_ID && (
                  <span className={`source-state-tag ${props.isCasting ? "is-live" : ""}`}>
                    {props.isCasting ? "On TV" : "Selected"}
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

      <div className="audio-routing-card">
        <div className="subheading" style={{ marginBottom: 6 }}>
          <span>Audio routing</span>
          <span className="muted-meta">
            {audioRouting === "app-only"
              ? "Process Loopback"
              : audioRouting === "system"
                ? "TV only"
                : "Muted"}
          </span>
        </div>
        <div className="segmented-control" role="group" aria-label="Audio routing mode">
          {audioModes.map((mode) => (
            <button
              key={mode.value}
              className={audioRouting === mode.value ? "active" : ""}
              onClick={() => setAudioRouting(mode.value)}
            >
              {mode.label}
            </button>
          ))}
        </div>
        <div className="audio-caption">
          {audioRouting === "app-only"
            ? "Casts only the chosen app’s audio so system notifications stay private."
            : audioRouting === "system"
              ? props.isCasting && props.audioActive
                ? "Playing on TV (laptop speakers muted)."
                : "Sends Windows system audio to TV while muting local speakers."
              : "Video only · audio stays on your PC."}
        </div>
        {props.isCasting && props.audioActive && (
          <div className="audio-meter" style={{ marginTop: 8 }} aria-label="Live audio transmission level">
            <div className="audio-meter-fill" style={{ width: `${Math.min(100, Math.round(props.audioLevel * 100))}%` }} />
          </div>
        )}
      </div>

      <button className={`button button-start ${props.isCasting ? "is-casting" : ""}`} onClick={props.isCasting ? props.onStop : props.onStart} disabled={!props.isCasting && (!props.isPaired || !props.selectedSourceId || !props.captureReady)}>
        <span className="start-symbol">{props.isCasting ? "■" : "▶"}</span>
        {props.isCasting ? "Stop casting" : !props.isPaired ? "Connect to a TV first" : !props.captureReady ? "Preparing capture…" : "Start casting"}
      </button>
      <p className="fine-print">{props.isCasting ? "Click any display or app preview above to switch live without disconnecting." : "Protected DRM/HDCP video may appear black; open Help & DRM in the top bar for details."}</p>
    </section>
  );
}
