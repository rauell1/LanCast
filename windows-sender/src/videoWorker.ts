import { FramePacer } from "./framePacer";

interface WorkerStartMessage {
  type: "start";
  readable: ReadableStream<VideoFrame>;
  config: VideoEncoderConfig;
  fallbackConfig: VideoEncoderConfig;
  fps: number;
  width: number;
  height: number;
  maxQueue: number;
}

type WorkerInMessage =
  | WorkerStartMessage
  | { type: "setBitrate"; bitrate: number }
  | { type: "keyFrame" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "stop" };

let stopped = false;
let paused = false;
let forceKeyFrame = true;
let encoder: VideoEncoder | null = null;
let activeConfig: VideoEncoderConfig | null = null;
let fallbackConfig: VideoEncoderConfig | null = null;
let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let targetWidth = 0;
let targetHeight = 0;
let maxQueue = 3;
let pacer = new FramePacer(60);
let encodeMsEma = 0;
const encodeStartMs = new Map<number, number>();
let captureFrames = 0;
let droppedByEncoderQueue = 0;

function ensureCanvas(): OffscreenCanvasRenderingContext2D | null {
  if (!canvas) {
    canvas = new OffscreenCanvas(targetWidth, targetHeight);
    ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (ctx) ctx.imageSmoothingQuality = "high";
  }
  return ctx;
}

function createEncoder(config: VideoEncoderConfig): VideoEncoder {
  const enc = new VideoEncoder({
    output: (chunk) => {
      const started = encodeStartMs.get(chunk.timestamp);
      if (started !== undefined) {
        encodeStartMs.delete(chunk.timestamp);
        const dur = Math.max(0, performance.now() - started);
        encodeMsEma = encodeMsEma === 0 ? dur : encodeMsEma * 0.85 + dur * 0.15;
      }
      const buffer = new ArrayBuffer(chunk.byteLength);
      chunk.copyTo(buffer);
      self.postMessage(
        {
          type: "chunk",
          isKey: chunk.type === "key",
          timestamp: chunk.timestamp,
          buffer,
          encodeMs: encodeMsEma,
          encoderQueue: enc.encodeQueueSize,
          captureFrames,
          droppedByEncoderQueue,
        },
        { transfer: [buffer] },
      );
      captureFrames = 0;
      droppedByEncoderQueue = 0;
    },
    error: (err) => {
      if (!stopped && fallbackConfig && activeConfig && activeConfig.codec !== fallbackConfig.codec) {
        try {
          activeConfig = { ...fallbackConfig, bitrate: activeConfig.bitrate };
          encoder = createEncoder(activeConfig);
          forceKeyFrame = true;
          self.postMessage({ type: "fallbackH264" });
          return;
        } catch { /* Fall through */ }
      }
      self.postMessage({ type: "error", message: err?.message ?? "Video worker encoder error" });
    },
  });
  enc.configure(config);
  return enc;
}

async function runLoop(activeReader: ReadableStreamDefaultReader<VideoFrame>) {
  while (!stopped) {
    try {
      const { value, done } = await activeReader.read();
      if (done || !value) break;
      if (stopped) { value.close(); break; }
      const captureTsUs = Number.isFinite(value.timestamp) && value.timestamp >= 0
        ? Math.round(value.timestamp)
        : Math.round(performance.now() * 1_000);
      if (paused || !pacer.shouldAccept(captureTsUs)) {
        value.close();
        continue;
      }
      if (!encoder || encoder.state !== "configured" || encoder.encodeQueueSize >= maxQueue) {
        droppedByEncoderQueue++;
        value.close();
        continue;
      }
      captureFrames++;
      const keyFrame = forceKeyFrame;
      const w = value.displayWidth || value.codedWidth || targetWidth;
      const h = value.displayHeight || value.codedHeight || targetHeight;
      if (encodeStartMs.size > 32) encodeStartMs.clear();
      encodeStartMs.set(captureTsUs, performance.now());
      try {
        if (w === targetWidth && h === targetHeight) {
          encoder.encode(value, { keyFrame });
          if (keyFrame) forceKeyFrame = false;
          value.close();
        } else {
          const context = ensureCanvas();
          if (context && canvas) {
            context.drawImage(value, 0, 0, targetWidth, targetHeight);
            const scaled = new VideoFrame(canvas, { timestamp: captureTsUs });
            try {
              encoder.encode(scaled, { keyFrame });
              if (keyFrame) forceKeyFrame = false;
            } finally {
              scaled.close();
            }
          }
          value.close();
        }
      } catch {
        try { value.close(); } catch { /* Ignore */ }
      }
    } catch {
      break;
    }
  }
}

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case "start": {
      stopped = false;
      paused = false;
      forceKeyFrame = true;
      targetWidth = msg.width;
      targetHeight = msg.height;
      maxQueue = msg.maxQueue;
      pacer = new FramePacer(msg.fps);
      activeConfig = msg.config;
      fallbackConfig = msg.fallbackConfig;
      try {
        encoder = createEncoder(activeConfig);
        reader = msg.readable.getReader();
        void runLoop(reader);
      } catch (error) {
        self.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
      break;
    }
    case "setBitrate": {
      if (!stopped && encoder && activeConfig && Number.isFinite(msg.bitrate) && msg.bitrate > 0) {
        activeConfig = { ...activeConfig, bitrate: msg.bitrate };
        try {
          // Reconfigure bitrate without forcing a keyframe spike.
          encoder.configure(activeConfig);
        } catch { /* Ignore */ }
      }
      break;
    }
    case "keyFrame":
      forceKeyFrame = true;
      break;
    case "pause":
      paused = true;
      break;
    case "resume":
      paused = false;
      forceKeyFrame = true;
      pacer.reset();
      break;
    case "stop":
      stopped = true;
      try { encoder?.close(); } catch { /* Ignore */ }
      encoder = null;
      if (reader) {
        void reader.cancel().catch(() => undefined);
        reader = null;
      }
      break;
  }
};
