import { audioRoutingLabel, transportLabel } from "../app/statusLabels";
import { formatElapsedDuration } from "../commandPaletteUtils";
import type { CastStatus, StreamSettings } from "../types";
import { TelemetryChart, type TelemetryPoint } from "./TelemetryChart";

export interface NetworkAdvice {
  label: string;
  summary: string;
  patch: Partial<StreamSettings>;
}

interface Props {
  status: CastStatus;
  settings: StreamSettings;
  casting: boolean;
  paused: boolean;
  elapsedSeconds: number;
  activeCodec: string | null;
  activeAudioCodec: string | null;
  activePipeline: string | null;
  liveBitrate: number | null;
  hidEvents: string[];
  telemetry: TelemetryPoint[];
  testingNetwork: boolean;
  networkAdvice: NetworkAdvice | null;
  onTestHidEvent: () => void;
  onRunNetworkTest: () => void;
  onApplyNetworkAdvice: (advice: NetworkAdvice) => void;
  onExportLog: () => void;
  onCopyDiagnostics: () => void;
  onResetStats: () => void;
  onTogglePause: () => void;
}

export function LiveStatusPanel(props: Props) {
  const { status, settings, casting, paused, networkAdvice } = props;
  return (
    <div className="live-status panel">
      <div className="live-status-head">
        <span className="live-label">
          <span className={casting ? "live-pulse" : "live-idle"} />
          {casting ? (paused ? "PAUSED" : "LIVE STREAM") : "SESSION STATUS"}
        </span>
        <span className="muted-meta mono-num">{casting ? formatElapsedDuration(props.elapsedSeconds) : "PROTOCOL V3"}</span>
      </div>
      <div className="status-message">{status.message}</div>
      <div className="stat-row">
        <span>Estimated one-way (RTT / 2)</span>
        <strong className="mono-num">{status.latencyMs === null ? "n/a" : `${status.latencyMs.toFixed(1)} ms`}</strong>
      </div>
      <div className="stat-row">
        <span>Transport</span>
        <strong className="mono-num">{transportLabel(status, settings.transport)}</strong>
      </div>
      {casting && (
        <div className="stat-row">
          <span>Video codec</span>
          <strong>{props.activeCodec ?? "n/a"}</strong>
        </div>
      )}
      {casting && (
        <div className="stat-row">
          <span>Audio</span>
          <strong>
            {props.activeAudioCodec ?? "n/a"} · {audioRoutingLabel(settings.audioRouting)}
          </strong>
        </div>
      )}
      {casting && (
        <div className="stat-row">
          <span>Capture</span>
          <strong>{props.activePipeline ?? "n/a"}</strong>
        </div>
      )}
      {casting && (
        <div className="stat-row">
          <span>{settings.adaptive ? "Live bitrate (adaptive)" : "Live bitrate"}</span>
          <strong className="mono-num">{props.liveBitrate === null ? "n/a" : `${props.liveBitrate.toFixed(1)} Mbps`}</strong>
        </div>
      )}
      {status.paired && (
        <div className="stat-row">
          <span>Link</span>
          <strong>{status.trusted ? "Encrypted · trusted TV" : "Encrypted"}</strong>
        </div>
      )}
      {settings.allowRemoteInput && (
        <div className="hid-monitor" aria-label="Remote input preview">
          <div className="subheading" style={{ marginBottom: 4 }}>
            <span>Remote input preview (not applied to this PC)</span>
            <button className="text-button" onClick={props.onTestHidEvent}>
              Test event
            </button>
          </div>
          <div className="hid-feed-list">
            {props.hidEvents.length === 0 ? (
              <span className="muted">Waiting for gamepad, keyboard, or mouse packets from TV…</span>
            ) : (
              props.hidEvents.map((entry, idx) => <div key={`${idx}-${entry}`}>{entry}</div>)
            )}
          </div>
        </div>
      )}
      {status.paired && (
        <div className="button-row" style={{ marginTop: 10 }}>
          <button className="button button-quiet small-button" onClick={props.onRunNetworkTest} disabled={props.testingNetwork}>
            {props.testingNetwork ? "Testing network…" : "Test my network"}
          </button>
        </div>
      )}
      {networkAdvice && (
        <div
          className="warning-inline"
          style={{ marginTop: 8, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
        >
          <span>{networkAdvice.summary}</span>
          <button className="button button-primary small-button" onClick={() => props.onApplyNetworkAdvice(networkAdvice)}>
            {networkAdvice.label}
          </button>
        </div>
      )}
      {casting && (
        <TelemetryChart
          points={props.telemetry.slice(-30)}
          backPressure={status.backPressure}
          onExportLog={props.onExportLog}
          onCopyDiagnostics={props.onCopyDiagnostics}
          onResetStats={props.onResetStats}
        />
      )}
      {casting && (
        <div className="button-row" style={{ marginTop: 10 }}>
          <button className="button button-secondary" onClick={props.onTogglePause}>
            {paused ? "Resume (Ctrl+Shift+P)" : "Pause (Ctrl+Shift+P)"}
          </button>
        </div>
      )}
      {paused && <div className="warning-inline">Stream is paused. Resume here, press Ctrl+Shift+P, or press play on the TV remote.</div>}
      {status.reconnecting && (
        <div className="warning-inline">The connection dropped. LanCast keeps capturing and will resume as soon as the TV is back.</div>
      )}
      {status.backPressure && <div className="warning-inline">Network is congested; some frames are being dropped to limit delay.</div>}
    </div>
  );
}
