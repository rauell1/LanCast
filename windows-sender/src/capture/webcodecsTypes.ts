// Minimal structural types for the WebCodecs and Insertable Streams APIs the capture path uses.
// They let the code run (and be tested) where the DOM typings lack these APIs.

export interface EncodedChunkLike {
  readonly type: "key" | "delta";
  readonly timestamp: number;
  readonly byteLength: number;
  copyTo(destination: BufferSource): void;
}
export interface EncoderConfigLike {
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
export interface EncoderLike {
  readonly state: "unconfigured" | "configured" | "closed";
  readonly encodeQueueSize?: number;
  configure(config: EncoderConfigLike): void;
  encode(frame: FrameLike, options?: { keyFrame?: boolean }): void;
  close(): void;
}
export interface FrameLike {
  readonly displayWidth?: number;
  readonly displayHeight?: number;
  readonly codedWidth?: number;
  readonly codedHeight?: number;
  close(): void;
}
export interface FrameConstructorLike {
  new(source: CanvasImageSource | FrameLike, init: { timestamp: number }): FrameLike;
}
export interface EncoderConstructorLike {
  new(init: {
    output: (chunk: EncodedChunkLike, metadata?: { decoderConfig?: { description?: BufferSource } }) => void;
    error: (error: DOMException) => void;
  }): EncoderLike;
  isConfigSupported(config: EncoderConfigLike): Promise<{ supported: boolean }>;
}
export interface TrackProcessorLike {
  readonly readable: ReadableStream<FrameLike>;
}
export interface TrackProcessorConstructorLike {
  new(init: { track: MediaStreamTrack }): TrackProcessorLike;
}

export interface AudioChunkLike {
  readonly timestamp: number;
  readonly byteLength: number;
  copyTo(destination: BufferSource): void;
}
export interface AudioEncoderConfigLike {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
  opus?: { frameDuration?: number; signal?: "auto" | "music" | "voice" };
}
export interface AudioDataInitLike {
  format: "f32-planar";
  sampleRate: number;
  numberOfFrames: number;
  numberOfChannels: number;
  timestamp: number;
  data: Float32Array;
}
export interface AudioDataLike { close(): void }
export interface AudioDataConstructorLike {
  new(init: AudioDataInitLike): AudioDataLike;
}
export interface AudioEncoderLike {
  readonly state: "unconfigured" | "configured" | "closed";
  readonly encodeQueueSize?: number;
  configure(config: AudioEncoderConfigLike): void;
  encode(data: AudioDataLike): void;
  close(): void;
}
export interface AudioEncoderConstructorLike {
  new(init: { output: (chunk: AudioChunkLike) => void; error: (error: DOMException) => void }): AudioEncoderLike;
  isConfigSupported(config: AudioEncoderConfigLike): Promise<{ supported: boolean }>;
}
