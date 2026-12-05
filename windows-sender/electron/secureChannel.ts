import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { p256 } from "@noble/curves/p256";
import { sha256 } from "@noble/hashes/sha256";
import { concatBytes, encodeHeader, HEADER_SIZE } from "../shared/protocol";

/**
 * SPAKE2 (RFC 9382) over P-256 with SHA-256, HKDF and HMAC, plus AES-256-GCM packet sealing.
 *
 * The four-digit PIN (or a 256-bit trust token issued by the TV after a successful PIN pairing)
 * is the shared password. SPAKE2 means a passive listener learns nothing about the PIN, and an
 * active attacker gets exactly one guess per connection attempt, which the TV rate-limits.
 */
export const SPAKE2_CONTEXT = "LanCast-SPAKE2-P256-SHA256-v2";
export const TAG_LENGTH = 16;
const Point = p256.ProjectivePoint;
type CurvePoint = InstanceType<typeof Point>;
const CURVE_ORDER = p256.CURVE.n;

// RFC 9382 section 6, P-256 constants (compressed SEC1 encodings).
export const M_HEX = "02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f";
export const N_HEX = "03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49";
const M = Point.fromHex(M_HEX);
const N = Point.fromHex(N_HEX);
const M_BYTES = hexToBytes(M_HEX);
const N_BYTES = hexToBytes(N_HEX);

export type AuthMode = "pin" | "token";
export type Role = "sender" | "receiver";

export interface SessionKeys {
  senderToReceiverKey: Uint8Array;
  receiverToSenderKey: Uint8Array;
  senderToReceiverNonce: Uint8Array;
  receiverToSenderNonce: Uint8Array;
}

export interface Spake2Result {
  confirmSender: Uint8Array;
  confirmReceiver: Uint8Array;
  keys: SessionKeys;
}

/** Maps the password to a scalar in [1, n - 1]. */
export function passwordScalar(mode: AuthMode, password: Uint8Array): bigint {
  const digest = sha256(concatBytes(utf8(SPAKE2_CONTEXT), new Uint8Array([0]), utf8(mode), new Uint8Array([0]), password));
  return (bytesToBigInt(digest) % (CURVE_ORDER - 1n)) + 1n;
}

export function randomScalar(): bigint {
  // 48 random bytes reduced mod (n - 1) keeps the bias below 2^-128.
  return (bytesToBigInt(randomBytes(48)) % (CURVE_ORDER - 1n)) + 1n;
}

/** One side of a SPAKE2 exchange. The sender plays role A (uses M), the receiver role B (uses N). */
export class Spake2Party {
  private readonly w: bigint;
  private readonly scalar: bigint;
  readonly publicShare: Uint8Array;

  constructor(readonly role: Role, mode: AuthMode, password: Uint8Array, scalar: bigint = randomScalar()) {
    if (scalar <= 0n || scalar >= CURVE_ORDER) throw new RangeError("Invalid SPAKE2 scalar");
    this.w = passwordScalar(mode, password);
    this.scalar = scalar;
    const blind = role === "sender" ? M : N;
    this.publicShare = Point.BASE.multiply(scalar).add(blind.multiply(this.w)).toRawBytes(false);
  }

  /** Derives the confirmation MACs and session keys from the peer's public share. */
  finish(peerShare: Uint8Array, senderId: string, receiverId: string): Spake2Result {
    const peer = decodePoint(peerShare);
    const unblind = this.role === "sender" ? N : M;
    const shared = peer.subtract(unblind.multiply(this.w)).multiply(this.scalar);
    if (shared.equals(Point.ZERO)) throw new Error("SPAKE2 produced an invalid shared point");
    const shareA = this.role === "sender" ? this.publicShare : peerShare;
    const shareB = this.role === "sender" ? peerShare : this.publicShare;
    const transcript = concatBytes(
      lengthPrefixed(utf8(senderId)),
      lengthPrefixed(utf8(receiverId)),
      lengthPrefixed(M_BYTES),
      lengthPrefixed(N_BYTES),
      lengthPrefixed(shareA),
      lengthPrefixed(shareB),
      lengthPrefixed(shared.toRawBytes(false)),
      lengthPrefixed(bigIntToBytes(this.w, 32)),
    );
    const transcriptHash = sha256(transcript);
    const ke = transcriptHash.slice(0, 16);
    const ka = transcriptHash.slice(16, 32);
    const confirmationKeys = hkdf(ka, new Uint8Array(0), "ConfirmationKeys", 32);
    const keyMaterial = hkdf(ke, transcriptHash, "LanCast v2 session keys", 72);
    return {
      confirmSender: hmac(confirmationKeys.slice(0, 16), transcript),
      confirmReceiver: hmac(confirmationKeys.slice(16, 32), transcript),
      keys: {
        senderToReceiverKey: keyMaterial.slice(0, 32),
        receiverToSenderKey: keyMaterial.slice(32, 64),
        senderToReceiverNonce: keyMaterial.slice(64, 68),
        receiverToSenderNonce: keyMaterial.slice(68, 72),
      },
    };
  }
}

/** Seals or opens packets for one direction. Nonce = 4-byte prefix + 8-byte big-endian counter. */
export class PacketCipher {
  private counter = 0n;

  constructor(private readonly key: Uint8Array, private readonly noncePrefix: Uint8Array) {
    if (key.byteLength !== 32 || noncePrefix.byteLength !== 4) throw new RangeError("Invalid packet cipher parameters");
  }

  /** Returns the complete wire packet (header + ciphertext + tag). */
  seal(type: number, flags: number, timestampUs: number, plaintext: Uint8Array): Uint8Array {
    const header = encodeHeader(type, flags, timestampUs, plaintext.byteLength + TAG_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", this.key, this.nextNonce(), { authTagLength: TAG_LENGTH });
    cipher.setAAD(header);
    const body = concatBytes(cipher.update(plaintext), cipher.final(), cipher.getAuthTag());
    return concatBytes(header, body);
  }

  open(header: Uint8Array, sealed: Uint8Array): Uint8Array {
    if (header.byteLength !== HEADER_SIZE || sealed.byteLength < TAG_LENGTH) throw new Error("Encrypted packet is truncated");
    const decipher = createDecipheriv("aes-256-gcm", this.key, this.nextNonce(), { authTagLength: TAG_LENGTH });
    decipher.setAAD(header);
    decipher.setAuthTag(sealed.subarray(sealed.byteLength - TAG_LENGTH));
    try {
      return concatBytes(decipher.update(sealed.subarray(0, sealed.byteLength - TAG_LENGTH)), decipher.final());
    } catch {
      throw new Error("Encrypted packet failed authentication");
    }
  }

  private nextNonce(): Uint8Array {
    const nonce = new Uint8Array(12);
    nonce.set(this.noncePrefix, 0);
    new DataView(nonce.buffer).setBigUint64(4, this.counter, false);
    this.counter += 1n;
    return nonce;
  }
}

export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function decodePoint(bytes: Uint8Array): CurvePoint {
  let point: CurvePoint;
  try {
    point = Point.fromHex(bytes);
    point.assertValidity();
  } catch {
    throw new Error("Peer sent an invalid SPAKE2 share");
  }
  if (point.equals(Point.ZERO)) throw new Error("Peer sent an invalid SPAKE2 share");
  return point;
}

export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, length: number): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", ikm, salt, utf8(info), length));
}

export function hmac(key: Uint8Array, data: Uint8Array): Uint8Array {
  return new Uint8Array(createHmac("sha256", key).update(data).digest());
}

function lengthPrefixed(value: Uint8Array): Uint8Array {
  const prefix = new Uint8Array(8);
  new DataView(prefix.buffer).setBigUint64(0, BigInt(value.byteLength), true);
  return concatBytes(prefix, value);
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error("Invalid hex value");
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  return bytes.byteLength === 0 ? 0n : BigInt(`0x${bytesToHex(bytes)}`);
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  return hexToBytes(value.toString(16).padStart(length * 2, "0"));
}
