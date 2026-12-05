import type { CaptureSource, StreamSettings } from "../types";

interface Props {
  sources: CaptureSource[];
  selectedSourceId: string;
  onSelectSource: (id: string) => void;
  settings: StreamSettings;
  onSettingsChange: (settings: StreamSettings) => void;
  isPaired: boolean;
  captureReady: boolean;
  isCasting: boolean;
  onStart: () => void;
  onStop: () => void;
  onRefresh: () => void;
}

export function SourcePicker(props: Props) {
  const screens = props.sources.filter((source) => source.kind === "screen");
  const windows = props.sources.filter((source) => source.kind === "window");
  const updateAudio = (systemAudio: boolean) => props.onSettingsChange({ ...props.settings, systemAudio });

  return (
    <section className="panel source-panel">
      <div className="panel-heading">
        <div><span className="eyebrow">02 · SOURCE</span><h2>What do you want to cast?</h2></div>
        <button className="icon-button" onClick={props.onRefresh} aria-label="Refresh capture sources" title="Refresh sources">↻</button>
      </div>
      <label className="field source-select"><span>Screen or application window</span>
        <select value={props.selectedSourceId} onChange={(event) => props.onSelectSource(event.target.value)}>
          <option value="">Choose a source…</option>
          {screens.length > 0 && <optgroup label="Displays">{screens.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</optgroup>}
          {windows.length > 0 && <optgroup label="Application windows">{windows.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</optgroup>}
        </select>
      </label>
      <div className="audio-toggle-row">
        <div className="audio-icon">♫</div>
        <div className="audio-copy"><strong>System audio</strong><span>Capture Windows playback when loopback is available</span></div>
        <label className="switch"><input type="checkbox" checked={props.settings.systemAudio} onChange={(event) => updateAudio(event.target.checked)} /><span className="switch-track" /></label>
      </div>
      {props.settings.systemAudio && <div className="audio-note">Windows may not provide loopback audio for every device or application. LanCast will show a warning if no audio track is available.</div>}
      <button className={`button button-start ${props.isCasting ? "is-casting" : ""}`} onClick={props.isCasting ? props.onStop : props.onStart} disabled={!props.isCasting && (!props.isPaired || !props.selectedSourceId || !props.captureReady)}>
        <span className="start-symbol">{props.isCasting ? "■" : "▶"}</span>
        {props.isCasting ? "Stop casting" : !props.isPaired ? "Connect to a TV first" : !props.captureReady ? "Preparing capture…" : "Start casting"}
      </button>
      <p className="fine-print">Capture availability depends on Windows and the selected app. Protected video may appear black; LanCast does not bypass content protection.</p>
    </section>
  );
}
