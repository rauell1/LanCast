import { FLAG_KEY_FRAME, MESSAGE } from "../shared/protocol";
import { codecCandidates, codecString } from "./codecs";
import { calculateEncoderDimensions } from "./encoderDimensions";
import type { StreamSettings, VideoCodecName } from "./types";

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
interface FrameLike { close(): void }
interface FrameConstructorLike {
  new(source: CanvasImageSource, init: { timestamp: number }): FrameLike;
}
interface EncoderConstructorLike {
  new(init: { output: (chunk: EncodedChunkLike) => void; error: (error: DOMException) => void }): EncoderLike;
  isConfigSupported(config: EncoderConfigLike): Promise<{ supported: boolean }>;
}

const MAX_ENCODER_QUEUE = 3;

export interface CaptureStats { sentFrames: number; droppedFrames: number }

export interface CaptureSession {
  audioAvailable: boolean;
  codec: VideoCodecName;
  readonly bitrateMbps: number;
  readonly paused: boolean;
  /** Changes the live encoder bitrate without restarting capture. */
  setBitrate(mbps: number): void;
  requestKeyFrame(): void;
  pause(): void;
  resume(): void;
  /** Resends the stream configuration and a keyframe, used after a reconnect. */
  resync(): Promise<void>;
  /** Returns and resets frame counters since the previous call. */
  takeStats(): CaptureStats;
  stop(): Promise<void>;
}

/** Capture and encode loop. It is started only from the user's Start Casting action. */
export async function startCapture(settings: StreamSettings, receiverCodecs: readonly VideoCodecName[] = ["h264"]): Promise<CaptureSession> {
  const maxHeight = settings.resolution;
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: settings.fps, max: settings.fps },
      height: { ideal: maxHeight },
      width: { ideal: Math.round(maxHeight * 16 / 9) },
    },
    audio: settings.systemAudio,
  });
  const releaseTracks = () => stream.getTracks().forEach((track) => track.stop());
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    releaseTracks();
    throw new Error("Windows did not provide a video capture track.");
  }

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const releaseCapture = () => {
    video.pause();
    video.srcObject = null;
    releaseTracks();
  };
  try {
    await video.play();
    if (!video.videoWidth || !video.videoHeight) {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          window.clearTimeout(timeout);
          video.removeEventListener("loadedmetadata", onMetadata);
          if (error) reject(error); else resolve();
        };
        const onMetadata = () => video.videoWidth && video.videoHeight
          ? finish()
          : finish(new Error("Windows returned a capture source with no video dimensions."));
        const timeout = window.setTimeout(() => finish(new Error("Timed out waiting for display frames.")), 8_000);
        video.addEventListener("loadedmetadata", onMetadata, { once: true });
        if (video.videoWidth && video.videoHeight) finish();
      });
    }
  } catch (error) {
    releaseCapture();
    throw error;
  }

  let dimensions: ReturnType<typeof calculateEncoderDimensions>;
  try { dimensions = calculateEncoderDimensions(video.videoWidth, video.videoHeight, maxHeight, settings.fps); }
  catch (error) {
    releaseCapture();
    throw new Error(`Capture source is outside the supported H.264 dimensions: ${(error as Error).message}`);
  }
  const { width: frameWidth, height: frameHeight } = dimensions;
  const canvas = document.createElement("canvas");
  canvas.width = frameWidth;
  canvas.height = frameHeight;
  const context = canvas.getContext("2d", { alpha: false, desynchronized: true });
  if (!context) {
    releaseCapture();
    throw new Error("Canvas capture is unavailable in this Electron build.");
  }

  const Encoder = (globalThis as unknown as { VideoEncoder?: EncoderConstructorLike }).VideoEncoder;
  const Frame = (globalThis as unknown as { VideoFrame?: FrameConstructorLike }).VideoFrame;
  if (!Encoder || !Frame) {
    releaseCapture();
    throw new Error("This Electron runtime does not provide WebCodecs H.264 encoding.");
  }

  let selectedConfig: EncoderConfigLike | null = null;
  let selectedCodec: VideoCodecName = "h264";
  search: for (const codec of codecCandidates(settings.codec, receiverCodecs)) {
    const baseConfig: Omit<EncoderConfigLike, "hardwareAcceleration"> = {
      codec: codecString(codec, settings.resolution, settings.fps),
      width: frameWidth,
      height: frameHeight,
      bitrate: Math.round(settings.bitrateMbps * 1_000_000),
      framerate: settings.fps,
      latencyMode: settings.lowLatency ? "realtime" : "quality",
      ...(codec === "h265" ? { hevc: { format: "annexb" as const } } : { avc: { format: "annexb" as const } }),
    };
    // HEVC is only worth it with a hardware encoder; H.264 may fall back to software.
    const accelerations = codec === "h265" ? (["prefer-hardware"] as const) : (["prefer-hardware", "prefer-software"] as const);
    for (const hardwareAcceleration of accelerations) {
      const candidate = { ...baseConfig, hardwareAcceleration };
      try {
        if ((await Encoder.isConfigSupported(candidate)).supported) {
          selectedConfig = candidate;
          selectedCodec = codec;
          break search;
        }
      } catch { /* Try the next encoder implementation. */ }
    }
  }
  if (!selectedConfig) {
    releaseCapture();
    throw new Error(settings.codec === "h265"
      ? "No H.265 or H.264 encoder is available in this Windows/Electron environment."
      : "No H.264 encoder is available in this Windows/Electron environment.");
  }
  let activeConfig: EncoderConfigLike = selectedConfig;

  let stopped = false;
  let paused = false;
  let forceKeyFrame = false;
  let sentFrames = 0;
  let droppedFrames = 0;
  let pendingVideo = 0;
  let pendingAudio = 0;
  let frameCount = 0;
  let nextFrameHandle = 0;
  let frameCallbackHandle = 0;
  let audioContext: AudioContext | null = null;
  let audioProcessor: ScriptProcessorNode | null = null;
  let audioSource: MediaStreamAudioSourceNode | null = null;
  let audioAvailable = false;
  let mediaReady = false;
  let encoder: EncoderLike;
  let stopInternal: () => Promise<void> = async () => undefined;
  let handleCaptureEnded: () => void = () => undefined;
  let lastVideoTime = 0;
  const frameIntervalMs = 1_000 / settings.fps;

  const send = async (type: number, flags: number, timestampUs: number, bytes: Uint8Array, kind: "video" | "audio") => {
    if (stopped) return;
    if (kind === "video") {
      if (pendingVideo >= 3) {
        droppedFrames++;
        if (flags & FLAG_KEY_FRAME) forceKeyFrame = true;
        return;
      }
      pendingVideo++;
    } else {
      if (pendingAudio >= 3) return;
      pendingAudio++;
    }
    try {
      const accepted = await window.lancast.cast.sendPacket(type, flags, timestampUs, bytes);
      if (kind === "video") {
        if (accepted) sentFrames++;
        else {
          droppedFrames++;
          // A lost keyframe leaves the TV unable to decode until the next one, so ask for it now.
          forceKeyFrame = true;
        }
      }
    }
    catch { /* A network close is surfaced by CastSession status. */ }
    finally {
      if (kind === "video") pendingVideo--;
      else pendingAudio--;
    }
  };

  try {
    encoder = new Encoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        void send(MESSAGE.VIDEO, chunk.type === "key" ? FLAG_KEY_FRAME : 0, chunk.timestamp, bytes, "video");
      },
      error: (error) => { void stopInternal(); console.error("LanCast encoder error", error); },
    });
    encoder.configure(activeConfig);
  } catch (error) {
    releaseCapture();
    throw new Error(`Could not start H.264 encoder: ${(error as Error).message}`);
  }

  const audioTrack = stream.getAudioTracks()[0];

  stopInternal = async () => {
    if (stopped) return;
    stopped = true;
    if (nextFrameHandle) cancelAnimationFrame(nextFrameHandle);
    const callbackVideo = video as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void };
    if (frameCallbackHandle && callbackVideo.cancelVideoFrameCallback) callbackVideo.cancelVideoFrameCallback(frameCallbackHandle);
    try { encoder.close(); } catch { /* Already closed by the encoder runtime. */ }
    audioProcessor?.disconnect();
    audioSource?.disconnect();
    if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => undefined);
    videoTrack.removeEventListener("ended", handleCaptureEnded);
    releaseCapture();
  };

  const drawAndEncode = (timestamp: number) => {
    if (stopped) return;
    const now = performance.now();
    if (!paused && now - lastVideoTime >= frameIntervalMs && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && (encoder.encodeQueueSize ?? 0) < MAX_ENCODER_QUEUE) {
      lastVideoTime = now;
      try {
        context.drawImage(video, 0, 0, frameWidth, frameHeight);
        const timestampUs = Math.round(now * 1_000);
        const frame = new Frame(canvas, { timestamp: timestampUs });
        const keyFrame = forceKeyFrame || frameCount === 0 || frameCount % Math.max(settings.fps * 2, 1) === 0;
        try {
          encoder.encode(frame, { keyFrame });
          if (keyFrame) forceKeyFrame = false;
          frameCount++;
        } finally { frame.close(); }
      } catch (error) {
        console.error("LanCast frame capture error", error);
      }
    }
    const callbackVideo = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: (time: number) => void) => number };
    if (callbackVideo.requestVideoFrameCallback) frameCallbackHandle = callbackVideo.requestVideoFrameCallback(drawAndEncode);
    else nextFrameHandle = requestAnimationFrame(drawAndEncode);
    void timestamp;
  };

  if (audioTrack) {
    try {
      audioContext = new AudioContext({ sampleRate: 48_000 });
      audioSource = audioContext.createMediaStreamSource(new MediaStream([audioTrack]));
      audioProcessor = audioContext.createScriptProcessor(2048, 2, 2);
      audioProcessor.onaudioprocess = (event) => {
        const output = event.outputBuffer;
        for (let channel = 0; channel < output.numberOfChannels; channel++) output.getChannelData(channel).fill(0);
        if (!mediaReady || stopped || paused || pendingAudio >= 3) return;
        const left = event.inputBuffer.getChannelData(0);
        const right = event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : left;
        const pcm = new Uint8Array(left.length * 4);
        const view = new DataView(pcm.buffer);
        for (let index = 0; index < left.length; index++) {
          const l = Math.max(-1, Math.min(1, left[index]));
          const r = Math.max(-1, Math.min(1, right[index]));
          view.setInt16(index * 4, Math.round(l * (l < 0 ? 32768 : 32767)), true);
          view.setInt16(index * 4 + 2, Math.round(r * (r < 0 ? 32768 : 32767)), true);
        }
        void send(MESSAGE.AUDIO, 0, Math.round(performance.now() * 1_000), pcm, "audio");
      };
      audioSource.connect(audioProcessor);
      audioProcessor.connect(audioContext.destination);
      await audioContext.resume();
      audioAvailable = true;
    } catch (error) {
      console.warn("System loopback audio could not be started", error);
      audioProcessor?.disconnect();
      audioSource?.disconnect();
      audioProcessor = null;
      audioSource = null;
      if (audioContext && audioContext.state !== "closed") await audioContext.close().catch(() => undefined);
      audioContext = null;
    }
  }

  const configPayload = () => new TextEncoder().encode(JSON.stringify({
    width: frameWidth,
    height: frameHeight,
    videoCodec: selectedCodec,
    audioCodec: "pcm_s16le",
    audioSampleRate: 48_000,
    audioChannels: 2,
    fps: settings.fps,
    bitrateMbps: Math.min(15, Math.max(2, Math.round(activeConfig.bitrate / 100_000) / 10)),
    systemAudio: audioAvailable,
  }));
  try {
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
  const callbackVideo = video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: (time: number) => void) => number };
  if (callbackVideo.requestVideoFrameCallback) frameCallbackHandle = callbackVideo.requestVideoFrameCallback(drawAndEncode);
  else nextFrameHandle = requestAnimationFrame(drawAndEncode);

  return {
    audioAvailable,
    codec: selectedCodec,
    get bitrateMbps() { return activeConfig.bitrate / 1_000_000; },
    get paused() { return paused; },
    setBitrate: (mbps: number) => {
      if (stopped || !Number.isFinite(mbps) || mbps <= 0) return;
      const bitrate = Math.round(mbps * 1_000_000);
      if (bitrate === activeConfig.bitrate) return;
      activeConfig = { ...activeConfig, bitrate };
      try {
        encoder.configure(activeConfig);
        forceKeyFrame = true;
      } catch (error) { console.warn("LanCast could not change the encoder bitrate", error); }
    },
    requestKeyFrame: () => { forceKeyFrame = true; },
    pause: () => { paused = true; },
    resume: () => {
      if (!paused) return;
      paused = false;
      forceKeyFrame = true;
    },
    resync: async () => {
      if (stopped) return;
      await window.lancast.cast.sendPacket(MESSAGE.CONFIG, 0, 0, configPayload());
      forceKeyFrame = true;
    },
    takeStats: () => {
      const stats = { sentFrames, droppedFrames };
      sentFrames = 0;
      droppedFrames = 0;
      return stats;
    },
    stop: async () => {
      await stopInternal();
      await window.lancast.cast.disconnect();
    },
  };
}
