import { FLAG_KEY_FRAME, MESSAGE } from "../shared/protocol";
import { extractAnnexBParameterSets, normalizeEncodedChunk, toUint8Array } from "./bitstream";
import { audioCodecCandidates, codecCandidates, codecString, codecStrings } from "./codecs";
import { calculateEncoderDimensions } from "./encoderDimensions";
import { FramePacer } from "./framePacer";
import { createTestPatternStream, type TestPatternHandle } from "./testPattern";
import { TEST_PATTERN_SOURCE_ID, type AudioCodecName, type StreamSettings, type VideoCodecName } from "./types";
import VideoEncoderWorker from "./videoWorker?worker&inline";

interface EncodedChunkLike {
  readonly type: "key" | "delta";
  readonly timestamp: number;
  readonly byteLength: number;
  copyTo(destination: BufferSource): void;
}
interface EncoderConfigLike {
  codec: string;
  width: number;
  height: number;
  bitrate: number;
  framerate: number;
  latencyMode: "realtime" | "quality";
  bitrateMode?: "constant" | "variable";
  hardwareAcceleration: "prefer-hardware" | "prefer-software";
  avc?: { format: "annexb" };
  hevc?: { format: "annexb" };
}
interface EncoderLike {
  readonly state: "unconfigured" | "configured" | "closed";
  readonly encodeQueueSize?: number;
  configure(config: EncoderConfigLike): void;
  encode(frame: FrameLike, options?: { keyFrame?: boolean }): void;
  close(): void;
}
interface FrameLike {
  readonly displayWidth?: number;
  readonly displayHeight?: number;
  readonly codedWidth?: number;
  readonly codedHeight?: number;
  close(): void;
}
interface FrameConstructorLike {
  new(source: CanvasImageSource | FrameLike, init: { timestamp: number }): FrameLike;
}
interface EncoderConstructorLike {
  new(init: {
    output: (chunk: EncodedChunkLike, metadata?: { decoderConfig?: { description?: BufferSource } }) => void;
    error: (error: DOMException) => void;
  }): EncoderLike;
  isConfigSupported(config: EncoderConfigLike): Promise<{ supported: boolean }>;
}
interface TrackProcessorLike {
  readonly readable: ReadableStream<FrameLike>;
}
interface TrackProcessorConstructorLike {
  new(init: { track: MediaStreamTrack }): TrackProcessorLike;
}

interface AudioChunkLike {
  readonly timestamp: number;
  readonly byteLength: number;
  copyTo(destination: BufferSource): void;
}
interface AudioEncoderConfigLike {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
  opus?: { frameDuration?: number; signal?: "auto" | "music" | "voice" };
}
interface AudioDataInitLike {
  format: "f32-planar";
  sampleRate: number;
  numberOfFrames: number;
  numberOfChannels: number;
  timestamp: number;
  data: Float32Array;
}
interface AudioDataLike { close(): void }
interface AudioDataConstructorLike {
  new(init: AudioDataInitLike): AudioDataLike;
}
interface AudioEncoderLike {
  readonly state: "unconfigured" | "configured" | "closed";
  readonly encodeQueueSize?: number;
  configure(config: AudioEncoderConfigLike): void;
  encode(data: AudioDataLike): void;
  close(): void;
}
interface AudioEncoderConstructorLike {
  new(init: { output: (chunk: AudioChunkLike) => void; error: (error: DOMException) => void }): AudioEncoderLike;
  isConfigSupported(config: AudioEncoderConfigLike): Promise<{ supported: boolean }>;
}

const MAX_ENCODER_QUEUE = 3;
const AUDIO_SAMPLE_RATE = 48_000;
const AUDIO_CHANNELS = 2;
const OPUS_FRAME_SAMPLES = 960; // 20 ms at 48 kHz
const OPUS_BITRATE = 256_000; // Full-band transparent stereo quality
const encoderSupportCache = new Map<string, boolean>();

/**
 * AudioWorklet processor source that packs 20 ms (960-sample) stereo float32 planar frames
 * off the main renderer thread, avoiding ScriptProcessorNode's main-thread jank and 42 ms delay.
 */
const PCM_WORKLET_SOURCE = `
class LanCastAudioWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameSize = ${OPUS_FRAME_SAMPLES};
    this.left = new Float32Array(this.frameSize);
    this.right = new Float32Array(this.frameSize);
    this.offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0) return true;
    const ch1 = input.length > 1 && input[1] ? input[1] : ch0;
    let i = 0;
    while (i < ch0.length) {
      const take = Math.min(ch0.length - i, this.frameSize - this.offset);
      this.left.set(ch0.subarray(i, i + take), this.offset);
      this.right.set(ch1.subarray(i, i + take), this.offset);
      this.offset += take;
      i += take;
      if (this.offset === this.frameSize) {
        const planar = new Float32Array(this.frameSize * 2);
        planar.set(this.left, 0);
        planar.set(this.right, this.frameSize);
        this.port.postMessage(planar, [planar.buffer]);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("lancast-audio-worklet", LanCastAudioWorklet);
`;

export interface CaptureStats {
  sentFrames: number;
  droppedFrames: number;
  captureFrames: number;
  encodeMs: number;
  encoderQueue: number;
  audioPackets: number;
  droppedByEncoderQueue: number;
  droppedByPendingIpc: number;
  droppedByBackPressure: number;
}

export interface CaptureSession {
  audioAvailable: boolean;
  codec: VideoCodecName;
  audioCodec: AudioCodecName;
  opusBitrateKbps: number;
  capturePipeline: "worker" | "direct" | "video";
  readonly bitrateMbps: number;
  readonly paused: boolean;
  /** Instantaneous normalized RMS audio level (0..1) while transmitting audio. */
  readonly audioLevel: number;
  /** Changes the live encoder bitrate without restarting capture. */
  setBitrate(mbps: number): void;
  requestKeyFrame(): void;
  pause(notifyReceiver?: boolean): void;
  resume(notifyReceiver?: boolean): void;
  /** Resends the stream configuration and a keyframe, used after a reconnect. */
  resync(): Promise<void>;
  /** Returns and resets frame counters since the previous call. */
  takeStats(): CaptureStats;
  /** Stops capture/encoding. Pass disconnect=false when hot-swapping capture settings mid-session. */
  stop(disconnect?: boolean): Promise<void>;
}

function planarFloatToPcm16(planar: Float32Array, frames: number): Uint8Array {
  const pcm = new Uint8Array(frames * 4);
  const view = new DataView(pcm.buffer);
  for (let index = 0; index < frames; index++) {
    const l = Math.max(-1, Math.min(1, planar[index]));
    const r = Math.max(-1, Math.min(1, planar[frames + index]));
    view.setInt16(index * 4, Math.round(l * (l < 0 ? 32768 : 32767)), true);
    view.setInt16(index * 4 + 2, Math.round(r * (r < 0 ? 32768 : 32767)), true);
  }
  return pcm;
}

function planarFloatToPcm24(planar: Float32Array, frames: number): Uint8Array {
  const pcm = new Uint8Array(frames * 6);
  for (let index = 0; index < frames; index++) {
    const l = Math.max(-1, Math.min(1, planar[index]));
    const r = Math.max(-1, Math.min(1, planar[frames + index]));
    const li = Math.round(l * (l < 0 ? 8_388_608 : 8_388_607));
    const ri = Math.round(r * (r < 0 ? 8_388_608 : 8_388_607));
    const base = index * 6;
    pcm[base] = li & 0xff;
    pcm[base + 1] = (li >> 8) & 0xff;
    pcm[base + 2] = (li >> 16) & 0xff;
    pcm[base + 3] = ri & 0xff;
    pcm[base + 4] = (ri >> 8) & 0xff;
    pcm[base + 5] = (ri >> 16) & 0xff;
  }
  return pcm;
}

/** Capture and encode loop. It is started only from the user's Start Casting action. */
export async function startCapture(
  settings: StreamSettings,
  receiverCodecs: readonly VideoCodecName[] = ["h264"],
  receiverAudioCodecs: readonly AudioCodecName[] = ["pcm_s16le"],
  onBeforeSendConfig?: () => Promise<void> | void,
  sourceId?: string,
): Promise<CaptureSession> {
  const maxHeight = settings.resolution;
  let patternHandle: TestPatternHandle | null = null;
  const isWebPreview = Boolean(sourceId?.startsWith("web-preview:"));
  const usePreviewStream = sourceId === TEST_PATTERN_SOURCE_ID || isWebPreview;
  const previewW = isWebPreview ? 640 : Math.round(maxHeight * 16 / 9);
  const previewH = isWebPreview ? 360 : maxHeight;
  const previewFps = isWebPreview ? Math.min(15, settings.fps) : settings.fps;
  const displayVideoConstraints = {
    frameRate: { ideal: settings.fps, max: settings.fps },
    height: { ideal: maxHeight },
    width: { ideal: Math.round(maxHeight * 16 / 9) },
  };
  let stream: MediaStream;
  if (usePreviewStream) {
    patternHandle = createTestPatternStream(previewW, previewH, previewFps, settings.systemAudio);
    stream = patternHandle.stream;
  } else {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: displayVideoConstraints,
        audio: settings.systemAudio,
      });
    } catch (firstError) {
      if (!settings.systemAudio) throw firstError;
      // Windows 11 system audio loopback can fail on certain audio drivers; fall back to video-only cleanly.
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: displayVideoConstraints,
        audio: false,
      });
    }
  }
  const releaseTracks = () => {
    if (patternHandle) {
      patternHandle.stop();
      patternHandle = null;
    } else {
      stream.getTracks().forEach((track) => track.stop());
    }
  };
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    releaseTracks();
    throw new Error("The system did not provide a video capture track.");
  }
  // Hint desktop text vs high-motion content to the OS/WebCodecs capture stack.
  try {
    (videoTrack as MediaStreamTrack & { contentHint?: string }).contentHint = settings.fps <= 30 ? "detail" : "motion";
  } catch { /* Optional hint */ }

  const Encoder = (globalThis as unknown as { VideoEncoder?: EncoderConstructorLike }).VideoEncoder;
  const Frame = (globalThis as unknown as { VideoFrame?: FrameConstructorLike }).VideoFrame;
  const TrackProcessor = (globalThis as unknown as { MediaStreamTrackProcessor?: TrackProcessorConstructorLike }).MediaStreamTrackProcessor;
  if (!Encoder || !Frame) {
    releaseTracks();
    throw new Error("This Electron runtime does not provide WebCodecs encoding.");
  }

  // Prefer zero-hop MediaStreamTrackProcessor (with off-main-thread Worker when available); fall back to <video> element.
  let reader: ReadableStreamDefaultReader<FrameLike> | null = null;
  let workerReadable: ReadableStream<FrameLike> | null = null;
  let videoWorker: Worker | null = null;
  let firstDirectFrame: FrameLike | null = null;
  let video: HTMLVideoElement | null = null;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let capturePipeline: "worker" | "direct" | "video" = "video";

  const releaseCapture = () => {
    if (videoWorker) {
      try { videoWorker.postMessage({ type: "stop" }); } catch { /* Ignore */ }
      try { videoWorker.terminate(); } catch { /* Ignore */ }
      videoWorker = null;
    }
    try { firstDirectFrame?.close(); } catch { /* Ignore */ }
    firstDirectFrame = null;
    if (reader) {
      void reader.cancel().catch(() => undefined);
      reader = null;
    }
    workerReadable = null;
    if (video) {
      video.pause();
      video.srcObject = null;
      video = null;
    }
    releaseTracks();
  };

  if (TrackProcessor) {
    try {
      const processor = new TrackProcessor({ track: videoTrack });
      const trackSettings = videoTrack.getSettings?.();
      if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && trackSettings?.width && trackSettings?.height) {
        sourceWidth = trackSettings.width;
        sourceHeight = trackSettings.height;
        workerReadable = processor.readable;
        capturePipeline = "worker";
      } else {
        reader = processor.readable.getReader();
        const first = await Promise.race([
          reader.read(),
          new Promise<{ value?: FrameLike; done: boolean }>((_, reject) =>
            window.setTimeout(() => reject(new Error("Timed out waiting for display frames.")), 1_800),
          ),
        ]);
        if (first.value && !first.done) {
          firstDirectFrame = first.value;
          sourceWidth = first.value.displayWidth || first.value.codedWidth || 0;
          sourceHeight = first.value.displayHeight || first.value.codedHeight || 0;
          if (sourceWidth > 0 && sourceHeight > 0) capturePipeline = "direct";
        }
      }
    } catch {
      try { firstDirectFrame?.close(); } catch { /* Ignore */ }
      firstDirectFrame = null;
      workerReadable = null;
      if (reader) { void reader.cancel().catch(() => undefined); reader = null; }
    }
  }

  if (capturePipeline === "video") {
    const el = document.createElement("video");
    el.muted = true;
    el.playsInline = true;
    el.srcObject = stream;
    video = el;
    try {
      await el.play();
      if (!el.videoWidth || !el.videoHeight) {
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            window.clearTimeout(timeout);
            el.removeEventListener("loadedmetadata", onMetadata);
            if (error) reject(error); else resolve();
          };
          const onMetadata = () => el.videoWidth && el.videoHeight
            ? finish()
            : finish(new Error("That window did not provide video frames (it may be minimized or protected). Restore the window or cast the full Display instead."));
          const timeout = window.setTimeout(
            () => finish(new Error("That window isn't sending frames (it may be minimized or DRM-protected). Restore it or cast the full Display instead.")),
            4_500,
          );
          el.addEventListener("loadedmetadata", onMetadata, { once: true });
          if (el.videoWidth && el.videoHeight) finish();
        });
      }
      sourceWidth = el.videoWidth;
      sourceHeight = el.videoHeight;
    } catch (error) {
      releaseCapture();
      throw error;
    }
  }

  let dimensions: ReturnType<typeof calculateEncoderDimensions>;
  try { dimensions = calculateEncoderDimensions(sourceWidth, sourceHeight, maxHeight, settings.fps); }
  catch (error) {
    releaseCapture();
    throw new Error(`Capture source is outside the supported video dimensions: ${(error as Error).message}`);
  }
  const { width: frameWidth, height: frameHeight } = dimensions;
  let canvas: HTMLCanvasElement | null = null;
  let context: CanvasRenderingContext2D | null = null;
  const getCanvasContext = () => {
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = frameWidth;
      canvas.height = frameHeight;
      context = canvas.getContext("2d", { alpha: false, desynchronized: true, colorSpace: "srgb" });
      if (context) context.imageSmoothingQuality = "high";
    }
    return context;
  };

  let selectedConfig: EncoderConfigLike | null = null;
  let selectedCodec: VideoCodecName = "h264";
  // Capture is 8-bit SDR (Electron desktop capture, sRGB canvas), so the stream is always SDR.
  // Asking for HDR10 would only tag SDR pixels as PQ on the TV. See ROADMAP.md.
  const hdrMode = "sdr" as const;
  search: for (const codec of codecCandidates(settings.codec, receiverCodecs, hdrMode)) {
    const accelerations = codec === "h264" ? (["prefer-hardware", "prefer-software"] as const) : (["prefer-hardware"] as const);
    for (const codecStr of codecStrings(codec, settings.resolution, settings.fps, hdrMode)) {
      const baseConfig: Omit<EncoderConfigLike, "hardwareAcceleration"> = {
        codec: codecStr,
        width: frameWidth,
        height: frameHeight,
        bitrate: Math.round(settings.bitrateMbps * 1_000_000),
        framerate: settings.fps,
        latencyMode: settings.lowLatency ? "realtime" : "quality",
        bitrateMode: settings.lowLatency ? "constant" : "variable",
        ...(codec === "h265" ? { hevc: { format: "annexb" as const } } : codec === "h264" ? { avc: { format: "annexb" as const } } : {}),
      };
      for (const hardwareAcceleration of accelerations) {
        const candidate = { ...baseConfig, hardwareAcceleration };
        const cacheKey = `${candidate.codec}|${candidate.width}x${candidate.height}|${candidate.framerate}|${candidate.latencyMode}|${candidate.bitrateMode}|${hardwareAcceleration}`;
        const cached = encoderSupportCache.get(cacheKey);
        if (cached === true) {
          selectedConfig = candidate;
          selectedCodec = codec;
          break search;
        }
        if (cached === false) continue;
        try {
          const supported = (await Encoder.isConfigSupported(candidate)).supported;
          encoderSupportCache.set(cacheKey, supported);
          if (supported) {
            selectedConfig = candidate;
            selectedCodec = codec;
            break search;
          }
        } catch {
          encoderSupportCache.set(cacheKey, false);
        }
      }
    }
  }
  if (!selectedConfig) {
    releaseCapture();
    throw new Error("No supported hardware or software video encoder is available in this environment.");
  }
  let activeConfig: EncoderConfigLike = selectedConfig;

  let stopped = false;
  let paused = false;
  let forceKeyFrame = false;
  let sentFrames = 0;
  let droppedFrames = 0;
  let captureFrames = 0;
  let audioPackets = 0;
  let droppedByEncoderQueue = 0;
  let droppedByPendingIpc = 0;
  let droppedByBackPressure = 0;
  let encodeMsEma = 0;
  const encodeStartMs = new Map<number, number>();
  let pendingVideo = 0;
  let pendingAudio = 0;
  let frameCount = 0;
  let framesSinceKeyFrame = 0;
  const periodicKeyInterval = Math.max(30, settings.fps * 2);
  let startupKeyTimers: number[] = [];
  let cachedParameterSets: Uint8Array | null = null;
  let cachedNalLengthSize = 4;
  let nextFrameHandle = 0;
  let frameCallbackHandle = 0;
  let audioContext: AudioContext | null = null;
  let audioWorkletNode: AudioWorkletNode | null = null;
  let audioSilentGain: GainNode | null = null;
  let audioProcessor: ScriptProcessorNode | null = null;
  let audioSource: MediaStreamAudioSourceNode | null = null;
  let audioEncoder: AudioEncoderLike | null = null;
  let audioAvailable = false;
  let audioLevel = 0;
  let selectedAudioCodec: AudioCodecName = "pcm_s16le";
  const opusBitrate = settings.audioCodec === "opus_510" ? 510_000 : OPUS_BITRATE;
  let workerEncoderQueue = 0;
  let mediaReady = false;
  let encoder: EncoderLike | null = null;
  let stopInternal: () => Promise<void> = async () => undefined;
  let handleCaptureEnded: () => void = () => undefined;
  let lastVideoTime = 0;
  const frameIntervalMs = 1_000 / settings.fps;

  // A dropped frame breaks the picture until the next keyframe, so ask whichever encoder is running for one.
  const requestKeyFrameAfterDrop = () => {
    forceKeyFrame = true;
    videoWorker?.postMessage({ type: "keyFrame" });
  };

  const send = async (type: number, flags: number, timestampUs: number, bytes: Uint8Array, kind: "video" | "audio") => {
    if (stopped) return;
    if (kind === "video") {
      if (pendingVideo >= 3) {
        droppedFrames++;
        droppedByPendingIpc++;
        if (flags & FLAG_KEY_FRAME) requestKeyFrameAfterDrop();
        return;
      }
      pendingVideo++;
    } else {
      if (pendingAudio >= 12) return;
      pendingAudio++;
    }
    try {
      const accepted = await window.lancast.cast.sendPacket(type, flags, timestampUs, bytes);
      if (kind === "video") {
        if (accepted) sentFrames++;
        else {
          droppedFrames++;
          droppedByBackPressure++;
          requestKeyFrameAfterDrop();
        }
      } else if (accepted) {
        audioPackets++;
      }
    }
    catch { /* A network close is surfaced by CastSession status. */ }
    finally {
      if (kind === "video") pendingVideo--;
      else pendingAudio--;
    }
  };

  const sendControlAction = (action: "pause" | "resume") => {
    const payload = new TextEncoder().encode(JSON.stringify({ action }));
    void window.lancast.cast.sendPacket(MESSAGE.CONTROL, 0, 0, payload).catch(() => undefined);
  };

  const createAndConfigureEncoder = (config: EncoderConfigLike): EncoderLike => {
    cachedParameterSets = null;
    cachedNalLengthSize = 4;
    const enc = new Encoder({
      output: (chunk, metadata) => {
        if (!mediaReady || stopped) return;
        const started = encodeStartMs.get(chunk.timestamp);
        if (started !== undefined) {
          encodeStartMs.delete(chunk.timestamp);
          const dur = Math.max(0, performance.now() - started);
          encodeMsEma = encodeMsEma === 0 ? dur : encodeMsEma * 0.85 + dur * 0.15;
        }
        const desc = toUint8Array(metadata?.decoderConfig?.description);
        if (desc && desc.byteLength > 0) {
          const extracted = extractAnnexBParameterSets(desc, selectedCodec);
          if (extracted.parameterSets) cachedParameterSets = extracted.parameterSets;
          cachedNalLengthSize = extracted.nalLengthSize;
        }
        const raw = new Uint8Array(chunk.byteLength);
        chunk.copyTo(raw);
        const isKey = chunk.type === "key";
        const bytes = normalizeEncodedChunk(raw, isKey, selectedCodec, cachedParameterSets, cachedNalLengthSize);
        void send(MESSAGE.VIDEO, isKey ? FLAG_KEY_FRAME : 0, chunk.timestamp, bytes, "video");
      },
      error: (error) => {
        console.error("LanCast encoder error", error);
        // If a hardware AV1/HEVC/H.264 encoder fails on an unusual app window, fall back cleanly to software H.264.
        if (!stopped && (activeConfig.hardwareAcceleration !== "prefer-software" || selectedCodec !== "h264")) {
          const fallback: EncoderConfigLike = {
            codec: codecString("h264", settings.resolution, settings.fps),
            width: frameWidth,
            height: frameHeight,
            bitrate: activeConfig.bitrate,
            framerate: settings.fps,
            latencyMode: "realtime",
            hardwareAcceleration: "prefer-software",
            avc: { format: "annexb" },
          };
          try {
            selectedCodec = "h264";
            activeConfig = fallback;
            encoder = createAndConfigureEncoder(fallback);
            forceKeyFrame = true;
            framesSinceKeyFrame = 0;
            void window.lancast.cast.sendPacket(MESSAGE.CONFIG, 0, 0, configPayload()).catch(() => undefined);
            return;
          } catch { /* Fall through to stop. */ }
        }
        void stopInternal();
      },
    });
    enc.configure(config);
    return enc;
  };

  let startWorkerPipeline: (() => void) | null = null;
  if (capturePipeline === "worker" && workerReadable) {
    let probeWorker: Worker | null = null;
    try {
      const w = new VideoEncoderWorker();
      probeWorker = w;
      // Verify the worker actually booted (critical in packaged Electron file:// origins)
      // BEFORE transferring processor.readable to it.
      const workerReady = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(ok);
        };
        const timer = window.setTimeout(() => finish(false), 1_200);
        w.onmessage = (event: MessageEvent<any>) => {
          if (event.data?.type === "ready") finish(true);
        };
        w.onerror = () => finish(false);
        w.onmessageerror = () => finish(false);
        w.postMessage({ type: "ping" });
      });
      if (!workerReady) throw new Error("Video worker did not respond to readiness handshake");

      w.onerror = (err) => {
        console.error("LanCast video worker runtime error", err);
      };
      w.onmessageerror = (err) => {
        console.error("LanCast video worker message error", err);
      };
      w.onmessage = (event: MessageEvent<any>) => {
        const msg = event.data;
        if (!msg || stopped) return;
        if (msg.type === "chunk" && msg.buffer instanceof ArrayBuffer) {
          if (!mediaReady) return;
          encodeMsEma = typeof msg.encodeMs === "number" ? msg.encodeMs : encodeMsEma;
          workerEncoderQueue = typeof msg.encoderQueue === "number" ? msg.encoderQueue : 0;
          captureFrames += Number(msg.captureFrames) || 0;
          const encDrops = Number(msg.droppedByEncoderQueue) || 0;
          if (encDrops > 0) {
            droppedFrames += encDrops;
            droppedByEncoderQueue += encDrops;
          }
          void send(MESSAGE.VIDEO, msg.isKey ? FLAG_KEY_FRAME : 0, Math.max(0, Math.round(msg.timestamp)), new Uint8Array(msg.buffer), "video");
        } else if (msg.type === "fallbackH264") {
          selectedCodec = "h264";
          void window.lancast.cast.sendPacket(MESSAGE.CONFIG, 0, 0, configPayload()).catch(() => undefined);
        } else if (msg.type === "error") {
          console.error("LanCast worker encoder error", msg.message);
        }
      };
      const fallbackConfig: EncoderConfigLike = {
        codec: codecString("h264", settings.resolution, settings.fps),
        width: frameWidth,
        height: frameHeight,
        bitrate: activeConfig.bitrate,
        framerate: settings.fps,
        latencyMode: "realtime",
        hardwareAcceleration: "prefer-software",
        avc: { format: "annexb" },
      };
      const pendingReadable = workerReadable;
      workerReadable = null;
      videoWorker = w;
      probeWorker = null;
      // Defer starting the worker until AFTER MESSAGE.CONFIG has been sent to the TV,
      // preventing Frame 0 (keyframe) from arriving before CONFIG and being dropped.
      startWorkerPipeline = () => {
        w.postMessage(
          {
            type: "start",
            readable: pendingReadable,
            config: activeConfig,
            fallbackConfig,
            codecName: selectedCodec,
            fps: settings.fps,
            width: frameWidth,
            height: frameHeight,
            maxQueue: MAX_ENCODER_QUEUE,
          },
          [pendingReadable as unknown as Transferable],
        );
      };
    } catch {
      if (probeWorker) {
        try { probeWorker.terminate(); } catch { /* Ignore */ }
        probeWorker = null;
      }
      capturePipeline = "direct";
      if (workerReadable) {
        reader = workerReadable.getReader();
        workerReadable = null;
      }
      try {
        encoder = createAndConfigureEncoder(activeConfig);
      } catch (error) {
        releaseCapture();
        throw new Error(`Could not start video encoder: ${(error as Error).message}`);
      }
    }
  } else {
    try {
      encoder = createAndConfigureEncoder(activeConfig);
    } catch (error) {
      releaseCapture();
      throw new Error(`Could not start video encoder: ${(error as Error).message}`);
    }
  }

  const audioTrack = stream.getAudioTracks()[0];

  stopInternal = async () => {
    if (stopped) return;
    stopped = true;
    for (const id of startupKeyTimers) window.clearTimeout(id);
    startupKeyTimers = [];
    if (nextFrameHandle) cancelAnimationFrame(nextFrameHandle);
    const callbackVideo = video as (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }) | null;
    if (frameCallbackHandle && callbackVideo?.cancelVideoFrameCallback) callbackVideo.cancelVideoFrameCallback(frameCallbackHandle);
    try { encoder?.close(); } catch { /* Already closed by the encoder runtime. */ }
    try { audioEncoder?.close(); } catch { /* Already closed. */ }
    audioEncoder = null;
    audioWorkletNode?.disconnect();
    audioWorkletNode = null;
    audioSilentGain?.disconnect();
    audioSilentGain = null;
    audioProcessor?.disconnect();
    audioProcessor = null;
    audioSource?.disconnect();
    audioSource = null;
    const ctxToClose = audioContext;
    audioContext = null;
    if (ctxToClose && ctxToClose.state !== "closed") {
      // Do not let a slow AudioContext teardown block stopping or switching displays.
      void ctxToClose.close().catch(() => undefined);
    }
    videoTrack.removeEventListener("ended", handleCaptureEnded);
    releaseCapture();
  };

  const recordEncodeStart = (timestampUs: number) => {
    if (encodeStartMs.size > 32) encodeStartMs.clear();
    encodeStartMs.set(timestampUs, performance.now());
  };

  const framePacer = new FramePacer(settings.fps);
  const encodeOneFrame = (rawFrame: FrameLike & { timestamp?: number }) => {
    const captureTsUs = typeof rawFrame.timestamp === "number" && Number.isFinite(rawFrame.timestamp) && rawFrame.timestamp >= 0
      ? Math.round(rawFrame.timestamp)
      : Math.round(performance.now() * 1_000);
    if (paused || !framePacer.shouldAccept(captureTsUs)) {
      rawFrame.close();
      return;
    }
    if (!encoder || (encoder.encodeQueueSize ?? 0) >= MAX_ENCODER_QUEUE) {
      droppedFrames++;
      droppedByEncoderQueue++;
      rawFrame.close();
      return;
    }
    captureFrames++;
    const keyFrame = forceKeyFrame || frameCount === 0 || framesSinceKeyFrame >= periodicKeyInterval;
    try {
      // Always normalize desktop VideoFrames through an sRGB 2D canvas on Windows 11
      // to avoid raw D3D11/WGC NV12 hardware-encoder dark-green frames.
      const ctx = getCanvasContext();
      if (ctx && canvas) {
        ctx.drawImage(rawFrame as unknown as CanvasImageSource, 0, 0, frameWidth, frameHeight);
        const normalized = new Frame(canvas, { timestamp: captureTsUs });
        try {
          recordEncodeStart(captureTsUs);
          encoder.encode(normalized, { keyFrame });
          if (keyFrame) {
            forceKeyFrame = false;
            framesSinceKeyFrame = 0;
          } else {
            framesSinceKeyFrame++;
          }
          frameCount++;
        } finally {
          normalized.close();
        }
        rawFrame.close();
      } else {
        const wrapped = new Frame(rawFrame, { timestamp: captureTsUs });
        try {
          recordEncodeStart(captureTsUs);
          encoder.encode(wrapped, { keyFrame });
          if (keyFrame) {
            forceKeyFrame = false;
            framesSinceKeyFrame = 0;
          } else {
            framesSinceKeyFrame++;
          }
          frameCount++;
        } finally {
          wrapped.close();
          rawFrame.close();
        }
      }
    } catch (error) {
      try { rawFrame.close(); } catch { /* Ignore */ }
      console.error("LanCast frame encode error", error);
    }
  };

  const runDirectCaptureLoop = async (activeReader: ReadableStreamDefaultReader<FrameLike>) => {
    if (firstDirectFrame) {
      const f = firstDirectFrame;
      firstDirectFrame = null;
      encodeOneFrame(f);
    }
    while (!stopped) {
      try {
        const { value, done } = await activeReader.read();
        if (done || !value) break;
        if (stopped) { value.close(); break; }
        encodeOneFrame(value);
      } catch {
        break;
      }
    }
  };

  const drawAndEncode = (timestamp: number) => {
    if (stopped || !video) return;
    const now = performance.now();
    if (!paused && now - lastVideoTime >= frameIntervalMs && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      if (!encoder || (encoder.encodeQueueSize ?? 0) >= MAX_ENCODER_QUEUE) {
        droppedFrames++;
        droppedByEncoderQueue++;
      } else {
        lastVideoTime = now;
        captureFrames++;
        try {
          const timestampUs = Math.round(now * 1_000);
          let frameSource: CanvasImageSource = video;
          if (video.videoWidth !== frameWidth || video.videoHeight !== frameHeight) {
            const ctx = getCanvasContext();
            if (ctx && canvas) {
              ctx.drawImage(video, 0, 0, frameWidth, frameHeight);
              frameSource = canvas;
            }
          }
          const frame = new Frame(frameSource, { timestamp: timestampUs });
          const keyFrame = forceKeyFrame || frameCount === 0 || framesSinceKeyFrame >= periodicKeyInterval;
          try {
            recordEncodeStart(timestampUs);
            encoder.encode(frame, { keyFrame });
            if (keyFrame) {
              forceKeyFrame = false;
              framesSinceKeyFrame = 0;
            } else {
              framesSinceKeyFrame++;
            }
            frameCount++;
          } finally { frame.close(); }
        } catch (error) {
          console.error("LanCast frame capture error", error);
        }
      }
    }
    const callbackVideo = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: (time: number) => void) => number };
    if (callbackVideo.requestVideoFrameCallback) frameCallbackHandle = callbackVideo.requestVideoFrameCallback(drawAndEncode);
    else nextFrameHandle = requestAnimationFrame(drawAndEncode);
    void timestamp;
  };

  if (audioTrack) {
    try {
      const AudioEnc = (globalThis as unknown as { AudioEncoder?: AudioEncoderConstructorLike }).AudioEncoder;
      const AudioDataCtor = (globalThis as unknown as { AudioData?: AudioDataConstructorLike }).AudioData;
      const preferredAudio = audioCodecCandidates(settings.audioCodec, receiverAudioCodecs);
      if (preferredAudio[0] === "pcm_s24le") {
        selectedAudioCodec = "pcm_s24le";
      } else if (preferredAudio[0] === "opus" && AudioEnc && AudioDataCtor) {
        const opusConfig: AudioEncoderConfigLike = {
          codec: "opus",
          sampleRate: AUDIO_SAMPLE_RATE,
          numberOfChannels: AUDIO_CHANNELS,
          bitrate: opusBitrate,
          opus: { frameDuration: 20_000, signal: "music" },
        };
        try {
          if ((await AudioEnc.isConfigSupported(opusConfig)).supported) {
            audioEncoder = new AudioEnc({
              output: (chunk) => {
                const bytes = new Uint8Array(chunk.byteLength);
                chunk.copyTo(bytes);
                void send(MESSAGE.AUDIO, 0, Math.max(0, Math.round(chunk.timestamp)), bytes, "audio");
              },
              error: (error) => { console.warn("LanCast Opus encoder error", error); },
            });
            audioEncoder.configure(opusConfig);
            selectedAudioCodec = "opus";
          }
        } catch {
          audioEncoder = null;
          selectedAudioCodec = "pcm_s16le";
        }
      }

      let audioBasePtsUs: number | null = null;
      let audioFramesSent = 0;

      const handlePlanarAudio = (planar: Float32Array, frames: number) => {
        if (!mediaReady || stopped || paused || pendingAudio >= 12) {
          audioLevel = 0;
          return;
        }
        let sumSq = 0;
        const step = Math.max(1, Math.floor(frames / 64));
        let samples = 0;
        for (let i = 0; i < frames; i += step) {
          const v = (planar[i] + planar[frames + i]) * 0.5;
          sumSq += v * v;
          samples++;
        }
        const rms = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
        audioLevel = Math.min(1, Math.max(rms * 3.2, audioLevel * 0.65));
        // Sample-exact monotonic timestamp eliminates main-thread jitter and AudioTrack underrun crackles.
        if (audioBasePtsUs === null) audioBasePtsUs = Math.round(performance.now() * 1_000);
        const timestampUs = audioBasePtsUs + Math.round((audioFramesSent * 1_000_000) / AUDIO_SAMPLE_RATE);
        audioFramesSent += frames;
        if (selectedAudioCodec === "opus" && audioEncoder && audioEncoder.state === "configured" && AudioDataCtor) {
          if ((audioEncoder.encodeQueueSize ?? 0) >= 12) return;
          const data = new AudioDataCtor({
            format: "f32-planar",
            sampleRate: AUDIO_SAMPLE_RATE,
            numberOfFrames: frames,
            numberOfChannels: AUDIO_CHANNELS,
            timestamp: timestampUs,
            data: planar,
          });
          try { audioEncoder.encode(data); } finally { data.close(); }
        } else if (selectedAudioCodec === "pcm_s24le") {
          void send(MESSAGE.AUDIO, 0, timestampUs, planarFloatToPcm24(planar, frames), "audio");
        } else {
          void send(MESSAGE.AUDIO, 0, timestampUs, planarFloatToPcm16(planar, frames), "audio");
        }
      };

      audioContext = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE, latencyHint: "playback" });
      audioSource = audioContext.createMediaStreamSource(new MediaStream([audioTrack]));
      let workletReady = false;
      if (audioContext.audioWorklet) {
        const blobUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" }));
        try {
          await audioContext.audioWorklet.addModule(blobUrl);
          // Connect through a zero-gain node to destination so Chromium's audio thread always pulls frames without echoing locally.
          audioWorkletNode = new AudioWorkletNode(audioContext, "lancast-audio-worklet", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: AUDIO_CHANNELS,
          });
          audioSilentGain = audioContext.createGain();
          audioSilentGain.gain.value = 0;
          audioWorkletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
            const planar = event.data;
            if (planar instanceof Float32Array && planar.length >= AUDIO_CHANNELS) {
              handlePlanarAudio(planar, planar.length / AUDIO_CHANNELS);
            }
          };
          audioSource.connect(audioWorkletNode);
          audioWorkletNode.connect(audioSilentGain);
          audioSilentGain.connect(audioContext.destination);
          workletReady = true;
        } catch {
          audioWorkletNode?.disconnect();
          audioWorkletNode = null;
          audioSilentGain?.disconnect();
          audioSilentGain = null;
        } finally {
          URL.revokeObjectURL(blobUrl);
        }
      }
      if (!workletReady) {
        audioProcessor = audioContext.createScriptProcessor(2048, AUDIO_CHANNELS, AUDIO_CHANNELS);
        audioProcessor.onaudioprocess = (event) => {
          const output = event.outputBuffer;
          for (let channel = 0; channel < output.numberOfChannels; channel++) output.getChannelData(channel).fill(0);
          const left = event.inputBuffer.getChannelData(0);
          const right = event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : left;
          const planar = new Float32Array(left.length * 2);
          planar.set(left, 0);
          planar.set(right, left.length);
          handlePlanarAudio(planar, left.length);
        };
        audioSource.connect(audioProcessor);
        audioProcessor.connect(audioContext.destination);
      }
      await audioContext.resume();
      audioAvailable = true;
    } catch (error) {
      console.warn("System loopback audio could not be started", error);
      try { audioEncoder?.close(); } catch { /* Ignore */ }
      audioEncoder = null;
      selectedAudioCodec = "pcm_s16le";
      audioWorkletNode?.disconnect();
      audioWorkletNode = null;
      audioSilentGain?.disconnect();
      audioSilentGain = null;
      audioProcessor?.disconnect();
      audioProcessor = null;
      audioSource?.disconnect();
      audioSource = null;
      if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => undefined);
      audioContext = null;
    }
  }

  const configPayload = () => new TextEncoder().encode(JSON.stringify({
    width: frameWidth,
    height: frameHeight,
    videoCodec: selectedCodec,
    hdrMode,
    hdr10: false,
    lowLatency: settings.lowLatency,
    audioCodec: audioAvailable ? selectedAudioCodec : "pcm_s16le",
    audioSampleRate: AUDIO_SAMPLE_RATE,
    // Audio is always encoded as stereo; telling the TV otherwise made it play stereo as surround.
    audioChannels: AUDIO_CHANNELS,
    audioRouting: settings.audioRouting ?? (settings.systemAudio ? "system" : "off"),
    transport: settings.transport ?? "auto",
    captureEngine: settings.captureEngine ?? "auto",
    fps: settings.fps,
    bitrateMbps: Math.min(100, Math.max(2, Math.round(activeConfig.bitrate / 100_000) / 10)),
    systemAudio: audioAvailable,
  }));
  try {
    // Allow callers to stop an existing stream right before sending the new CONFIG for zero-gap switching.
    if (onBeforeSendConfig) await onBeforeSendConfig();
    if (!await window.lancast.cast.sendPacket(MESSAGE.CONFIG, 0, 0, configPayload())) throw new Error("the TV connection is not ready");
  }
  catch (error) {
    await stopInternal();
    throw new Error(`Could not configure the TV stream: ${(error as Error).message}`);
  }
  if (videoTrack.readyState === "ended") {
    await stopInternal();
    throw new Error("The selected capture source ended before streaming could start.");
  }
  mediaReady = true;
  handleCaptureEnded = () => {
    void stopInternal().finally(() => { void window.lancast.cast.disconnect(); });
  };
  videoTrack.addEventListener("ended", handleCaptureEnded, { once: true });

  if (capturePipeline === "worker" && startWorkerPipeline) {
    startWorkerPipeline();
  } else if (capturePipeline === "direct" && reader) {
    startupKeyTimers.push(
      window.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 650),
      window.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 1_800),
    );
    void runDirectCaptureLoop(reader);
  } else if (capturePipeline === "video" && video) {
    startupKeyTimers.push(
      window.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 650),
      window.setTimeout(() => { if (!stopped) forceKeyFrame = true; }, 1_800),
    );
    const callbackVideo = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: (time: number) => void) => number };
    if (callbackVideo.requestVideoFrameCallback) frameCallbackHandle = callbackVideo.requestVideoFrameCallback(drawAndEncode);
    else nextFrameHandle = requestAnimationFrame(drawAndEncode);
  }

  return {
    audioAvailable,
    codec: selectedCodec,
    audioCodec: selectedAudioCodec,
    opusBitrateKbps: Math.round(opusBitrate / 1_000),
    capturePipeline,
    get bitrateMbps() { return activeConfig.bitrate / 1_000_000; },
    get paused() { return paused; },
    get audioLevel() { return paused ? 0 : audioLevel; },
    setBitrate: (mbps: number) => {
      if (stopped || !Number.isFinite(mbps) || mbps <= 0) return;
      const bitrate = Math.round(mbps * 1_000_000);
      if (bitrate === activeConfig.bitrate) return;
      activeConfig = { ...activeConfig, bitrate };
      if (videoWorker) {
        videoWorker.postMessage({ type: "setBitrate", bitrate });
        return;
      }
      try {
        encoder?.configure(activeConfig);
      } catch (error) { console.warn("LanCast could not change the encoder bitrate", error); }
    },
    requestKeyFrame: () => {
      forceKeyFrame = true;
      videoWorker?.postMessage({ type: "keyFrame" });
    },
    pause: (notifyReceiver = false) => {
      if (paused) return;
      paused = true;
      videoWorker?.postMessage({ type: "pause" });
      if (notifyReceiver) sendControlAction("pause");
    },
    resume: (notifyReceiver = false) => {
      if (!paused) return;
      paused = false;
      forceKeyFrame = true;
      videoWorker?.postMessage({ type: "resume" });
      if (notifyReceiver) sendControlAction("resume");
    },
    resync: async () => {
      if (stopped) return;
      await window.lancast.cast.sendPacket(MESSAGE.CONFIG, 0, 0, configPayload());
      forceKeyFrame = true;
      videoWorker?.postMessage({ type: "keyFrame" });
    },
    takeStats: () => {
      const stats: CaptureStats = {
        sentFrames,
        droppedFrames,
        captureFrames,
        encodeMs: Math.round(encodeMsEma * 10) / 10,
        encoderQueue: videoWorker ? workerEncoderQueue : (encoder?.encodeQueueSize ?? 0),
        audioPackets,
        droppedByEncoderQueue,
        droppedByPendingIpc,
        droppedByBackPressure,
      };
      sentFrames = 0;
      droppedFrames = 0;
      captureFrames = 0;
      audioPackets = 0;
      droppedByEncoderQueue = 0;
      droppedByPendingIpc = 0;
      droppedByBackPressure = 0;
      return stats;
    },
    stop: async (disconnect = true) => {
      try {
        await stopInternal();
      } finally {
        if (disconnect) await window.lancast.cast.disconnect().catch(() => undefined);
      }
    },
  };
}
