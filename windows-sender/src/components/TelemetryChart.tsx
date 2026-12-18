import { useState, type MouseEvent } from "react";

export interface TelemetryPoint {
  tsMs: number;
  bitrateMbps: number;
  latencyMs: number | null;
  fps: number;
  captureFps: number;
  encodeMs: number;
  encoderQueue: number;
  socketQueueMs: number;
  audioPacketsPerSec: number;
  dropped: number;
  droppedByEncoderQueue: number;
  droppedByPendingIpc: number;
  droppedByBackPressure: number;
}

interface Props {
  points: TelemetryPoint[];
  backPressure: boolean;
  onExportLog?: () => void;
  onCopyDiagnostics?: () => void;
  onResetStats?: () => void;
}

function buildPolyline(values: number[], width: number, height: number, maxVal: number): string {
  if (values.length < 2) return "";
  const safeMax = Math.max(maxVal, 1);
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - Math.min(1, Math.max(0, v / safeMax)) * (height - 6) - 3;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function getPointCoords(values: number[], index: number, width: number, height: number, maxVal: number) {
  const safeMax = Math.max(maxVal, 1);
  const clampedIdx = Math.max(0, Math.min(values.length - 1, index));
  const x = values.length > 1 ? (clampedIdx / (values.length - 1)) * width : width / 2;
  const val = values[clampedIdx] ?? 0;
  const y = height - Math.min(1, Math.max(0, val / safeMax)) * (height - 6) - 3;
  return { x, y };
}

export function TelemetryChart({ points, backPressure, onExportLog, onCopyDiagnostics, onResetStats }: Props) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  if (points.length === 0) return null;

  const activeIdx = hoverIndex !== null && hoverIndex < points.length ? hoverIndex : points.length - 1;
  const active = points[activeIdx];
  const isInspecting = hoverIndex !== null && hoverIndex < points.length;

  const bitrates = points.map((p) => p.bitrateMbps);
  const latencies = points.map((p) => p.latencyMs ?? 0);
  const totalDropped = points.reduce((sum, p) => sum + p.dropped, 0);
  const dropEnc = points.reduce((sum, p) => sum + p.droppedByEncoderQueue, 0);
  const dropIpc = points.reduce((sum, p) => sum + p.droppedByPendingIpc, 0);
  const dropNet = points.reduce((sum, p) => sum + p.droppedByBackPressure, 0);
  const maxBitrate = Math.max(5, ...bitrates);
  const maxLatency = Math.max(20, ...latencies);

  const health = backPressure || active.dropped > 2 || (active.latencyMs ?? 0) > 60
    ? { label: "Congested", className: "is-bad" }
    : (active.latencyMs ?? 0) > 25 || totalDropped > 3
      ? { label: "Fair", className: "is-warn" }
      : { label: "Excellent", className: "is-good" };

  const handleScrub = (event: MouseEvent<SVGSVGElement>) => {
    if (points.length < 2) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    setHoverIndex(Math.round(ratio * (points.length - 1)));
  };

  const brMarker = getPointCoords(bitrates, activeIdx, 120, 34, maxBitrate);
  const latMarker = getPointCoords(latencies, activeIdx, 120, 34, maxLatency);
  const secondsAgo = Math.max(0, points.length - 1 - activeIdx);

  return (
    <div className="telemetry-wrap">
      <div className="telemetry-head">
        <span className="telemetry-title">
          Sender Stats {isInspecting ? `· −${secondsAgo}s` : ""}
        </span>
        <span className={`telemetry-health mono-num ${health.className}`}>
          {health.label} · {active.fps}/{active.captureFps} FPS
        </span>
      </div>

      <div className="telemetry-charts">
        <div className="telemetry-card">
          <div className="telemetry-card-head">
            <span>Bitrate</span>
            <strong className="mono-num">{active.bitrateMbps.toFixed(1)} Mbps</strong>
          </div>
          <svg
            viewBox="0 0 120 34"
            className="telemetry-svg"
            aria-label="Bitrate history — hover to inspect samples"
            onMouseMove={handleScrub}
            onMouseLeave={() => setHoverIndex(null)}
          >
            <polyline fill="none" stroke="#7c8cff" strokeWidth="2" strokeLinejoin="round" points={buildPolyline(bitrates, 120, 34, maxBitrate)} />
            {isInspecting && (
              <>
                <line x1={brMarker.x} y1={0} x2={brMarker.x} y2={34} stroke="rgba(255,255,255,0.28)" strokeWidth="1" strokeDasharray="2 2" />
                <circle cx={brMarker.x} cy={brMarker.y} r="3" fill="#c7cdff" />
              </>
            )}
          </svg>
        </div>

        <div className="telemetry-card">
          <div className="telemetry-card-head">
            <span>Latency</span>
            <strong className="mono-num is-green">
              {active.latencyMs === null ? "n/a" : `${active.latencyMs.toFixed(1)} ms`}
            </strong>
          </div>
          <svg
            viewBox="0 0 120 34"
            className="telemetry-svg"
            aria-label="Latency history — hover to inspect samples"
            onMouseMove={handleScrub}
            onMouseLeave={() => setHoverIndex(null)}
          >
            <polyline fill="none" stroke="#5be39d" strokeWidth="2" strokeLinejoin="round" points={buildPolyline(latencies, 120, 34, maxLatency)} />
            {isInspecting && (
              <>
                <line x1={latMarker.x} y1={0} x2={latMarker.x} y2={34} stroke="rgba(255,255,255,0.28)" strokeWidth="1" strokeDasharray="2 2" />
                <circle cx={latMarker.x} cy={latMarker.y} r="3" fill="#8df0be" />
              </>
            )}
          </svg>
        </div>
      </div>

      <div className="telemetry-meta-grid mono-num">
        <span>Encode: <strong>{active.encodeMs.toFixed(1)} ms</strong></span>
        <span>Queue: <strong>{active.encoderQueue}</strong></span>
        <span>Socket: <strong>{active.socketQueueMs.toFixed(0)} ms</strong></span>
        <span>Audio: <strong>{active.audioPacketsPerSec} pkt/s</strong></span>
        <span className="telemetry-drops">
          Drops (30s): <strong className={totalDropped > 0 ? "is-warn" : "is-green"}>{totalDropped}</strong> (enc {dropEnc} / ipc {dropIpc} / net {dropNet})
        </span>
      </div>

      {(onExportLog || onCopyDiagnostics || onResetStats) && (
        <div className="button-row" style={{ marginTop: 8 }}>
          {onCopyDiagnostics && (
            <button className="button button-quiet small-button" onClick={onCopyDiagnostics}>
              Copy diagnostics
            </button>
          )}
          {onExportLog && (
            <button className="button button-quiet small-button" onClick={onExportLog}>
              Export log (JSON)
            </button>
          )}
          {onResetStats && (
            <button className="button button-quiet small-button" onClick={onResetStats}>
              Reset stats
            </button>
          )}
        </div>
      )}
    </div>
  );
}
