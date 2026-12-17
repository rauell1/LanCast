# LanCast LAN protocol, version 2

<div align="justify">

LanCast uses a single TCP connection from the Windows sender to the TV receiver on port **8989**. NSD/mDNS and a UDP beacon on **8988** are for discovery only; neither carries media. The protocol is local network software, not an Internet facing service, and it uses no relay or cloud signalling.

Version 2 (LanCast 1.1.0) adds a password authenticated key exchange (SPAKE2) and encrypts everything after pairing with AES-256-GCM. Version 1 peers are refused with a message asking the user to update. Both implementations are checked against the shared vectors in [`protocol/test-vectors-v2.json`](protocol/test-vectors-v2.json).

</div>

## Packet framing

Each packet is a 20-byte big-endian header followed by exactly the declared payload bytes:

| Offset | Size | Meaning |
| --- | ---: | --- |
| 0 | 4 | ASCII `LCST` magic (`0x4c435354`) |
| 4 | 1 | Protocol version (`2`) |
| 5 | 1 | Message type |
| 6 | 2 | Message flags; bit 0 marks a VIDEO keyframe or a Windows originated PING/PONG |
| 8 | 8 | Presentation timestamp in microseconds, unsigned on the wire |
| 16 | 4 | Payload length in bytes, as sent on the wire |
| 20 | variable | Payload |

<div align="justify">

An individual payload is capped at 8 MiB. After decryption the receiver applies tighter limits: 4 MiB per video access unit, 256 KiB per audio packet, 16 KiB per CONFIG, and 4 KiB per handshake message. Receivers reject invalid magic, unsupported versions, unrepresentable timestamps, oversized lengths, unknown types, invalid dimensions, and unsupported media formats before decoding media. PCM sample data is signed 16-bit little-endian.

</div>

## Message types

| Type | Name | Direction | Sent | Payload |
| ---: | --- | --- | --- | --- |
| 1 | `HELLO` | PC to TV | clear | JSON `{protocol: 2, senderId, senderName}` |
| 11 | `PAIR_INFO` | TV to PC | clear | JSON `{receiverId, receiverName, trusted, pinLocked, codecs, audioCodecs?, features?}` |
| 12 | `PAKE` | PC to TV | clear | JSON `{auth: "pin" or "token", share, remember}` |
| 13 | `PAKE_REPLY` | TV to PC | clear | JSON `{share}` |
| 14 | `CONFIRM` | PC to TV | clear | JSON `{confirm}` (the sender's key confirmation MAC) |
| 2 | `ACCEPT` | TV to PC | sealed | JSON `{confirm, trustToken?}` |
| 3 | `REJECT` | TV to PC | clear | UTF-8 reason |
| 4 | `CONFIG` | PC to TV | sealed | JSON stream description |
| 5 | `VIDEO` | PC to TV | sealed | One H.264/H.265 Annex-B access unit or AV1 OBU frame; flag bit 0 marks keyframes |
| 6 | `AUDIO` | PC to TV | sealed | One Opus frame (48 kHz stereo), PCM24 little-endian packed stereo (`pcm_s24le`, 6 bytes/frame), or PCM16 little-endian interleaved stereo (`pcm_s16le`, 4 bytes/frame), 48 kHz |
| 7 | `PING` | both | sealed | Empty; flag bit 0 set for Windows originated probes |
| 8 | `PONG` | both | sealed | Empty; timestamp and flags echoed unchanged |
| 9 | `DISCONNECT` | both | sealed | Empty; the session is ending on purpose, so do not reconnect |
| 10 | `ERROR` | TV to PC | sealed | UTF-8 error text |
| 15 | `CONTROL` | both | sealed | JSON `{action}`: `pause`, `resume`, `quality-up`, `quality-down`, `keyframe` or `mute-toggle` (PC to TV `pause`/`resume` toggles the TV Privacy Shield) |
| 16 | `STATS` | TV to PC | sealed | JSON `{p95JitterMs, decodeMs, videoQueueDepth, audioBufferMs, audioUnderruns, droppedFrames}` sent every 500 ms for closed-loop adaptive quality |
| 17 | `VIDEO_FRAGMENT` | PC to TV | sealed | 4-byte big-endian header `[uint16 index, uint16 count]` followed by a slice of a large video frame so audio and control packets interleave between slices |
| 18 | `UDP_NEGOTIATE` | both | sealed | JSON `{udpPort, fecGroupSize, maxDatagramBytes}` activating Protocol 3 encrypted UDP media (`LCU3` datagrams with XOR-FEC parity) |
| 19 | `UDP_NACK` | TV to PC | sealed | JSON `{missingSeqs: number[]}` requesting selective retransmission of dropped UDP media shards |
| 20 | `HID_INPUT` | TV to PC | sealed | Compact binary gamepad (`kind=1`, 14 B), mouse (`kind=2`, 8 B), or keyboard (`kind=3`) event gated by host opt-in |
| 21 | `CEC_WAKE` | PC to TV | sealed | JSON `{oneTouchPlay: true}` requesting Android TV screen wake and HDMI-CEC active-source switching |

<div align="justify">

A `CONFIG` payload contains `width`, `height`, `videoCodec` (`h264`, `h265`, or `av1`), `audioCodec` (`opus`, `pcm_s24le` on Android 12+, or `pcm_s16le`), `audioSampleRate` (48000), `audioChannels` (`2`, `6` for 5.1 Surround, or `8` for 7.1 Surround), `fps` (30, 60, or 120), `bitrateMbps` (2 to 100), `systemAudio`, `audioRouting` (`"system"`, `"app-only"`, or `"off"`), `hdrMode` (`"sdr"` or `"hdr10"` with BT.2020/PQ 10-bit signaling), `transport` (`"udp-fec"` or `"tcp"`), and optional `virtualDisplay` metadata. Width and height must be even and between 64 and 4096. Parameter sets travel in the encoder's Annex-B keyframes. The sender resends `CONFIG` after a reconnect and may send it again at any time (for example on live resolution, FPS, or source switches); the TV restarts its decoder when the size, codec, or HDR mode changes.

</div>

## Pairing (SPAKE2)

<div align="justify">

LanCast uses SPAKE2 as described in RFC 9382, over the P-256 curve with SHA-256, HKDF-SHA256 and HMAC-SHA256. The sender is party A and the TV is party B. The password is either the four-digit PIN shown on the TV or, for a PC the TV already trusts, a 256-bit trust token.

</div>

1. `w = (SHA-256("LanCast-SPAKE2-P256-SHA256-v2" || 0x00 || auth || 0x00 || password) mod (n - 1)) + 1`, where `auth` is `pin` or `token` and the PIN is its four ASCII digits.
2. The sender picks a random scalar `x` and sends `pA = x·G + w·M`. The TV picks `y` and replies `pB = y·G + w·N`. `M` and `N` are the RFC 9382 P-256 constants (compressed `02886e2f…a12f` and `03d8bbd6…2b49`). Shares are uncompressed SEC1 points (65 bytes, sent as hex). Each side rejects points that are not on the curve or are the identity.
3. Both compute `K = x·(pB − w·N) = y·(pA − w·M)`.
4. The transcript `TT` is the concatenation of `senderId`, `receiverId`, `M`, `N`, `pA`, `pB`, `K` and `w` (32 bytes, big-endian), each preceded by its length as an 8-byte little-endian integer.
5. `H = SHA-256(TT)`, `Ke = H[0..16]`, `Ka = H[16..32]`. `KcA || KcB = HKDF(salt = empty, ikm = Ka, info = "ConfirmationKeys", 32)`. The sender's MAC is `HMAC(KcA, TT)` and the TV's is `HMAC(KcB, TT)`.
6. Session keys: `HKDF(salt = H, ikm = Ke, info = "LanCast v2 session keys", 72)` split into the sender to TV key (32 bytes), TV to sender key (32), sender to TV nonce prefix (4) and TV to sender nonce prefix (4).

<div align="justify">

The TV checks the sender's MAC (in `CONFIRM`) before it reveals its own (inside the sealed `ACCEPT`). A wrong PIN therefore gives an attacker exactly one online guess, which the TV counts toward its lockout (five failures lock pairing for 30 seconds, and the PIN rotates every 15 minutes). Nothing observed on the network can be used to test PIN guesses offline. The sender verifies the TV's MAC in `ACCEPT`, so a fake TV that does not know the PIN cannot complete pairing either.

</div>

## Trusted PCs

<div align="justify">

When a PIN pairing succeeds and the sender sent `remember: true`, the TV generates a random 256-bit token, stores it against the sender's `senderId`, and returns it inside the encrypted `ACCEPT`. Next time, `PAIR_INFO` reports `trusted: true` and the sender runs the same SPAKE2 exchange with `auth: "token"` and the token as the password, so no PIN is needed. Windows stores tokens with Electron `safeStorage` (DPAPI); the TV keeps them in app-private storage with backup disabled. Either side can forget them at any time; a sender whose token is refused falls back to asking for the PIN.

</div>

## Encryption

<div align="justify">

Every packet after `CONFIRM` is sealed with AES-256-GCM using the key for its direction. The 12-byte nonce is the 4-byte direction prefix followed by an 8-byte big-endian packet counter that starts at 0 and increases by one per packet. The 20-byte header is the additional authenticated data, and its length field covers the ciphertext plus the 16-byte tag. Because TCP is ordered, any replayed, dropped, reordered or modified packet fails authentication and ends the session.

</div>

## Latency measurement

<div align="justify">

For `PING`, the timestamp belongs only to the endpoint that started that ping and is echoed unchanged in `PONG`. Each endpoint measures the round trip on its own monotonic clock; clock values from different devices are never compared. The UI shows half the round trip as an approximate one-way estimate. The sender also uses it, together with socket back pressure and dropped frames, to steer adaptive bitrate.

</div>

## Discovery and USB

- Android advertises `_lancast._tcp.` through NSD with TXT entries `id` (the stable receiver id) and `proto=2`, and sends a JSON UDP beacon `{service: "lancast", version: 1, protocol: 2, id, name, ip, port}` to broadcast port 8988 every second.
- The Windows app listens for the beacon and queries mDNS. Discovery may fail across subnets, guest networks, firewalls or access point isolation; manual IP remains available.
- For USB, the sender runs `adb forward tcp:8989 tcp:8989` and connects to `127.0.0.1:8989`. The same encrypted protocol runs over the forwarded link.

## Limitations

<div align="justify">

Protocol 2 protects the stream and the pairing against other devices on the LAN, but it does not hide that a LanCast session is happening, the packet sizes, or the timing. The PIN still has only 10,000 values, so the lockout matters: do not expose port 8989 to the Internet. The PIN is never written to application logs.

</div>
