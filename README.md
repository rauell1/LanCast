# LanCast

[![Android TV build](https://github.com/rauell1/LanCast/actions/workflows/build-android-tv.yml/badge.svg)](https://github.com/rauell1/LanCast/actions/workflows/build-android-tv.yml)
[![Windows build](https://github.com/rauell1/LanCast/actions/workflows/build-windows.yml/badge.svg)](https://github.com/rauell1/LanCast/actions/workflows/build-windows.yml)
[![Latest release](https://img.shields.io/github/v/release/rauell1/LanCast?include_prereleases&sort=semver)](https://github.com/rauell1/LanCast/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<div align="justify">

LanCast is an open source, local network screen and audio casting suite. It has a Kotlin and Jetpack Compose receiver for Android TV and an Electron, React and TypeScript sender for Windows 10 and 11. The sender connects straight to a TV on the same LAN, or through an authorized USB/ADB forward. There is no cloud relay, account, subscription or Google Play Services dependency, and since version 1.1.0 every session is encrypted end to end.

</div>

## Features

- **Encrypted casting (Protocol v2 & v3).** Pairing uses SPAKE2 (RFC 9382) with the TV's PIN or QR code, and every packet after that is sealed with AES-256-GCM. Someone else on the Wi-Fi cannot watch the stream or guess the PIN offline.
- **UDP + XOR-FEC low-latency transport.** Dual-plane transport pairs a reliable TCP control channel (`8989`) with an encrypted UDP media channel (`8990`) featuring XOR Forward Error Correction and NACK recovery to prevent Wi-Fi head-of-line stalls.
- **AV1 / H.265 / H.264 & Hi-Fi audio.** Hardware-accelerated AV1, H.265 and H.264 up to 4K 120 FPS, with stereo Opus up to 510 kbps or lossless 24-bit PCM. Audio is captured from the whole system; per-app audio, surround and HDR10 are [planned](ROADMAP.md).
- **Multi-TV & Zero-Install Web Receiver.** Send one encoded stream to several TVs at once (each TV plays it independently, so they can drift slightly apart), or open LanCast's built-in LAN Web Receiver directly in any smart TV, tablet, or laptop browser.
- **QR Pairing, Remembered TVs & WoL / HDMI-CEC.** Pair via 4-digit PIN or QR code, reconnect automatically to trusted TVs, and wake sleeping TVs via Wake-on-LAN and HDMI-CEC active source switching.
- **Studio Sender Dashboard & Command Palette (`Ctrl+K`).** Three-column studio workspace with live output preview monitor, hover-scrubbing bitrate/latency telemetry, per-TV profiles, and keyboard-first shortcuts (`Ctrl+K`, `Ctrl+Shift+P`, `M`, `K`).
- **Wi-Fi, Ethernet, USB/ADB & Built-in Updates.** Automatic mDNS/UDP discovery, manual IP entry, USB/ADB port forwarding and APK sideloading, and in-app GitHub Releases updates on desktop and Android TV.

### Not finished yet

<div align="justify">

Some 2.0 release notes described these as shipped, but they are not working yet. The groundwork is in the code, and [ROADMAP.md](ROADMAP.md) tracks the rest.

</div>

- **Remote input from the TV (mouse, keyboard, gamepad).** The TV sends encrypted `HID_INPUT` events and the sender decodes and lists them as a preview, but it does not move the mouse, type or create a virtual gamepad on the PC.
- **Extend the desktop to the TV (virtual display).** The sender can detect an installed Windows IDD virtual display driver but does not create or capture a virtual monitor. Cast a display or window instead.
- **Per-app audio.** Only whole-system audio is captured, so notifications and other sounds go to the TV too.
- **HDR10.** Capture is 8-bit SDR, so the stream is always SDR. The TV side can already play HDR10, but the PC cannot capture HDR yet.
- **5.1 / 7.1 surround.** Audio is always encoded as stereo. The TV side can already play surround, but the PC cannot capture or encode it yet.
- **Native DXGI capture engine.** Capture always uses Electron desktop capture with WebCodecs encoding.
- **Media and APK drop.** Only the file's name and size were ever sent to the TV, never the file, so the drop card has been removed for now.
- **Clock-synchronised Multi-TV playback.** Multi-TV sends the same stream to every TV, but each TV keeps its own playback clock.

## Download

<div align="justify">

Get the latest build from [GitHub Releases](https://github.com/rauell1/LanCast/releases). Each release has signed TV APKs (`LanCast-TV-universal.apk`, plus `arm64-v8a` and `armeabi-v7a` builds), a Windows installer and a portable Windows EXE, macOS and Linux packages, and a `SHA256SUMS.txt` file for checking downloads. Protocol v3 peers remain backward-compatible with Protocol v2 peers.

</div>

> **Content protection:** screen capture cannot capture every application. DRM or HDCP protected video may appear black or be unavailable to Windows capture APIs. LanCast does not bypass or defeat DRM, HDCP, Widevine, or any streaming service's protection. Use the service's own TV app or another authorized route for protected content.

## Project layout

- `android-tv-receiver/`: the Android TV app (API 22 and newer). Jetpack Compose 10-foot UI with D-pad navigation, NSD/UDP discovery, TCP + UDP/XOR-FEC receiver, SPAKE2 pairing and AES-GCM decryption, hardware AV1/H.265/H.264 + HDR10 decoding to a `SurfaceView`, Opus/PCM/Surround playback through `AudioTrack`, HDMI-CEC wake, and a GitHub Releases updater.
- `windows-sender/`: the desktop sender and built-in Web Receiver. Locked down Electron IPC + browser studio fallback, React 19 + TypeScript studio dashboard, screen/window selection, WebCodecs AV1/H.265/H.264 encoding with adaptive bitrate, system loopback audio, multi-TV fan-out, Wake-on-LAN, and optional ADB forwarding and sideloading.
- `protocol/`: shared cross platform test vectors that both apps check in their test suites.
- `.github/workflows/`: Android and Windows build workflows and a tag driven release workflow.
- [`PROTOCOL.md`](PROTOCOL.md): the Protocol v2/v3 wire format, UDP/FEC media plane, HID input, handshake, encryption and limitations.
- [`CHANGELOG.md`](CHANGELOG.md): what changed in each release.

## Compatibility

<div align="justify">

The receiver targets `minSdk 22`, `compileSdk 35` and `targetSdk 35` (Android 15), with universal and ARM APKs (`armeabi-v7a` and `arm64-v8a`). It uses Android's native `MediaCodec`, `SurfaceView` and `AudioTrack`, not a WebView or Google Play Services. H.264 and H.265 profile support, frame rate, Wi-Fi performance and audio support vary by TV box.

The Windows sender captures the selected display or window through Electron display capture and encodes with WebCodecs. It prefers hardware encoding, falls back to a software H.264 encoder, and reports an error if no encoder is available. H.265 is only used with a hardware encoder. System audio uses Electron's Windows loopback capture when the system provides it. Browser windows can be selected as windows; isolated browser tab capture is not offered.

If unprotected browser video is black, the Chrome or Edge setting **System and performance, Use graphics acceleration when available** and a browser restart may help with a driver issue. This is not a DRM workaround.

Bluetooth is not used for video; it does not have the bandwidth. A display plugged into the laptop by HDMI is a direct physical display: use the Windows `Win + P` panel or the sender's **HDMI help** button instead.

</div>

## Wi-Fi setup

1. Install a LanCast TV APK on the Android TV box (allow sideloading if Android asks).
2. Open **LanCast TV** and keep it open. It shows its LAN IP, TCP port `8989`, the pairing PIN, and the Wi-Fi name when Android exposes it. Newer Android versions may hide the Wi-Fi name without location permission, which LanCast does not request.
3. Put the TV and laptop on the same Wi-Fi or LAN. In the Windows app, pick the discovered TV or type its IP, then enter the four-digit PIN. Leave **Remember this TV** ticked to skip the PIN next time.
4. Choose a screen or window, adjust resolution, frame rate, maximum bitrate, codec and audio, then select **Start casting**.
5. If discovery is blocked, use the IP shown on the TV. Windows Firewall may ask to allow LanCast on a private network; allow it only on networks you trust.

<div align="justify">

Discovery may not cross subnets or guest Wi-Fi, and router "AP/client isolation" can block devices even on the same Wi-Fi name. In those cases use a trusted LAN without isolation, the manual address, or USB mode.

</div>

## USB/ADB setup

1. Enable developer options and USB debugging on the TV, connect it to the laptop with a data capable USB cable, and accept the debugging prompt on the TV. Some TVs also need an "install via USB" developer option.
2. Install Android Platform Tools and make sure `adb` is on `PATH`, or set `ADB_PATH`. `ANDROID_SDK_ROOT` and `ANDROID_HOME` are also checked.
3. Refresh the USB list in LanCast. **Install APK…** runs `adb install -r`, detects the release or debug package name, and opens the TV app.
4. Keep LanCast TV open, enter the PIN (not needed for a remembered TV), and choose **Connect via USB**. LanCast runs `adb forward tcp:8989 tcp:8989` and connects to `127.0.0.1:8989`. Disconnecting removes the forward.

<div align="justify">

Without ADB, copy the universal APK to a USB drive, open it with the TV's file manager and approve the install. USB mode is not literally zero lag: it avoids Wi-Fi but still depends on encoding and decoding speed.

</div>

## TV remote

| Button | Action |
| --- | --- |
| Play/Pause (or Space) | Pause or resume the cast. The PC stops encoding while paused. |
| Up / Channel up | Ask the PC for 2 Mbps more maximum bitrate |
| Down / Channel down | Ask the PC for 2 Mbps less maximum bitrate |
| OK, Info or Menu | Show or hide the stats bar |
| Mute | Mute or unmute TV audio |

## Quality guidance

- **Adaptive quality** is on by default. The bitrate slider becomes a ceiling and the live bitrate is shown in the session panel.
- **2.4 GHz Wi-Fi:** start at 720p, 30 FPS and 4 to 6 Mbps. Use 540p if frames stall. A clean 5 GHz network allows higher settings.
- **1080p at 60 FPS** needs a capable encoder, a capable TV decoder and enough bandwidth. Some TV boxes cannot decode every profile or frame rate.
- **H.265** gives a better picture at the same bitrate on most hardware, which helps most on weak Wi-Fi.
- These are starting points, not guarantees. The TV overlay and the sender's session panel show live statistics.

## Security and privacy

- Capture starts only when you press **Start casting**.
- Media goes directly over the local TCP connection, encrypted with AES-256-GCM. There is no telemetry, cloud relay, account or remote server.
- Pairing uses SPAKE2 with the PIN, so the PIN never crosses the network and cannot be tested offline from captured traffic. Five wrong PINs lock pairing for 30 seconds and the PIN rotates every 15 minutes.
- Trust tokens are stored with Windows DPAPI (Electron `safeStorage`) on the PC and in app-private storage with backup disabled on the TV.
- The sender only connects to private, link-local and loopback addresses. Do not expose TCP port 8989 to the Internet.
- The only Internet access is the optional TV updater, which reads the public GitHub Releases API over HTTPS.
- See [`PROTOCOL.md`](PROTOCOL.md) for the full design and its limits.

## Build from source

### Android TV

<div align="justify">

Requirements: JDK 17 and the Android SDK (platform 35 and build tools). The repository does not commit binaries, so instead of `gradle-wrapper.jar` it ships `gradlew` and `gradlew.bat` launchers. They download the Gradle version pinned in `gradle/wrapper/gradle-wrapper.properties`, verify its SHA-256 checksum, and run it. If you generate a standard wrapper JAR yourself, the launchers use it instead.

</div>

```bash
cd android-tv-receiver
./gradlew clean :app:testDebugUnitTest :app:assembleDebug
```

On Windows use `gradlew.bat` with the same arguments. Debug APKs are written to `app/build/outputs/apk/debug/`. They are signed with the Android debug key and are for testing only.

### Windows sender

Requirements: Node.js 22.12 or newer and npm.

```powershell
cd windows-sender
npm ci
npm run typecheck
npm run lint
npm test
npm run dev
```

Package on Windows with `npm run dist:win`. The portable EXE and NSIS installer are written to `windows-sender/release/`.

## CI and releases

- `build-android-tv.yml` runs detekt, the unit tests (including the shared protocol vectors) and builds debug APKs for every push and pull request. Detekt findings that existed when it was added are listed in `android-tv-receiver/app/detekt-baseline.xml`; new ones fail the build.
- `build-windows.yml` type checks, lints (oxlint, see `windows-sender/.oxlintrc.json`) and tests the sender and builds the Windows packages.
- Pushing a tag such as `v1.1.0` runs `release.yml`, which builds signed APKs and Windows packages, writes `SHA256SUMS.txt`, and publishes a GitHub Release. Tags with a suffix such as `v1.2.0-beta.1` are published as prereleases. The Android `versionCode` is derived from the tag (`major × 10000 + minor × 100 + patch`).

The release workflow needs these repository secrets for Android signing, and stops if any is missing:

- `ANDROID_KEYSTORE_BASE64`: the release keystore file, base64 encoded.
- `ANDROID_KEYSTORE_PASSWORD`: the keystore password.
- `ANDROID_KEY_ALIAS`: the signing key alias.
- `ANDROID_KEY_PASSWORD`: the signing key password.

<div align="justify">

Keep the keystore and passwords private and backed up: a different key cannot update an installed release build. The Windows packages are not code signed unless a Windows signing certificate is configured separately. The TV updater reads releases from `rauell1/LanCast`; if the repository moves, update `GITHUB_REPOSITORY` in `android-tv-receiver/app/build.gradle.kts`.

</div>

## License

<div align="justify">

LanCast is licensed under the MIT License. Platform codecs, Electron, BouncyCastle, the noble cryptography libraries, Gradle plugins and other dependencies remain under their own licenses; review their notices before redistributing packages.

</div>
