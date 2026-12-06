export interface TelemetryPoint {
  bitrateMbps: number;
  latencyMs: number | null;
  fps: number;
  dropped: number;
}

interface Props {
  points: TelemetryPoint[];
  backPressure: boolean;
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

export function TelemetryChart({ points, backPressure }: Props) {
  if (points.length === 0) return null;
  const latest = points[points.length - 1];
  const bitrates = points.map((p) => p.bitrateMbps);
  const latencies = points.map((p) => p.latencyMs ?? 0);
  const totalDropped = points.reduce((sum, p) => sum + p.dropped, 0);
  const maxBitrate = Math.max(5, ...bitrates);
  const maxLatency = Math.max(20, ...latencies);

  const health = backPressure || latest.dropped > 2 || (latest.latencyMs ?? 0) > 60
    ? { label: "Congested", color: "#ff7a7a" }
    : (latest.latencyMs ?? 0) > 25 || totalDropped > 3
      ? { label: "Fair", color: "#f6c453" }
      : { label: "Excellent", color: "#5be39d" };

  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, fontSize: 12 }}>
        <span style={{ color: "#9da2b5", letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600 }}>Live Telemetry</span>
        <span style={{ color: health.color, fontWeight: 600 }}>● {health.label} · {latest.fps} FPS · {totalDropped} dropped</span>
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
    </div>
  );
}
