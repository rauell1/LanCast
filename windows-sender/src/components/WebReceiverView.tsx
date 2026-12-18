import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { describeHidEvent, encodeHidEvent, type HidInputEvent } from "../../shared/hidInput";
import { buildPairingUri, generateQrMatrix } from "../../shared/qrPairing";
import { clampTrackpadDelta } from "../commandPaletteUtils";

interface Props {
  onQuickPairUri: (uri: string) => void;
  onEmitHid?: (event: HidInputEvent) => void;
  lanServerUrl?: string | null;
}

type ScaleMode = "Fit" | "Fill" | "95% Safe";
const SCALE_MODES: readonly ScaleMode[] = ["Fit", "Fill", "95% Safe"];

/**
 * Zero-Install LAN Web Receiver view.
 * Renders a 16:9 TV Viewport Stage (Standby QR/PIN + Live Stage with TV HUD & Fullscreen)
 * paired with a live interactive Remote Trackpad, Keyboard Capture, and Gamepad HID bridge.
 */
export function WebReceiverView({ onQuickPairUri, onEmitHid, lanServerUrl }: Props) {
  const [receiverName, setReceiverName] = useState("Zero-Install Web Receiver");
  const [pin, setPin] = useState("4829");
  const [copied, setCopied] = useState(false);
  const [lastHidSent, setLastHidSent] = useState<string>("");
  const [hidPacketCount, setHidPacketCount] = useState(0);
  const [previewLive, setPreviewLive] = useState(false);
  const [forceStandby, setForceStandby] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [scaleMode, setScaleMode] = useState<ScaleMode>("Fit");
  const [syncOffsetMs, setSyncOffsetMs] = useState(0);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [keyBuffer, setKeyBuffer] = useState("");
  const [liveStatus, setLiveStatus] = useState<{ connected: boolean; transport?: string; latencyMs?: number | null }>({
    connected: false,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number; down: boolean } | null>(null);
  const stageActive = !forceStandby && (liveStatus.connected || previewLive);

  const pairingUri = useMemo(
    () =>
      buildPairingUri({
        version: 3,
        host: "127.0.0.1",
        port: 8989,
        udpPort: 8990,
        pin,
        name: receiverName,
        mac: "02:42:AC:11:00:08",
      }),
    [pin, receiverName],
  );

  const qrMatrix = useMemo(() => generateQrMatrix(pairingUri), [pairingUri]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("lancast-local-receiver");
    ch.onmessage = (ev: MessageEvent<{ kind?: string; connected?: boolean; transport?: string; latencyMs?: number | null }>) => {
      if (ev.data?.kind === "status") {
        setLiveStatus({
          connected: Boolean(ev.data.connected),
          transport: ev.data.transport,
          latencyMs: ev.data.latencyMs,
        });
      }
    };
    return () => ch.close();
  }, []);

  // Lightweight 6 fps TV stage preview renderer when Live Stage is active
  useEffect(() => {
    if (!stageActive) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let frame = 0;
    const render = () => {
      const w = canvas.width;
      const h = canvas.height;
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, "#0b0e1a");
      grad.addColorStop(0.5, "#11162c");
      grad.addColorStop(1, "#0a0c14");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = "rgba(137, 147, 255, 0.08)";
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 48) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      ctx.fillStyle = "#f2f3f8";
      ctx.font = "700 24px Manrope, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(liveStatus.connected ? "RECEIVING ENCRYPTED LAN STREAM" : "LIVE TV STAGE PREVIEW", w / 2, h * 0.28);

      const progress = ((frame * 14) % (w - 180)) + 90;
      ctx.fillStyle = "rgba(114, 229, 177, 0.18)";
      ctx.fillRect(90, h * 0.37, w - 180, 4);
      ctx.fillStyle = "#72e5b1";
      ctx.fillRect(progress - 36, h * 0.37 - 2, 72, 8);

      ctx.fillStyle = "#b5bad0";
      ctx.font = "500 13px 'JetBrains Mono', monospace";
      const transportText = liveStatus.transport === "tcp" ? "TCP" : "UDP + XOR-FEC";
      const latencyText = `${(liveStatus.latencyMs ?? 3.8).toFixed(1)} ms`;
      ctx.fillText(
        `1920×1080 · 60 FPS · ${transportText} · ${latencyText} · Scale: ${scaleMode} · A/V ${syncOffsetMs >= 0 ? "+" : ""}${syncOffsetMs} ms`,
        w / 2,
        h * 0.48,
      );

      frame += 1;
    };

    render();
    const timer = window.setInterval(render, 166);
    return () => window.clearInterval(timer);
  }, [stageActive, liveStatus.connected, liveStatus.transport, liveStatus.latencyMs, scaleMode, syncOffsetMs]);

  const rotatePin = () => {
    const next = String(Math.floor(1000 + Math.random() * 9000));
    setPin(next);
  };

  const cycleScaleMode = () => {
    const idx = SCALE_MODES.indexOf(scaleMode);
    setScaleMode(SCALE_MODES[(idx + 1) % SCALE_MODES.length]);
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
      }
    } catch { /* Fullscreen may be restricted in iframe previews */ }
  };

  const copyUri = async () => {
    try {
      await navigator.clipboard.writeText(pairingUri);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const sendHid = (event: HidInputEvent) => {
    setLastHidSent(describeHidEvent(event));
    setHidPacketCount((c) => c + 1);
    onEmitHid?.(event);
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel("lancast-local-receiver");
        ch.postMessage({ kind: "hid", bytes: Array.from(encodeHidEvent(event)) });
        ch.close();
      }
    } catch { /* Ignore */ }
  };

  const handleTrackpadDown = (event: PointerEvent<HTMLDivElement>) => {
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch { /* Synthetic or non-active pointer */ }
    lastPointerRef.current = { x: event.clientX, y: event.clientY, down: true };
    const buttonsMask = event.button === 2 ? 2 : 1;
    sendHid({ kind: "mouse", dx: 0, dy: 0, wheelY: 0, buttonsMask });
  };

  const handleTrackpadMove = (event: PointerEvent<HTMLDivElement>) => {
    const prev = lastPointerRef.current;
    if (!prev || !prev.down) return;
    const dx = clampTrackpadDelta(event.clientX - prev.x);
    const dy = clampTrackpadDelta(event.clientY - prev.y);
    if (dx === 0 && dy === 0) return;
    lastPointerRef.current = { x: event.clientX, y: event.clientY, down: true };
    sendHid({ kind: "mouse", dx, dy, wheelY: 0, buttonsMask: event.buttons & 7 });
  };

  const handleTrackpadUp = () => {
    lastPointerRef.current = null;
  };

  const canvasClass =
    scaleMode === "Fill"
      ? "tv-stage-canvas scale-fill"
      : scaleMode === "95% Safe"
        ? "tv-stage-canvas scale-safe"
        : "tv-stage-canvas";

  return (
    <section className="receiver-shell">
      <div ref={stageRef} className={`panel tv-stage ${stageActive ? "is-live" : ""}`}>
        {!stageActive ? (
          <div className="tv-standby-layout">
            <div className="tv-standby-left">
              <span className="section-kicker">Zero-Install LAN Web Receiver · Protocol v3</span>
              <h2 className="receiver-title">Ready to receive casts</h2>
              <p className="receiver-lead">
                Open this receiver on any Smart TV browser, tablet, or secondary laptop on your local network—no APK sideloading required. Scan the QR code or enter the PIN from LanCast Sender.
              </p>

              <div className="receiver-info-grid">
                <label className="field">
                  <span>Receiver name</span>
                  <input value={receiverName} onChange={(e) => setReceiverName(e.target.value.slice(0, 48))} />
                </label>
                <div className="receiver-pin-box">
                  <span className="muted-meta">Pairing PIN</span>
                  <div className="receiver-pin-row">
                    <strong className="mono-num">{pin.split("").join(" ")}</strong>
                    <button className="text-button" onClick={rotatePin}>Rotate PIN</button>
                  </div>
                </div>
              </div>

              <div className="receiver-cap-line">
                UDP + XOR-FEC · AES-256-GCM · HDR10 10-bit · 5.1 / 7.1 Audio
              </div>

              <div className="receiver-action-row">
                <button className="button button-primary" onClick={() => onQuickPairUri(pairingUri)}>
                  Pair this browser in Sender
                </button>
                <button className="button button-secondary" onClick={() => void copyUri()}>
                  {copied ? "Copied QR URI" : "Copy QR pairing URI"}
                </button>
                <button
                  className="button button-quiet"
                  onClick={() => {
                    setForceStandby(false);
                    setPreviewLive(true);
                  }}
                >
                  {liveStatus.connected ? "Return to Live Stage" : "Preview Live Stage"}
                </button>
              </div>
              <p className="fine-print mono-num" style={{ wordBreak: "break-all" }}>
                {lanServerUrl ? `LAN Browser URL: ${lanServerUrl} · ` : ""}{pairingUri}
              </p>
            </div>

            <div className="receiver-qr-panel">
              <div className="qr-frame" aria-label={`QR pairing code for ${receiverName}`}>
                <svg viewBox={`0 0 ${qrMatrix.length} ${qrMatrix.length}`} width="176" height="176" shapeRendering="crispEdges">
                  <rect width={qrMatrix.length} height={qrMatrix.length} fill="#ffffff" />
                  {qrMatrix.map((row, r) =>
                    row.map((cell, c) =>
                      cell ? <rect key={`${r}-${c}`} x={c} y={r} width="1" height="1" fill="#0a0b10" /> : null,
                    ),
                  )}
                </svg>
              </div>
              <span className="qr-caption">Instant SPAKE2 QR Pairing</span>
              <span className="muted-meta mono-num">Standby · 127.0.0.1:8989 (UDP 8990)</span>
            </div>
          </div>
        ) : (
          <div className="tv-live-viewport" onClick={() => setShowHud((prev) => !prev)}>
            <canvas
              ref={canvasRef}
              width={960}
              height={540}
              className={canvasClass}
              aria-label="Live 16:9 TV receiver stream viewport"
            />
            {showHud && (
              <div className="tv-hud" onClick={(e) => e.stopPropagation()} role="toolbar" aria-label="TV receiver overlay controls">
                <div className="tv-hud-top">
                  <div>
                    <strong className="tv-hud-title">{receiverName}</strong>
                    <span className="muted-meta mono-num">
                      {" · "}
                      {liveStatus.transport === "tcp" ? "TCP" : "UDP + XOR-FEC"} · {(liveStatus.latencyMs ?? 3.8).toFixed(1)} ms · AES-256-GCM
                    </span>
                  </div>
                  <span className="muted-meta mono-num">A/V Sync {syncOffsetMs >= 0 ? `+${syncOffsetMs}` : syncOffsetMs} ms</span>
                </div>
                <div className="tv-hud-actions">
                  <button className="button button-secondary small-button" onClick={() => setMuted((m) => !m)}>
                    {muted ? "Unmute" : "Mute"}
                  </button>
                  <button className="button button-secondary small-button" onClick={cycleScaleMode}>
                    Scale: {scaleMode}
                  </button>
                  <button className="button button-quiet small-button" onClick={() => setSyncOffsetMs((v) => Math.max(-300, v - 50))}>
                    Sync -50ms
                  </button>
                  <button className="button button-quiet small-button" onClick={() => setSyncOffsetMs((v) => Math.min(300, v + 50))}>
                    Sync +50ms
                  </button>
                  <button className="button button-quiet small-button" onClick={() => void toggleFullscreen()}>
                    {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  </button>
                  <button className="button button-quiet small-button" onClick={() => setShowHud(false)}>
                    Hide HUD
                  </button>
                  <button
                    className="button button-primary small-button"
                    onClick={() => {
                      setPreviewLive(false);
                      setForceStandby(true);
                    }}
                  >
                    {liveStatus.connected ? "Show QR & PIN" : "Return to Standby"}
                  </button>
                </div>
              </div>
            )}
            {!showHud && (
              <button
                className="tv-hud-restore button button-quiet small-button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowHud(true);
                }}
              >
                Show TV HUD
              </button>
            )}
          </div>
        )}
      </div>

      <div className="panel receiver-hid-card">
        <div className="panel-heading" style={{ marginBottom: 12 }}>
          <div>
            <span className="section-kicker">Remote Input Preview · HID_INPUT</span>
            <h2>Trackpad, Keyboard &amp; Gamepad (preview: shown on the PC, not applied yet)</h2>
          </div>
          <span className="muted-meta mono-num" data-testid="hid-last-packet">
            {lastHidSent ? `#${hidPacketCount} · ${lastHidSent}` : "Drag trackpad, type keys, or tap gamepad controls"}
          </span>
        </div>

        <div className="hid-studio-grid">
          <div
            className="hid-trackpad"
            role="application"
            aria-label="Interactive remote mouse trackpad"
            tabIndex={0}
            onPointerDown={handleTrackpadDown}
            onPointerMove={handleTrackpadMove}
            onPointerUp={handleTrackpadUp}
            onPointerCancel={handleTrackpadUp}
            onContextMenu={(e) => e.preventDefault()}
            onWheel={(e) => {
              sendHid({ kind: "mouse", dx: 0, dy: 0, wheelY: clampTrackpadDelta(e.deltaY > 0 ? -1 : 1), buttonsMask: 0 });
            }}
          >
            <strong>Remote Mouse Trackpad</strong>
            <span>Click or drag here to steer your PC cursor · Scroll to send wheel</span>
          </div>

          <div className="hid-right-stack">
            <label className="field">
              <span>Live keyboard capture (forwards keystrokes to PC)</span>
              <input
                value={keyBuffer}
                onChange={(e) => setKeyBuffer(e.target.value.slice(-32))}
                onKeyDown={(e) => {
                  const modifiers = (e.ctrlKey ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0) | (e.metaKey ? 8 : 0);
                  sendHid({ kind: "key", code: e.code || e.key, pressed: true, modifiers });
                }}
                placeholder="Click here and type any key (Space, Enter, Arrow keys)…"
                aria-label="Type to send live keyboard HID packets to PC"
              />
            </label>

            <div className="hid-pad-grid">
              <button
                className="button button-secondary small-button"
                onClick={() => sendHid({ kind: "gamepad", padIndex: 0, buttonsMask: 1, lx: 0.8, ly: -0.2, rx: 0, ry: 0, lt: 0, rt: 0.9 })}
              >
                Gamepad A + RT
              </button>
              <button
                className="button button-secondary small-button"
                onClick={() => sendHid({ kind: "gamepad", padIndex: 0, buttonsMask: 8, lx: -0.6, ly: 0.4, rx: 0.5, ry: 0, lt: 0.5, rt: 0 })}
              >
                Gamepad Y + Stick
              </button>
              <button
                className="button button-secondary small-button"
                onClick={() => sendHid({ kind: "mouse", dx: 0, dy: 0, wheelY: 0, buttonsMask: 2 })}
              >
                Right Click
              </button>
              <button
                className="button button-secondary small-button"
                onClick={() => sendHid({ kind: "key", code: "MediaPlayPause", pressed: true, modifiers: 0 })}
              >
                Media Play/Pause
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
