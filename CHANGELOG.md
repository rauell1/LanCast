# Changelog

All notable changes to LanCast are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## [1.1.0] (unreleased)

### Security
- New protocol version 2. Pairing now uses SPAKE2 over P-256 with the TV's PIN, so the PIN never crosses the network and cannot be guessed offline from captured traffic.
- Every packet after pairing is encrypted and authenticated with AES-256-GCM; replayed, reordered or modified packets end the session.
- Version 1 apps are refused with a clear message asking the user to update.

### Added
- Remembered TVs: after one PIN pairing, a PC receives a trust token and reconnects without the PIN. Tokens are stored with Windows DPAPI on the PC and in private storage on the TV, and either side can forget them.
- Adaptive quality: the sender lowers the bitrate when frames back up or latency spikes and raises it again when the link is calm, up to the chosen maximum.
- Automatic reconnect: a dropped link is restored within about 30 seconds without stopping capture, then the stream setup and a keyframe are resent.
- H.265 (HEVC) streaming when the PC has a hardware encoder and the TV can decode it, with a codec picker (Auto, H.264, H.265).
- TV remote shortcuts: Play/Pause pauses the cast, Up and Down change quality, OK toggles the stats bar, Mute mutes.
- The TV asks the PC for a keyframe when it has to skip frames, so the picture recovers faster.
- Stable receiver id in mDNS TXT records and the UDP beacon, so discovered TVs show as trusted.
- `gradlew` and `gradlew.bat` launchers that download a checksum-verified Gradle 8.7.
- Shared cross platform test vectors in `protocol/test-vectors-v2.json`.

### Changed
- Android `targetSdk` raised to 35 (Android 15).
- React upgraded to 19.
- Release builds derive the Android `versionCode` from the tag and match the Windows app version to the tag.

## [1.0.0]

- First release: Android TV receiver and Windows sender with Wi-Fi and USB/ADB casting, H.264 video, PCM audio, discovery and a GitHub Releases updater.
