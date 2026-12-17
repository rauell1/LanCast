import { extractAnnexBParameterSets, normalizeEncodedChunk, toUint8Array } from "./bitstream";
import { FramePacer } from "./framePacer";
import type { VideoCodecName } from "./types";

interface WorkerStartMessage {
  type: "start";
  readable: ReadableStream<VideoFrame>;
  config: VideoEncoderConfig;
  fallbackConfig: VideoEncoderConfig;
  codecName?: VideoCodecName;
  fps: number;
  width: number;
  height: number;
  maxQueue: number;
}

type WorkerInMessage =
  | { type: "ping" }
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
let activeCodecName: VideoCodecName = "h264";
let cachedParameterSets: Uint8Array | null = null;
let cachedNalLengthSize = 4;
let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let targetWidth = 0;
let targetHeight = 0;
let targetFps = 60;
let maxQueue = 3;
let pacer = new FramePacer(60);
let encodeMsEma = 0;
const encodeStartMs = new Map<number, number>();
let captureFrames = 0;
let droppedByEncoderQueue = 0;
let framesSinceKeyFrame = 0;
let encodedTotalFrames = 0;
let startupTimers: number[] = [];

function clearStartupTimers(): void {
  for (const id of startupTimers) clearTimeout(id);
  startupTimers = [];
}

function scheduleStartupKeyFrames(): void {
  clearStartupTimers();
  // Emit follow-up keyframes shortly after stream start so Android TV surfaces that attach
  // asynchronously after CONFIG immediately lock onto a clean IDR frame.
  startupTimers.push(
    self.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 650),
    self.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 1_800),
  );
}

function ensureCanvas(): OffscreenCanvasRenderingContext2D | null {
  if (!canvas || canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas = new OffscreenCanvas(targetWidth, targetHeight);
    ctx = canvas.getContext("2d", { alpha: false, desynchronized: true, colorSpace: "srgb" });
    if (ctx) ctx.imageSmoothingQuality = "high";
  }
  return ctx;
}

function createEncoder(config: VideoEncoderConfig): VideoEncoder {
  cachedParameterSets = null;
  cachedNalLengthSize = 4;
  const enc = new VideoEncoder({
    output: (chunk, metadata) => {
      const started = encodeStartMs.get(chunk.timestamp);
      if (started !== undefined) {
        encodeStartMs.delete(chunk.timestamp);
        const dur = Math.max(0, performance.now() - started);
        encodeMsEma = encodeMsEma === 0 ? dur : encodeMsEma * 0.85 + dur * 0.15;
      }
      const desc = toUint8Array((metadata as { decoderConfig?: { description?: unknown } } | undefined)?.decoderConfig?.description);
      if (desc && desc.byteLength > 0) {
        const extracted = extractAnnexBParameterSets(desc, activeCodecName);
        if (extracted.parameterSets) cachedParameterSets = extracted.parameterSets;
        cachedNalLengthSize = extracted.nalLengthSize;
      }
      const raw = new Uint8Array(chunk.byteLength);
      chunk.copyTo(raw);
      const isKey = chunk.type === "key";
      const normalized = normalizeEncodedChunk(raw, isKey, activeCodecName, cachedParameterSets, cachedNalLengthSize);
      const buffer = normalized.byteOffset === 0 && normalized.byteLength === normalized.buffer.byteLength
        ? normalized.buffer
        : normalized.slice().buffer;
      self.postMessage(
        {
          type: "chunk",
          isKey,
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
      if (!stopped && fallbackConfig && activeConfig && (activeConfig.codec !== fallbackConfig.codec || activeConfig.hardwareAcceleration !== fallbackConfig.hardwareAcceleration)) {
        try {
          activeCodecName = "h264";
          activeConfig = { ...fallbackConfig, bitrate: activeConfig.bitrate };
          encoder = createEncoder(activeConfig);
          forceKeyFrame = true;
          framesSinceKeyFrame = 0;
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
  const periodicKeyInterval = Math.max(30, targetFps * 2);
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
      const keyFrame = forceKeyFrame || encodedTotalFrames === 0 || framesSinceKeyFrame >= periodicKeyInterval;
      if (encodeStartMs.size > 32) encodeStartMs.clear();
      encodeStartMs.set(captureTsUs, performance.now());
      try {
        // Always blit through an sRGB 2D OffscreenCanvas before encoding.
        // On Windows 11, feeding raw D3D11/WGC desktop VideoFrames straight into WebCodecs
        // MFT hardware encoders can produce uninitialized all-zero YUV (solid dark-green) frames.
        const context = ensureCanvas();
        if (context && canvas) {
          context.drawImage(value, 0, 0, targetWidth, targetHeight);
          const normalizedFrame = new VideoFrame(canvas, { timestamp: captureTsUs });
          try {
            encoder.encode(normalizedFrame, { keyFrame });
            encodedTotalFrames++;
            if (keyFrame) {
              forceKeyFrame = false;
              framesSinceKeyFrame = 0;
            } else {
              framesSinceKeyFrame++;
            }
          } finally {
            normalizedFrame.close();
          }
        } else {
          encoder.encode(value, { keyFrame });
          encodedTotalFrames++;
          if (keyFrame) {
            forceKeyFrame = false;
            framesSinceKeyFrame = 0;
          } else {
            framesSinceKeyFrame++;
          }
        }
        value.close();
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
    case "ping": {
      self.postMessage({ type: "ready" });
      break;
    }
    case "start": {
      stopped = false;
      paused = false;
      forceKeyFrame = true;
      framesSinceKeyFrame = 0;
      encodedTotalFrames = 0;
      targetWidth = msg.width;
      targetHeight = msg.height;
      targetFps = msg.fps || 60;
      maxQueue = msg.maxQueue;
      pacer = new FramePacer(targetFps);
      activeConfig = msg.config;
      fallbackConfig = msg.fallbackConfig;
      activeCodecName = msg.codecName ?? (msg.config.codec.startsWith("hvc1") || msg.config.codec.startsWith("hev1") ? "h265" : msg.config.codec.startsWith("av01") ? "av1" : "h264");
      try {
        encoder = createEncoder(activeConfig);
        reader = msg.readable.getReader();
        scheduleStartupKeyFrames();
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
      clearStartupTimers();
      try { encoder?.close(); } catch { /* Ignore */ }
      encoder = null;
      if (reader) {
        void reader.cancel().catch(() => undefined);
        reader = null;
      }
      break;
  }
};

// Signal immediately on load so encoder.ts can verify the worker booted before transferring streams.
self.postMessage({ type: "ready" });
