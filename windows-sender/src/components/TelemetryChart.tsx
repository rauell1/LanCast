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
}

function buildPolyline(values: number[], width: number, height: number, maxVal: number): string {
  if (values.length < 2) return "";
  const safeMax = Math.max(maxVal, 1);
  return values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - Math.min(1, Math.max(0, v / safeMax)) * (height - 4) - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
}

export function TelemetryChart({ points, backPressure, onExportLog }: Props) {
  if (points.length === 0) return null;
  const latest = points[points.length - 1];
  const bitrates = points.map((p) => p.bitrateMbps);
  const latencies = points.map((p) => p.latencyMs ?? 0);
  const totalDropped = points.reduce((sum, p) => sum + p.dropped, 0);
  const dropEnc = points.reduce((sum, p) => sum + p.droppedByEncoderQueue, 0);
  const dropIpc = points.reduce((sum, p) => sum + p.droppedByPendingIpc, 0);
  const dropNet = points.reduce((sum, p) => sum + p.droppedByBackPressure, 0);
  const maxBitrate = Math.max(5, ...bitrates);
  const maxLatency = Math.max(20, ...latencies);

  const health = backPressure || latest.dropped > 2 || (latest.latencyMs ?? 0) > 60
    ? { label: "Congested", color: "#ff7a7a" }
    : (latest.latencyMs ?? 0) > 25 || totalDropped > 3
      ? { label: "Fair", color: "#f6c453" }
      : { label: "Excellent", color: "#5be39d" };

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, fontSize: 11 }}>
        <span style={{ color: "#9da2b5", letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Sender Stats</span>
        <span style={{ color: health.color, fontWeight: 600 }}>● {health.label} · {latest.fps}/{latest.captureFps} FPS</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div style={{ background: "rgba(255,255,255,0.03)", borderRadius: 8, padding: "6px 8px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#9da2b5", marginBottom: 4 }}>
            <span>Bitrate</span>
            <strong style={{ color: "#bfc6ff" }}>{latest.bitrateMbps.toFixed(1)} Mbps</strong>
          </div>
          <svg viewBox="0 0 120 32" style={{ width: "100%", height: 32, display: "block" }} aria-label="Bitrate history">
            <polyline fill="none" stroke="#7c8cff" strokeWidth="2" strokeLinejoin="round" points={buildPolyline(bitrates, 120, 32, maxBitrate)} />
          </svg>
        </div>
        <div style={{ background: "rgba(255,255,255,0.03)", borderRadius: 8, padding: "6px 8px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#9da2b5", marginBottom: 4 }}>
            <span>Latency</span>
            <strong style={{ color: "#5be39d" }}>{latest.latencyMs === null ? "n/a" : `${latest.latencyMs.toFixed(0)} ms`}</strong>
          </div>
          <svg viewBox="0 0 120 32" style={{ width: "100%", height: 32, display: "block" }} aria-label="Latency history">
            <polyline fill="none" stroke="#5be39d" strokeWidth="2" strokeLinejoin="round" points={buildPolyline(latencies, 120, 32, maxLatency)} />
          </svg>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 10px", marginTop: 8, fontSize: 10, color: "#9da2b5" }}>
        <span>Encode time: <strong style={{ color: "#e6e7ef" }}>{latest.encodeMs.toFixed(1)} ms</strong></span>
        <span>Encoder queue: <strong style={{ color: "#e6e7ef" }}>{latest.encoderQueue}</strong></span>
        <span>Socket queue: <strong style={{ color: "#e6e7ef" }}>{latest.socketQueueMs.toFixed(0)} ms</strong></span>
        <span>Audio rate: <strong style={{ color: "#e6e7ef" }}>{latest.audioPacketsPerSec} pkt/s</strong></span>
        <span style={{ gridColumn: "1 / -1" }}>
          Drops (30s): <strong style={{ color: totalDropped > 0 ? "#f6c453" : "#5be39d" }}>{totalDropped}</strong> (enc {dropEnc} / ipc {dropIpc} / net {dropNet})
        </span>
      </div>
      {onExportLog && (
        <div style={{ marginTop: 8 }}>
          <button className="button button-quiet small-button" style={{ width: "100%" }} onClick={onExportLog}>
            Export performance log (JSON)
          </button>
        </div>
      )}
    </div>
  );
}
