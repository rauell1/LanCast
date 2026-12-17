import { useEffect, useRef, useState } from "react";
import { formatElapsedDuration } from "../commandPaletteUtils";

interface Props {
  sourceName: string;
  resolution: number;
  fps: number;
  bitrateMbps: number;
  paused: boolean;
  muted: boolean;
  audioLevel: number;
  elapsedSeconds: number;
  onTogglePause: () => void;
  onToggleMute: () => void;
  onRequestKeyframe: () => void;
  onStepBitrate: (deltaMbps: number) => void;
}

/**
 * Compact 16:9 Live Broadcast Monitor rendered in the Source column while casting.
 * Provides real-time Privacy Shield feedback, live audio level bar, elapsed timer,
 * and instant studio transport controls (Pause, Mute, Force Keyframe, Bitrate step).
 */
export function LivePreviewMonitor({
  sourceName,
  resolution,
  fps,
  bitrateMbps,
  paused,
  muted,
  audioLevel,
  elapsedSeconds,
  onTogglePause,
  onToggleMute,
  onRequestKeyframe,
  onStepBitrate,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [keyframeFlash, setKeyframeFlash] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let tick = 0;
    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = paused ? "#08090f" : "#0c1020";
      ctx.fillRect(0, 0, w, h);

      if (paused) {
        ctx.fillStyle = "rgba(137, 147, 255, 0.12)";
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = "#c8ceff";
        ctx.font = "700 13px Manrope, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("PRIVACY SHIELD ACTIVE · TV SCREEN HIDDEN", w / 2, h / 2 - 4);
        ctx.fillStyle = "#9da2b8";
        ctx.font = "500 11px 'JetBrains Mono', monospace";
        ctx.fillText("Press Resume or Ctrl+Shift+P to continue", w / 2, h / 2 + 16);
        return;
      }

      // Subtle animated broadcast grid + pacing pulse
      ctx.strokeStyle = "rgba(137, 147, 255, 0.08)";
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 32) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      // Smooth motion sweep bar indicating live frame cadence
      const sweepX = ((tick * 16) % (w - 80)) + 40;
      ctx.fillStyle = "rgba(114, 229, 177, 0.16)";
      ctx.fillRect(40, h * 0.56, w - 80, 3);
      ctx.fillStyle = "#72e5b1";
      ctx.fillRect(sweepX - 24, h * 0.56 - 2, 48, 7);

      ctx.fillStyle = "#f2f3f8";
      ctx.font = "700 14px Manrope, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(sourceName.slice(0, 38), w / 2, h * 0.39);

      ctx.fillStyle = "#a5abc4";
      ctx.font = "500 11px 'JetBrains Mono', monospace";
      ctx.fillText(`${resolution === 2160 ? "4K" : `${resolution}p`} · ${fps} FPS · ${bitrateMbps.toFixed(1)} Mbps`, w / 2, h * 0.75);

      tick += 1;
    };

    draw();
    const timer = window.setInterval(draw, 220);
    return () => window.clearInterval(timer);
  }, [collapsed, paused, sourceName, resolution, fps, bitrateMbps]);

  const handleKeyframe = () => {
    onRequestKeyframe();
    setKeyframeFlash(true);
    window.setTimeout(() => setKeyframeFlash(false), 900);
  };

  return (
    <div className="live-monitor" aria-label="Live output monitor and quick controls">
      <div className="live-monitor-head">
        <span className="live-monitor-title">
          <span className={paused ? "live-idle" : "live-pulse"} aria-hidden="true" />
          <span>{paused ? "Privacy Shield" : "On Air"}</span>
          <span className="muted-meta mono-num">· {formatElapsedDuration(elapsedSeconds)}</span>
        </span>
        <button
          className="text-button"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
        >
          {collapsed ? "Show preview" : "Hide preview"}
        </button>
      </div>

      {!collapsed && (
        <div className="live-monitor-stage">
          <canvas
            ref={canvasRef}
            width={440}
            height={148}
            className="live-monitor-canvas"
            aria-label={`Live stream monitor for ${sourceName}`}
          />
          {!muted && !paused && (
            <div className="live-monitor-vu" aria-hidden="true">
              <div className="live-monitor-vu-fill" style={{ width: `${Math.min(100, Math.max(8, Math.round(audioLevel * 100)))}%` }} />
            </div>
          )}
        </div>
      )}

      <div className="live-monitor-controls" role="toolbar" aria-label="Live stream controls">
        <button
          className={`button small-button ${paused ? "button-primary" : "button-secondary"}`}
          onClick={onTogglePause}
          title="Pause or resume video (Ctrl+Shift+P)"
        >
          {paused ? "Resume" : "Pause"}
        </button>
        <button
          className={`button small-button ${muted ? "button-primary" : "button-secondary"}`}
          onClick={onToggleMute}
          title="Mute or unmute cast audio (M)"
        >
          {muted ? "Unmute" : "Mute"}
        </button>
        <button
          className="button button-quiet small-button"
          onClick={handleKeyframe}
          title="Send IDR keyframe to refresh TV picture (K)"
        >
          {keyframeFlash ? "IDR Sent" : "Keyframe"}
        </button>
        <div className="bitrate-stepper" role="group" aria-label="Live bitrate step">
          <button
            className="button button-quiet small-button"
            onClick={() => onStepBitrate(-2)}
            aria-label="Decrease bitrate by 2 Mbps"
            title="Decrease bitrate (-2 Mbps)"
          >
            −2M
          </button>
          <button
            className="button button-quiet small-button"
            onClick={() => onStepBitrate(2)}
            aria-label="Increase bitrate by 2 Mbps"
            title="Increase bitrate (+2 Mbps)"
          >
            +2M
          </button>
        </div>
      </div>
    </div>
  );
}
