# LanCast LAN protocol, version 1

LanCast uses a single TCP connection from the Windows sender to the TV receiver on port **8989**. NSD/mDNS and a UDP beacon on **8988** are for discovery only; neither transports media. The protocol is local-network software, not an Internet-facing service. It does not use a relay or cloud signaling service.

## Packet framing

Each packet consists of a 20-byte big-endian header followed by exactly the declared payload bytes:

| Offset | Size | Meaning |
| --- | ---: | --- |
| 0 | 4 | ASCII `LCST` magic (`0x4c435354`) |
| 4 | 1 | Protocol version (`1`) |
| 5 | 1 | Message type |
| 6 | 2 | Message-specific flags; bit 0 marks a VIDEO keyframe or a Windows-originated PING/PONG |
| 8 | 8 | Presentation timestamp in microseconds, unsigned on the wire |
| 16 | 4 | Payload length in bytes |
| 20 | variable | Payload |

The current implementation caps an individual payload at 8 MiB; the receiver applies tighter limits to media (4 MiB per video access unit and 256 KiB per audio packet). Receivers must reject invalid magic, unsupported versions, unrepresentable timestamps, oversized payload lengths, unknown message types, invalid dimensions, and unsupported media formats before decoding media. Packet fields are big-endian. PCM sample data is signed 16-bit little-endian. The Windows sender uses one monotonic microsecond timeline for video and audio; the TV bounds its playback queue and uses timestamps to reject stale/out-of-order PCM chunks. For `PING`, the timestamp belongs only to the endpoint that initiated that ping and must be echoed unchanged in `PONG`. Flag bit 0 is set for a Windows-originated ping and clear for an Android TV-originated ping; the receiver echoes the flag so a `PONG` can be matched to its origin even if separate device clocks happen to have similar values. Each endpoint measures the round trip with its own local monotonic clock; clock values from different devices are never compared. The UI reports half the measured RTT as an approximate one-way estimate, not a guaranteed media latency.

## Message types

| Type | Name | Payload |
| ---: | --- | --- |
| 1 | `HELLO` | UTF-8 JSON containing a four-digit `pin`, client name, and protocol version |
| 2 | `ACCEPT` | UTF-8 status text after a successful PIN check |
| 3 | `REJECT` | UTF-8 reason for a failed pairing attempt |
| 4 | `CONFIG` | UTF-8 JSON stream description |
| 5 | `VIDEO` | One H.264 Annex-B encoded access unit. Set header flag bit 0 for keyframes. |
| 6 | `AUDIO` | PCM16 little-endian interleaved stereo, 48 kHz; audio can be absent when loopback capture is unavailable or disabled. |
| 7 | `PING` | Empty payload; either endpoint may send it. Bit 0 of flags is set for Windows-originated probes and clear for TV-originated probes. |
| 8 | `PONG` | Empty payload; timestamp and flags are echoed unchanged so the originator can measure RTT locally. |
| 9 | `DISCONNECT` | Empty payload; sender is ending the session. |
| 10 | `ERROR` | UTF-8 error text. |

A `CONFIG` payload contains `width`, `height`, `videoCodec` (`h264`), `audioCodec` (`pcm_s16le`), `audioSampleRate` (48000), `audioChannels` (2), `fps`, `bitrateMbps`, and `systemAudio`. Width and height must be even and between 64 and 4096. H.264 SPS/PPS data is carried in the encoder’s Annex-B output/keyframes. The receiver decodes with Android `MediaCodec` to a `SurfaceView`; audio is written to `AudioTrack`.

## Pairing and security

The receiver displays a four-digit PIN. The sender sends it in the first `HELLO` packet; the receiver accepts or rejects the connection, rotates the PIN every 15 minutes, and temporarily rate-limits repeated failed attempts. The protocol is not encrypted. A short PIN is a convenience against accidental connections, not strong authentication against a hostile person on the same LAN. Do not expose port 8989 to the public Internet or use LanCast on an untrusted network. The PIN is never written to application logs.

## Discovery and USB

- Android advertises `_lancast._tcp.` through NSD and sends a small JSON UDP beacon to broadcast port 8988.
- The Windows app listens for the UDP beacon and queries mDNS. Discovery may fail across subnets, guest networks, firewalls, or Wi-Fi access-point isolation; manual IP and PIN remain available.
- For a TV app listening on device port 8989, the USB flow uses `adb forward tcp:8989 tcp:8989`, then connects the sender to `127.0.0.1:8989`. `adb reverse` maps connections in the opposite direction and is not used for this flow.
