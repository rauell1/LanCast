export interface TestPatternHandle {
  stream: MediaStream;
  stop: () => void;
}

/**
 * Generates a deterministic A/V test pattern MediaStream for measuring glass-to-glass latency,
 * frame continuity (dropped/repeated frames), and lip sync (1-second flash + 1 kHz click beep).
 */
export function createTestPatternStream(
  width: number,
  height: number,
  fps: number,
  includeAudio: boolean,
): TestPatternHandle {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas 2D context is unavailable for the test pattern.");

  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  if (includeAudio) {
    try {
      audioCtx = new AudioContext({ sampleRate: 48_000 });
      audioDest = audioCtx.createMediaStreamDestination();
      void audioCtx.resume();
    } catch {
      audioCtx = null;
      audioDest = null;
    }
  }

  const triggerClick = () => {
    if (!audioCtx || !audioDest || audioCtx.state === "closed") return;
    try {
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1_000, now);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
      osc.connect(gain);
      gain.connect(audioDest);
      osc.start(now);
      osc.stop(now + 0.045);
    } catch { /* Ignore closed audio context */ }
  };

  let frameIndex = 0;
  let lastSecond = -1;
  const startedAt = performance.now();

  const drawFrame = () => {
    const elapsedMs = performance.now() - startedAt;
    const currentSecond = Math.floor(elapsedMs / 1_000);
    const isFlash = currentSecond !== lastSecond;
    if (isFlash) {
      lastSecond = currentSecond;
      triggerClick();
    }

    // Background
    ctx.fillStyle = isFlash ? "#242a4a" : "#0b0d14";
    ctx.fillRect(0, 0, width, height);

    // Subtle grid for sharpness / compression inspection
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    const step = Math.max(40, Math.round(height / 12));
    for (let x = 0; x < width; x += step) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    }
    for (let y = 0; y < height; y += step) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }

    // Smooth sweeping vertical bar (1 full sweep per second)
    const phase = (elapsedMs % 1_000) / 1_000;
    const barX = Math.round(phase * width);
    const barW = Math.max(12, Math.round(width * 0.015));
    ctx.fillStyle = isFlash ? "#72e5b1" : "#6d7cff";
    ctx.fillRect(barX - barW / 2, 0, barW, height);

    // Flash marker box in top-right
    if (isFlash) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(width - 140, 28, 112, 112);
      ctx.fillStyle = "#0b0d14";
      ctx.font = "bold 22px monospace";
      ctx.fillText("BEEP", width - 114, 92);
    }

    // Frame counter + timestamp + fine text readability block
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold ${Math.max(36, Math.round(height * 0.075))}px monospace`;
    ctx.fillText(`FRAME #${String(frameIndex).padStart(6, "0")}`, 48, Math.round(height * 0.24));

    ctx.fillStyle = "#bfc6ff";
    ctx.font = `bold ${Math.max(24, Math.round(height * 0.045))}px monospace`;
    ctx.fillText(`T+${(elapsedMs / 1_000).toFixed(3)}s   ${width}x${height} @ ${fps} FPS`, 48, Math.round(height * 0.34));

    // Crisp text block for VMAF / sharpness inspection
    ctx.fillStyle = "#d9dce8";
    ctx.font = "16px 'Segoe UI', sans-serif";
    ctx.fillText("LanCast Phase 0 Test Pattern: 1s flash + 1 kHz click for lip-sync & latency measurement.", 48, height - 68);
    ctx.font = "13px monospace";
    ctx.fillStyle = "#9ca5ff";
    ctx.fillText("0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz !@#$%^&*()_+-=[]{}|;:',.<>/?", 48, height - 42);

    frameIndex += 1;
  };

  drawFrame();
  const intervalMs = Math.max(4, Math.round(1_000 / fps));
  const timer = window.setInterval(drawFrame, intervalMs);

  const canvasStream = canvas.captureStream(fps);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (audioDest) {
    for (const track of audioDest.stream.getAudioTracks()) tracks.push(track);
  }
  const combined = new MediaStream(tracks);

  return {
    stream: combined,
    stop: () => {
      window.clearInterval(timer);
      combined.getTracks().forEach((track) => track.stop());
      if (audioCtx && audioCtx.state !== "closed") void audioCtx.close().catch(() => undefined);
    },
  };
}
