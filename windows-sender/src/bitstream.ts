import type { VideoCodecName } from "./types";

const START_CODE_4 = new Uint8Array([0x00, 0x00, 0x00, 0x01]);

/** Returns true if the buffer begins with an Annex-B start code (00 00 00 01 or 00 00 01). */
export function isAnnexB(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 1) {
    return true;
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) {
    return true;
  }
  return false;
}

/** Concatenates multiple byte arrays into a single Uint8Array. */
function joinArrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

/**
 * Extracts Annex-B framed parameter sets (SPS/PPS for H.264 avcC, or VPS/SPS/PPS for H.265 hvcC)
 * from a WebCodecs `EncodedVideoChunkMetadata.decoderConfig.description` buffer.
 * Also handles descriptions that are already Annex-B.
 */
export function extractAnnexBParameterSets(
  description: Uint8Array,
  codec: VideoCodecName,
): { parameterSets: Uint8Array | null; nalLengthSize: number } {
  if (codec === "av1" || description.byteLength < 4) {
    return { parameterSets: null, nalLengthSize: 4 };
  }
  if (isAnnexB(description)) {
    return { parameterSets: description, nalLengthSize: 4 };
  }
  if (codec === "h264") {
    // ISO/IEC 14496-15 AVCDecoderConfigurationRecord (avcC):
    // [0]=1 (version), [1]=profile, [2]=compat, [3]=level, [4]=0xFC|(lengthSizeMinusOne), [5]=0xE0|numSps
    if (description.byteLength < 7 || description[0] !== 1) {
      return { parameterSets: null, nalLengthSize: 4 };
    }
    const nalLengthSize = (description[4] & 0x03) + 1;
    const parts: Uint8Array[] = [];
    let offset = 5;
    const numSps = description[offset++] & 0x1f;
    for (let i = 0; i < numSps; i++) {
      if (offset + 2 > description.byteLength) return { parameterSets: null, nalLengthSize };
      const len = (description[offset] << 8) | description[offset + 1];
      offset += 2;
      if (len <= 0 || offset + len > description.byteLength) return { parameterSets: null, nalLengthSize };
      parts.push(START_CODE_4, description.subarray(offset, offset + len));
      offset += len;
    }
    if (offset < description.byteLength) {
      const numPps = description[offset++];
      for (let i = 0; i < numPps; i++) {
        if (offset + 2 > description.byteLength) break;
        const len = (description[offset] << 8) | description[offset + 1];
        offset += 2;
        if (len <= 0 || offset + len > description.byteLength) break;
        parts.push(START_CODE_4, description.subarray(offset, offset + len));
        offset += len;
      }
    }
    return { parameterSets: parts.length > 0 ? joinArrays(parts) : null, nalLengthSize };
  }

  // ISO/IEC 14496-15 HEVCDecoderConfigurationRecord (hvcC):
  // Header is 23 bytes: [0]=1, [21]=0xFC|(lengthSizeMinusOne), [22]=numOfArrays
  if (description.byteLength < 23 || description[0] !== 1) {
    return { parameterSets: null, nalLengthSize: 4 };
  }
  const nalLengthSize = (description[21] & 0x03) + 1;
  const numArrays = description[22];
  let offset = 23;
  const parts: Uint8Array[] = [];
  for (let a = 0; a < numArrays; a++) {
    if (offset + 3 > description.byteLength) break;
    offset += 1; // array_completeness + NAL_unit_type
    const numNalus = (description[offset] << 8) | description[offset + 1];
    offset += 2;
    for (let n = 0; n < numNalus; n++) {
      if (offset + 2 > description.byteLength) break;
      const len = (description[offset] << 8) | description[offset + 1];
      offset += 2;
      if (len <= 0 || offset + len > description.byteLength) break;
      parts.push(START_CODE_4, description.subarray(offset, offset + len));
      offset += len;
    }
  }
  return { parameterSets: parts.length > 0 ? joinArrays(parts) : null, nalLengthSize };
}

/**
 * Converts a length-prefixed AVCC/HVCC access unit to Annex-B start-code framing.
 * Returns null if lengths do not cleanly partition the buffer.
 */
export function convertLengthPrefixedToAnnexB(bytes: Uint8Array, nalLengthSize = 4): Uint8Array | null {
  if (nalLengthSize < 1 || nalLengthSize > 4 || bytes.byteLength <= nalLengthSize) return null;
  const parts: Uint8Array[] = [];
  let offset = 0;
  while (offset + nalLengthSize <= bytes.byteLength) {
    let len = 0;
    for (let i = 0; i < nalLengthSize; i++) {
      len = (len * 256) + bytes[offset + i];
    }
    offset += nalLengthSize;
    if (len <= 0 || offset + len > bytes.byteLength) return null;
    parts.push(START_CODE_4, bytes.subarray(offset, offset + len));
    offset += len;
  }
  if (offset !== bytes.byteLength || parts.length === 0) return null;
  return joinArrays(parts);
}

/** Checks whether an Annex-B bitstream already carries an SPS NAL unit (type 7 for H.264, type 33 for H.265). */
export function hasAnnexBSps(bytes: Uint8Array, codec: VideoCodecName): boolean {
  if (codec === "av1") return true;
  for (let i = 0; i + 4 < bytes.byteLength; i++) {
    let headerIndex = -1;
    if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 0 && bytes[i + 3] === 1) {
      headerIndex = i + 4;
      i += 3;
    } else if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      headerIndex = i + 3;
      i += 2;
    }
    if (headerIndex >= 0 && headerIndex < bytes.byteLength) {
      if (codec === "h264") {
        const nalType = bytes[headerIndex] & 0x1f;
        if (nalType === 7) return true;
      } else if (codec === "h265") {
        const nalType = (bytes[headerIndex] >> 1) & 0x3f;
        if (nalType === 33) return true;
      }
    }
  }
  return false;
}

/**
 * Guarantees Android MediaCodec receives valid Annex-B framing with inline SPS/PPS (or VPS/SPS/PPS)
 * on every H.264 / H.265 keyframe, even on Windows 11 hardware MFT drivers that emit AVCC/HVCC
 * or omit inline parameter sets.
 */
export function normalizeEncodedChunk(
  chunkBytes: Uint8Array,
  isKeyFrame: boolean,
  codec: VideoCodecName,
  cachedParameterSets?: Uint8Array | null,
  nalLengthSize = 4,
): Uint8Array {
  if (codec === "av1" || chunkBytes.byteLength === 0) return chunkBytes;
  let annexB = chunkBytes;
  if (!isAnnexB(chunkBytes)) {
    const converted = convertLengthPrefixedToAnnexB(chunkBytes, nalLengthSize);
    if (converted) annexB = converted;
  }
  if (isKeyFrame && cachedParameterSets && cachedParameterSets.byteLength > 0 && !hasAnnexBSps(annexB, codec)) {
    return joinArrays([cachedParameterSets, annexB]);
  }
  return annexB;
}

/** Normalizes any WebCodecs description value (ArrayBuffer or ArrayBufferView) to Uint8Array. */
export function toUint8Array(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}
