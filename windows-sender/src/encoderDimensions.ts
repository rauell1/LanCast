import type { CaptureFps, CaptureResolution } from "./types";

export type CaptureHeight = CaptureResolution;
export type CaptureFrameRate = CaptureFps;

export interface EncoderDimensions {
  width: number;
  height: number;
  macroblocksPerFrame: number;
}

/** Keeps the output within the selected H.264/HEVC level even for ultra-wide displays. */
export function calculateEncoderDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxHeight: CaptureHeight,
  fps: CaptureFrameRate,
): EncoderDimensions {
  if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new RangeError("Capture source has invalid dimensions");
  }
  if (sourceWidth < 64 || sourceHeight < 64) {
    throw new RangeError("Capture source cannot be scaled to a supported video frame size");
  }

  const maxMacroblocks = maxHeight >= 2160
    ? 36_864
    : maxHeight >= 1440
      ? (fps === 60 ? 36_864 : 22_080)
      : maxHeight === 1080
        ? (fps === 60 ? 8_704 : 8_192)
        : (fps === 60 ? 5_120 : 3_600);
  // Scale to fit the target resolution (including upscaling smaller app windows so TVs render them full-size).
  let scale = Math.min(maxHeight / sourceHeight, 4_096 / sourceWidth, 2);
  const dimensionsAtScale = (value: number): EncoderDimensions => {
    // Align to multiples of 8 so GPU encoders and Android TV hardware decoders never choke on odd window strides.
    const width = Math.max(64, Math.floor(sourceWidth * value / 8) * 8);
    const height = Math.max(64, Math.floor(sourceHeight * value / 8) * 8);
    return { width, height, macroblocksPerFrame: Math.ceil(width / 16) * Math.ceil(height / 16) };
  };

  let dimensions = dimensionsAtScale(scale);
  for (let attempt = 0; dimensions.macroblocksPerFrame > maxMacroblocks && attempt < 12; attempt++) {
    scale *= Math.sqrt(maxMacroblocks / dimensions.macroblocksPerFrame) * 0.98;
    dimensions = dimensionsAtScale(scale);
  }
  if (dimensions.width < 64 || dimensions.height < 64 || dimensions.width > 4_096 || dimensions.height > maxHeight || dimensions.macroblocksPerFrame > maxMacroblocks) {
    throw new RangeError("Capture source cannot be scaled to a supported video frame size");
  }
  return dimensions;
}
