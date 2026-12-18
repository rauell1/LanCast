export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;
/** 20 ms at 48 kHz. */
export const OPUS_FRAME_SAMPLES = 960;

/**
 * AudioWorklet processor source that packs 20 ms (960-sample) stereo float32 planar frames
 * off the main renderer thread, avoiding ScriptProcessorNode's main-thread jank and 42 ms delay.
 */
export const PCM_WORKLET_SOURCE = `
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

/** Interleaves planar stereo float samples into 16-bit little-endian PCM. */
export function planarFloatToPcm16(planar: Float32Array, frames: number): Uint8Array {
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

/** Interleaves planar stereo float samples into 24-bit little-endian PCM. */
export function planarFloatToPcm24(planar: Float32Array, frames: number): Uint8Array {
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
