# Changelog

All notable changes to LanCast are listed here. Versions follow [Semantic Versioning](https://semver.org/).

## [2.0.7] 2026-12-18

### Security
- **Updates are checked against the release's checksums before they run.** The PC app downloads `SHA256SUMS.txt` from the same GitHub release first, hashes the installer while it downloads, and deletes it without running it if the hash does not match, the checksum file is missing, or it has no entry for the file (`updater.ts`). This catches a corrupted or swapped download. It does not protect against a compromised release, which would come with a matching checksum; Windows code signing is still on the roadmap for that.

### Fixed
- **The TV went silent without saying why.** If the TV's Opus decoder or audio output failed mid-stream, video carried on with no sound and no message. The TV now shows what stopped, for example "Audio: Opus decoder stopped (...); video continues" (`AudioStreamPlayer.kt`).
- **The TV said "Clipboard synced" even when it could not set the clipboard.** It now says when the copy failed.
- **TV security errors keep their cause.** A packet that fails authentication or a malformed pairing share now carries the original cipher or decoding error, which helps when reading crash and debug logs. The TV app's lint baseline drops from 429 to 421 entries.

### Changed
- **The sender has no lint warnings, and CI now fails on new ones** (`oxlint --deny-warnings`). Errors that wrap another error keep it as `cause`, so logs show the original failure. The launch auto-connect always uses the current PIN and settings (`useEffectEvent`). Settings refs are updated after each render commits instead of during render. The command palette mounts fresh each time it opens instead of resetting itself in effects. Four warnings that are false positives or intended effects are suppressed in place, each with its reason.

## [2.0.6] 2026-12-18

### Security
- **The LAN web page on port 8991 gave away its own access token.** `/` and `/remote` were served to anyone on the network without a token, but the page contains the token, so any device on the same Wi-Fi could read it and then write to the PC's clipboard, pause or mute the cast, and send input events. The page now needs the token too (from the link or QR code in the PC app), tokens are 128-bit random values instead of 6-digit `Math.random()` numbers, comparisons are constant-time, an address is locked out for a minute after 10 wrong tokens, and the page sends `no-referrer`, `nosniff` and `DENY` framing headers (`lanWebReceiverServer.ts`).
- **Update downloads and help links were checked before URL normalisation.** A URL such as `.../LanCast/releases/download/../../../other/repo/...` passed the check, but was then fetched from another repository and run as the installer. URLs are now parsed and normalised first, and encoded or backslash path tricks are refused (`updater.ts`, `main.ts`).

### Added
- **The TV explains a black screen.** When a stream is set up but no picture appears, LanCast TV now says why, on screen, even with the stats bar hidden: either **no video is arriving from the PC** (with a hint to update the PC app or switch to TCP) or **video is arriving but this TV can't decode it** (with a hint to choose H.264 or a lower resolution). A still desktop that sends few frames is not treated as a problem, and neither is a pause (`VideoStallDetector.kt`, unit tested).
- **The PC shows the TV's diagnosis too.** The TV includes its verdict in its STATS messages, and the PC app shows the same advice as a notice while casting.
- **Copy diagnostics** (next to the telemetry chart, and in `Ctrl+K`): copies a short plain-text report for bug reports, covering the app and OS version, connection and transport, stream settings, the last 10 seconds of sender stats and the TV's stats. It leaves out the PIN, keys, trust tokens, the TV's address, name and ID, window titles, clipboard text and screen content (`src/diagnostics.ts`, unit tested).

### Changed
- **Media / APK drop is removed from LAN Tools.** It only ever sent the file's name and size, never the file. The phone remote page now says its trackpad is a preview that doesn't move the PC cursor.
- **Linting in CI.** The sender is linted with oxlint (`npm run lint`), which replaces the old `lint` script that only ran `tsc`. typescript-eslint does not support TypeScript 7 yet. The TV app runs detekt with a baseline of the 429 findings that existed when it was added, almost all magic numbers, long lines and long functions (`app/detekt.yml` lets Compose functions use PascalCase names and long parameter lists), so only new findings fail the build. One unused constant (`STATS_WINDOW_NS`) and one unused test import were removed.

### Fixed
- **Ctrl+K commands could act on stale state after a few minutes of casting.** The command list was memoised on a partial dependency list that stopped changing once the 120-point telemetry buffer was full, so, for example, **Copy diagnostics** from the palette reported old stats. The list is now built on every render (`src/app/paletteCommands.ts`).
- **Garbled sound with 5.1 / 7.1, the Cinema preset, or a media player window:** The PC always encodes stereo, but told the TV whatever channel count was selected, so the TV played stereo audio as if it were 5.1 or 7.1. The Cinema preset and the automatic Cinema profile (which switches on when you pick a VLC, YouTube, Netflix or similar window) selected 5.1 by default. The PC now always reports stereo, the surround selector is removed, and the Cinema preset and profile use high-bitrate Hi-Fi stereo instead.
- **HDR10 mode could show wrong colours:** Capture is 8-bit SDR, but HDR10 mode told the TV to decode the stream as BT.2020 / PQ. The PC now always sends and reports SDR, and the HDR selector is removed. Saved HDR10 and surround settings load as SDR stereo.

## [2.0.5] 2026-12-18

### Fixed
- **No picture or sound on the TV from the desktop app (since 1.3.0):** The renderer handed each video and audio packet to the main process over a `MessagePort` and *transferred* its buffer. Electron's `MessagePortMain` cannot receive transferred `ArrayBuffer`s and delivers such messages as `null`, so the main process dropped every media packet while the TV received only the stream settings. Buffers are now cloned instead (`preload.ts`). Unit tests could not see this because they do not run Electron.
- **Test pattern stayed selected after Refresh:** switching between the Displays and App windows tabs no longer replaces the built-in test pattern with a screen.

### Added
- **Packaged-app smoke test** (`npm run smoke:packaged`). It starts a fake TV, launches the built app with `LANCAST_SMOKE_TEST=127.0.0.1:<port>:<pin>` so it pairs and casts the test pattern by itself, and passes only when a keyframe and a steady run of video frames arrive. It runs in Windows CI on every push and on Windows, macOS and Linux before every release. The variable only accepts loopback addresses and uses a throwaway profile folder.

### Changed
- **Release notes and the app now match what LanCast really does.** The 2.0.0 notes described some features as shipped that only have their groundwork in place. They are now listed under **Not finished yet** in `README.md` and tracked in the new `ROADMAP.md`:
  - **Remote input from the TV** is a preview: the PC shows the events but does not act on them. The setting is now called **Remote input preview (from TV)**.
  - **Extend TV as 2nd wireless monitor** is removed from the source picker and the command palette, because no virtual monitor was created.
  - **Selected app only** audio and the per-app source list are removed. Audio always comes from the whole system, and the app now says that notifications go to the TV too. A saved `app-only` choice now loads as system audio.
  - **Capture engine** (Auto / DXGI Native / WebCodecs) is removed from the settings. A saved `dxgi-native` choice now loads as `auto`.
  - **Multi-TV** is no longer called "synced", because each TV keeps its own playback clock.
  - The **Capture & drivers** card reports the capture path LanCast uses, and marks the IDD and ViGEmBus drivers as detected but not used yet (`nativeCaptureBackend.ts`).
- Moved the 1.3 performance brief to `archive/LANCAST_NEXT_PROMPT.md`.

## [2.0.4] 2026-12-17

### Fixed
- **Still a black TV screen on Auto transport with some TVs:** The PC's switch from UDP to TCP never fired with a TV running LanCast TV 2.0.1, which reports neither decoded nor assembled UDP frames. Even with newer TVs, one keyframe getting through every few seconds reset the timer and kept a mostly black stream on UDP. The PC now compares, every three seconds, the video frames it sent over UDP with the frames the TV actually used (decoded frames where the TV reports them, otherwise frames that arrived minus frames discarded while waiting for a keyframe). Below a quarter, media moves to TCP. This works with every LanCast TV version, so updating only the PC app is enough (`castSession.ts`).

## [2.0.3] 2026-12-17

### Fixed
- **Blank TV screen in packaged Electron builds (`file://` video worker):** Bundled `videoWorker.ts` via Vite `?worker&inline` (self-contained `Blob` URL instead of an external `file://` module worker that Chromium blocks in packaged `.exe`/`.dmg`/`.AppImage` builds) and added a `ping`/`ready` handshake with `onerror` fallback to the main-thread `direct` GPU pipeline before transferring `processor.readable`.

## [2.0.2] 2026-12-17

### Fixed
- **Black TV screen while connected (UDP transport):** Large keyframes sent over UDP were lost when Wi-Fi dropped a run of packets. The TV only asked again for gaps among the last 16 datagrams, so the keyframe never completed and the TV discarded every following frame while it waited. The PC's safety check counted the small frames that still arrived as success, so it never moved the stream to TCP. Now:
  - The TV remembers every missing datagram and asks for it again up to four times (`UdpMediaReceiver.kt`).
  - The PC spreads large frames over a few milliseconds instead of one burst, and drops video cleanly when the link cannot keep up (`udpTransport.ts`, `castSession.ts`).
  - The PC moves media to TCP within about three seconds whenever the TV is not decoding new frames, and a paused stream no longer triggers that check (`castSession.ts`).
- **Keyframe requests in the worker encoder:** A dropped keyframe now asks the off-thread video worker for a new one, not only the main-thread encoder (`encoder.ts`).

## [2.0.1] 2026-12-17

Re-tag of 2.0.0 for the release workflow. No code changes.

## [2.0.0] 2026-12-17

### Added — Protocol v3 & Major Capabilities
- **1-Click TV Connection Flow:** Streamlined `DeviceScanner` so every discovered TV connects directly with one click, opens a clean inline auto-submitting 4-digit PIN prompt only when unpaired, and tucks IP, QR, and USB fallback methods into a quiet bottom bar.
- **Encrypted UDP Media Plane with XOR-FEC & NACK Recovery:** Added dual-plane transport (TCP control + AES-256-GCM UDP media on port `8990`) with configurable XOR Forward Error Correction (`4+1` parity) and selective NACK recovery (`udpFec.ts`, `udpTransport.ts`, `UdpMediaReceiver.kt`) to eliminate Wi-Fi TCP head-of-line stalling.
- **Two-Way HID Input (Remote Mouse & Keyboard):** Added encrypted receiver-to-sender mouse move/click/scroll and keyboard event packets (`hidInput.ts`, `hidInjector.ts`) with interactive remote mouse trackpad and keyboard capture inside the Web Receiver.
- **Virtual Wireless Display (Extend Desktop):** Added virtual monitor lifecycle management (`virtualDisplay.ts`) to extend the Windows desktop to Android TV as a secondary display alongside mirror and single-window modes.
- **Per-App Audio Routing & Hardware Capture Engine:** Added per-application WASAPI loopback audio selector (`System`, `Browser`, `Media Player`, `Game`) and DXGI/WebCodecs capture engine selector.
- **10-bit HDR10 & 5.1 / 7.1 Surround Audio:** Extended Protocol v3 negotiation and Android TV `HardwareVideoDecoder` / `AudioStreamPlayer` for 10-bit PQ HDR10 (BT.2020 / HEVC Main10 / AV1 10-bit) and multi-channel 5.1 / 7.1 surround audio.
- **Multi-TV Synced Casting:** Added `MultiCastManager` (`multiCastManager.ts`) for casting one capture/encode pipeline simultaneously to multiple trusted TVs with synchronized presentation timestamps.
- **Zero-Install LAN Web Receiver:** Added a built-in browser receiver mode (`WebReceiverView.tsx`) supporting 16:9 TV stage preview, live HUD telemetry, A/V sync offset adjustment, Pause/Mute/Fullscreen controls, and interactive remote HID mouse trackpad & keyboard capture.
- **QR Instant Pairing & WoL / HDMI-CEC Auto-Wake:** Added deterministic `lancast://pair?...` QR payloads (`qrPairing.ts`), Wake-on-LAN magic packets (`wakeOnLan.ts`), and Android TV HDMI-CEC active-source switching (`WakeCecController.kt`).
- **End-to-End Hardware Runtime Wiring (Electron & Android TV):** Wired Protocol v3 negotiation, encrypted UDP + XOR-FEC streaming (`UdpMediaTransport` / `UdpMediaReceiver.kt`), 10-bit HDR10, 5.1/7.1 surround, Multi-TV fan-out, Virtual Display, and 4-slot Bluetooth gamepad HID forwarding (`MainActivity.kt` -> `HidInputRouter`) directly into `castSession.ts`, `main.ts`, `preload.ts`, `ReceiverHandshake.kt`, and `CastReceiverServer.kt`.
- **Zero-Install LAN HTTP/SSE Server & Phone Remote (`:8991`):** Added `LanWebReceiverServer` serving a local browser receiver (`/`) and token-authenticated Phone Remote touchpad/clipboard controller (`/remote`) with scannable QR code in the **LAN Tools** studio drawer.
- **Encrypted LAN Clipboard Sync, Media/APK Drop & Auto-Switching Profiles:** Added AES-256-GCM `CLIPBOARD_SYNC` (`22`) and `MEDIA_DROP` (`23`) packets, drag-and-drop photo/video/Wi-Fi APK beaming, automatic app profile switching (`Gaming 120Hz`, `Cinema HDR10 + 5.1`, `Office`), native OS capture/driver capability probing, and shared cross-platform `protocol/test-vectors-v3.json` verified by both Node and Android JUnit tests.

### Improved — Studio UI & 10-Foot Android TV Experience
- **Three-Column Studio Dashboard:** Re-architected the desktop sender into a 3-zone topbar (`Brand + Mode Switcher | Session Status + Global Transport | Quick Actions`) and 3-column above-the-fold studio workspace (`Devices & Pairing | Sources & Live Output Monitor | Quality, Telemetry & Advanced Tabs`).
- **Live Output Monitor & Interactive Telemetry:** Added a dedicated `LivePreviewMonitor` with real-time stream controls (Pause, Mute, Keyframe, `-2M`/`+2M` bitrate), hover-scrubbing SVG `TelemetryChart` with Reset Stats, inline PIN validation, and collapsible `LAN Tools` and `Help & DRM` drawers.
- **Keyboard-First Command Palette:** Added `Ctrl+K` / `?` `CommandPalette` for instant search and execution of casting, bitrate, preset, audio, LAN server, and view actions, plus global shortcuts (`Ctrl+Shift+P`, `M`, `K`).
- **Refined 10-Foot Android TV UI:** Polished `StandbyScreen` and `CastSurfaceScreen` with crisp `10-foot` typography, QR pairing tile, Wake/CEC readiness pill, and clean live HUD overlays.

## [1.5.0]

### Improved
- **Automatic hardware A/V sync & decoder recovery:** Smoothed `AudioTrack` hardware latency into `AudioStreamPlayer.masterClockOffsetNs()` so HDMI/soundbar lip-sync adjusts automatically, and added recoverable `MediaCodec.CodecException` flush + instant keyframe request in `HardwareVideoDecoder`.
- **OLED burn-in protection:** The Android TV Privacy Shield gently dims and drifts after 90 seconds of pause to protect OLED displays.
- **Launch with Windows, minimize to tray, & per-TV profiles:** Added **Launch with Windows**, **Minimize to tray on close**, **TV remote mute control** (`CONTROL: "mute-toggle"`), and automatic per-TV saved quality profiles keyed by `receiverId`.
- **In-app release notes & cross-platform releases:** Both Windows and Android TV update prompts now preview GitHub Release notes before installing, and GitHub Releases now build macOS (`.dmg`/`.zip`) and Linux (`.AppImage`/`.deb`) desktop packages alongside Windows and Android TV.

## [1.4.0]

### Improved
- **Off-main-thread WebCodecs video worker & `contentHint`:** Moved video frame reading, pacing, scaling, and encoding into a dedicated module worker (`videoWorker.ts`) with automatic fallback, and set `videoTrack.contentHint` (`"detail"` for 30 FPS desktop/text, `"motion"` for 60/120 FPS video/gaming).
- **Adaptive resolution & FPS stepping with hysteresis:** When Wi-Fi remains congested at the bitrate floor, `AdaptiveBitrateController` steps down FPS and then resolution to protect audio continuity, then steps back up once the link stays calm.
- **Studio audio & battery awareness:** Added **Opus 510 kbps Studio** (`opus_510`) and **Lossless 24-bit PCM** (`pcm_s24le` on Android 12+ TVs), plus Electron `powerMonitor` battery detection with a one-click 30 FPS power-saving prompt on laptops.
- **Network check & troubleshooting guide:** Added a built-in **Test my network** latency check that recommends and applies the best preset, plus a dedicated [Troubleshooting Guide](https://rauell1.github.io/LanCast/troubleshooting.html) on GitHub Pages.
- **CI soak test & optional Windows code signing:** Added an automated multi-blip A/V soak test (`tests/soak.test.ts`) and optional `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` signing environment variables in `.github/workflows/release.yml`.

## [1.3.0]

### Smooth Video & Audio Pipeline
- **Zero-throttling & paced capture:** Enabled `backgroundThrottling: false` on the sender window, added capture-timestamp `FramePacer`, long GOP keyframe policy (no periodic 2-second spikes), bitrate reconfiguration without forcing keyframes, H.264 High profile preference (`avc1.6400xx`), and `MessageChannelMain` `MessagePort` zero-copy media IPC.
- **Async Android TV decoder & paced rendering:** Switched `HardwareVideoDecoder` to asynchronous `MediaCodec.Callback` on a display-priority `HandlerThread` (API 23+, keeping API 22 sync fallback), added `VideoFramePacer` adaptive jitter buffer with `releaseOutputBuffer(index, renderTimeNs)`, GOP-safe overflow flushing, `Surface.setFrameRate()` + `preferredDisplayModeId` refresh-rate matching, BT.709 color signaling, and `WifiLock` (`WIFI_MODE_FULL_LOW_LATENCY`).
- **Audio master clock & closed-loop adaptive quality:** Elevated `AudioStreamPlayer` to `THREAD_PRIORITY_URGENT_AUDIO` without blocking sleeps, added TV-to-PC `STATS` feedback (every 500 ms), `VIDEO_FRAGMENT` 32 KiB slicing so audio never stalls behind keyframes, time-bounded video send queue (~150 ms) that never drops audio, and 100 Mbps ceiling for USB/Ethernet.
- **Measurement & GitHub Pages:** Added Phase 0 TV frame-interval graph, sender stats panel, built-in A/V test pattern, secret-free JSON performance log export, TCP network impairment test harness, and a static GitHub Pages download site in `docs/index.html`.

## [1.2.9]

### Fixed
- **Hi-Fi TV audio quality:** Upgraded Opus encoding to **256 kbps full-band stereo (`signal: "music"`)**, replaced jittery wall-clock audio timestamps with sample-exact monotonic timestamps, increased Android TV `AudioTrack` buffering (`3× minBuffer` in standard music mode), and removed automatic sleep/drop jitter from normal audio playback.

### Improved
- **High-quality 1080p60 default & optional 4K switch:** Defaults to **1080p · 60 FPS · 14 Mbps** (`High Quality HD`) and hides **4K (2160p)** behind an optional **Enable 4K (2160p) mode** toggle (off by default) so non-4K TVs never get a blank display.
- **Auto-connect & auto-start on launch:** Automatically connects to your trusted TV and starts casting in high quality as soon as LanCast opens (respecting manual Stop/Disconnect, with an on/off switch in Stream quality).

## [1.2.8]

### Improved
- **TV-only audio mode (`loopbackWithMute`):** Turning **Send audio to TV only** ON automatically mutes your laptop speakers while casting audio to the TV; turning it OFF or stopping the cast automatically restores laptop speaker audio.

### Fixed
- **Black-screen app windows & stuck "Switching screen…":** Aligns encoded window dimensions to multiples of 8 (preventing GPU encoder and Android TV decoder black frames on odd window strides), automatically falls back to software H.264 if a hardware encoder errors on an unusual window, and shortens frame-wait timeouts with a clear hint when a window is minimized or DRM-protected.

## [1.2.7]

### Fixed
- **Cross-subnet / double-NAT auto-discovery:** Automatically probes previously known TV IPs and common upstream router subnets (e.g. `192.168.1.x` when the laptop is on `10.0.0.x`), prioritizes physical Wi-Fi/Ethernet adapters over virtual adapters, and raises the probe timeout to 900 ms so TVs across mesh/double-NAT home networks are discovered automatically without manual IP entry.
- **Android TV zombie-socket lockup:** Replaces the infinite `soTimeout = 0` on paired sessions with a 12-second read timeout (matching the 3-second ping cadence) so a dropped or stale connection can never wedge the TV's accept loop, and handles LAN discovery probes silently.

## [1.2.6]

### Fixed
- **Switching to secondary displays/windows while casting:** Releases the active Windows capture/loopback tracks cleanly before requesting the new display (eliminating Windows `getDisplayMedia` lock collisions and `prepare` race conditions), with non-blocking `AudioContext` teardown for fast switches.
- **App windows filling the TV screen:** Upscales smaller app windows up to the target stream height, forces Android `SurfaceView` layout/size updates whenever dimensions change, and lets you cycle `Fit / Fill / 95% Safe` with TV remote Left/Right keys.
- **Automatic session stopping:** Automatically stops casting when you close the LanCast window, lock Windows, or put the laptop to sleep; never hangs on `Stop casting`; and adds a dedicated topbar **Disconnect** button.

### Improved
- **Live preview auto-refresh:** Switching between **Displays** and **App windows** tabs automatically refreshes open windows and previews.

## [1.2.5]

### Fixed
- **TV audio playback (Opus & AudioWorklet):** Connected the Windows `AudioWorkletNode` through a zero-gain node to `AudioContext.destination` so Chromium's audio graph always pulls system loopback audio without local echo, and guarded Android TV A/V sync against timestamp divergence so audio is never silently dropped.

### Improved
- **Simpler first-time experience:** Added a live 3-step quick-start guide (`Connect TV → Pick screen/app → Start casting`), collapsed advanced stream sliders and optional USB/ADB controls behind clean toggles, and removed the default Electron menu bar.
- **Lower UI overhead:** Throttled audio level state updates to avoid unnecessary React re-renders during casting.

## [1.2.4]

### Improved
- **Full-screen app window scaling on TV:** Uses `BoxWithConstraints` exact aspect-ratio sizing plus `MediaCodec.VIDEO_SCALING_MODE_SCALE_TO_FIT` so even small or non-16:9 app windows scale smoothly to fill the TV screen.
- **Seamless make-before-break display switching:** Warms up the new display/window capture and caches encoder capability checks before stopping the active stream, cutting switch lag dramatically (100% offline).
- **Active LAN subnet auto-discovery:** Automatically scans the local subnet on port `8989` (and adds a **Scan network** button) to find any LanCast TV on the same Wi-Fi/LAN—even when routers block mDNS/UDP broadcasts or without an internet connection—and auto-fills the TV's IP.

## [1.2.3]

### Improved
- **Unified LanCast app icons:** Added multi-resolution Windows `.ico` / `.png` app, taskbar, tray, and installer icons (replacing the default Electron atom icon) and matched the Android TV launcher icon and banner to the same LanCast logo.

## [1.2.2]

### Improved
- **Direct in-app Windows updates (no browser):** Clicking **Download & Install** now streams the Windows installer/portable EXE directly inside LanCast with a live progress bar, launches it automatically, and closes the running app cleanly without opening GitHub.

## [1.2.1]

### Added
- **Visual screen & app window picker:** Live preview thumbnails for every display and application window, native app icons, `Display N` & `● ON TV` badges, quick window search/filter, automatic filtering of empty helper windows and LanCast's own window, and a privacy pill for window-only sharing.
- **Automatic GitHub Releases updates on both sides:** Both the Windows sender and Android TV receiver silently check GitHub Releases on startup; Windows offers one-click **Download & Install** directly from GitHub Releases, and Android TV highlights **Install vX.Y.Z update** on standby.
- **Live audio level meter:** Real-time audio transmission meter inside the System audio card on the Windows sender.

## [1.2.0]

### Fixes
- **Android TV IP & Wi-Fi discovery:** Uses `ConnectivityManager.getLinkProperties` (with `WifiManager` and `NetworkInterface` fallbacks) so Android 11–15 TVs reliably show their LAN IP and broadcast UDP discovery packets to both `255.255.255.255` and the local subnet broadcast address.
- **Manual IP:port input:** The desktop sender now accepts `IP:port` (for example `192.168.1.45:8989`) in the manual address box and gives a clearer message if only a port number is entered.
- **TV Wi-Fi OTA updater:** Safely handles TV boxes without the unknown-sources settings intent and lets debug builds upgrade directly to the signed release APK over Wi-Fi.

### Performance & Streaming
- **Hardware AV1 codec & 120 FPS:** Adds end-to-end hardware AV1 (`av01`) negotiation (Auto picks AV1 → H.265 → H.264), 120 FPS high-refresh streaming, and a 50 Mbps bitrate ceiling with 2 MiB socket receive buffers for 4K60 / 1080p120.
- **Zero-hop `MediaStreamTrackProcessor` capture:** Reads GPU-backed `VideoFrame` objects directly from the capture track without routing through a `<video>` element or rAF loop, falling back automatically when unavailable.
- **Opus audio compression:** Negotiates 128 kbps 48 kHz stereo Opus via `PAIR_INFO.audioCodecs` (backwards-compatible with 1.1.0 PCM peers), saving ~1.4 Mbps of bandwidth on Wi-Fi.
- **AudioWorklet capture:** Replaces deprecated `ScriptProcessorNode` with a 20 ms `AudioWorkletNode` off the main renderer thread.
- **Low-latency Android playback & decode HUD:** Enables `MediaFormat.KEY_LOW_LATENCY` (API 30+) and `KEY_PRIORITY` realtime decoding on `HardwareVideoDecoder`, `AudioTrack.PERFORMANCE_MODE_LOW_LATENCY` (API 26+) on `AudioStreamPlayer`, and tracks live decode latency (ms) and dropped frames on the TV HUD.
- **A/V sync:** Adds timestamp-based audio/video alignment and live ±50 ms sync offset controls on the TV overlay.
- **Live stream switching & 1440p / 4K:** Supports hot-swapping capture source, resolution (up to 4K), FPS, codec, and audio mid-cast without dropping the session.

### Added & Improved
- **Desktop sender UX:** Adds one-click streaming presets (Gaming 120Hz, Cinema 4K, Office, Weak Wi-Fi), live SVG bitrate & latency telemetry sparklines with link health status, persisted stream settings & last connected TV with one-click reconnect, dynamic system tray controls, global privacy-pause hotkey (`Ctrl+Shift+P`), GitHub Releases update checker, and macOS/Linux packaging targets.
- **Android TV Privacy Shield & UX:** Pausing from either the PC (`Ctrl+Shift+P`) or TV remote activates an opaque Privacy Shield hiding the frozen frame; auto-hides the cast overlay after 4.5 seconds; adds Fit / Fill / 95% overscan-safe scaling, per-PC trust revocation, custom TV display renaming, live IP/network monitoring via `ConnectivityManager.NetworkCallback`, and modern `WindowInsetsControllerCompat` fullscreen handling.

## [1.1.0]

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
