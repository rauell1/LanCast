# LanCast

LanCast is an open-source, local-network screen and audio casting suite with a Kotlin/Jetpack Compose receiver for Android TV and an Electron/React/TypeScript sender for Windows 10/11. The sender connects directly to a receiver on the same LAN, or through an optional authorized USB/ADB forward. There is no cloud relay, account, subscription, or Google Play Services dependency.

> **Content protection:** Screen capture cannot guarantee capture of every application. DRM/HDCP-protected video may appear black or be unavailable to Windows capture APIs. LanCast does not bypass or defeat DRM, HDCP, Widevine, or a streaming service’s content protections. Use the service’s supported TV app or another authorized playback route for protected content. Changing browser hardware acceleration may help certain unprotected capture/driver issues, but it is not a guaranteed fix.

## Project layout

- `android-tv-receiver/` — API 22+ Android TV app. Compose UI, D-pad navigation, NSD/UDP discovery, TCP receiver, hardware H.264 decode to `SurfaceView`, PCM playback through `AudioTrack`, and a GitHub Releases updater.
- `windows-sender/` — Windows desktop sender. Secure Electron IPC, React dashboard, screen/window selection, WebCodecs H.264 encoding, optional system loopback audio, mDNS/UDP discovery, and optional ADB forwarding/sideloading.
- `.github/workflows/` — Android and Windows build workflows and a tag-driven combined release workflow.
- `PROTOCOL.md` — versioned LAN framing, message types, and security limitations.

## Compatibility and limitations

The receiver targets `minSdk 22`, `compileSdk 34`, and `targetSdk 34`, with universal and ARM ABI APK outputs (`armeabi-v7a` and `arm64-v8a`). It uses Android’s native `MediaCodec`, `SurfaceView`, and `AudioTrack`, not a TV WebView or Google Play Services. Actual H.264 profiles, frame rate, Wi-Fi performance, and audio support vary by TV box and hardware decoder.

The Windows sender captures the selected display or application window through Electron display capture and encodes H.264 with WebCodecs when the installed Windows/Electron combination exposes a compatible encoder. It prefers hardware acceleration and requests a software fallback. The app reports an error if no supported encoder is available. System audio uses Electron’s Windows loopback capture when provided by the system; capture may be unavailable for some devices or protected applications. Browser windows can be selected as windows; isolated browser-tab capture is not promised.

If unprotected browser video is black, Chrome/Edge’s **Settings → System and performance → Use graphics acceleration when available** toggle and a browser relaunch may help with a driver/capture issue. This is not a DRM workaround and does not guarantee protected video will be capturable.

Bluetooth is not used to carry video. It does not provide practical bandwidth for this stream. A display connected to the Windows laptop by HDMI is a direct physical display; use the Windows `Win + P` projection panel or the sender’s **HDMI help** shortcut instead of treating HDMI as a LanCast transport.

## Wi-Fi setup

1. Build or download a LanCast TV APK and install it on the Android TV box. Allow sideloading if the Android package installer requests it.
2. Open **LanCast TV** on the TV and keep it open. The screen shows its LAN IP, TCP port `8989`, pairing PIN, discovery status, and Wi-Fi SSID when Android exposes it. Newer Android versions may hide the SSID without location permission; LanCast does not request that permission.
3. Connect the TV and laptop to the same local Wi-Fi/LAN. In the Windows app, select the discovered TV or enter its IP manually, then enter the displayed four-digit PIN.
4. Choose a screen/window source, adjust resolution, FPS, bitrate, and audio, then select **Start casting**.
5. If multicast or broadcast discovery is blocked, use the TV’s displayed IP address. Windows Firewall may ask to allow LanCast on a private network; allow it only on networks you trust.

Discovery may not cross subnets or guest Wi-Fi. Router “AP/client isolation” can block devices from communicating even when they share the same Wi-Fi name. In those cases, try a trusted LAN without isolation or use the manual address/USB mode.

## USB/ADB setup

1. Enable Android developer options and USB debugging on the TV, connect the TV box to the Windows laptop with a data-capable USB cable, and accept the debugging authorization prompt on the TV. Some TV builds also require confirming a USB-install prompt or enabling their “install via USB” developer option.
2. Install Android Platform Tools and ensure `adb` is on `PATH`, or set `ADB_PATH` to the executable. `ANDROID_SDK_ROOT` and `ANDROID_HOME` are also checked.
3. Refresh the USB device list in LanCast. Select **Install APK…** and choose a LanCast TV APK; the universal APK is the easiest choice for supported ARM TVs. LanCast runs `adb install -r`, detects either the release or CI-debug package name, and attempts to open the receiver after installation. The status message reports whether installation and launch succeeded.
4. Keep LanCast TV open, enter the PIN shown on the TV, and choose **Connect via USB**. LanCast runs `adb forward tcp:8989 tcp:8989` and connects the sender to the forwarded TV listener at `127.0.0.1:8989`.
5. Disconnecting removes the temporary ADB forward.

If you are using a USB flash drive instead of ADB, copy the universal APK onto it, open it with the TV’s file manager, and approve installation in Android’s package installer. ADB requires an authorized device and suitable Windows USB drivers. USB performance is not literally “zero lag”; it avoids the Wi-Fi route but still depends on device decoding and encoding.

## Quality guidance

- **2.4 GHz Wi-Fi:** Start at 720p, 30 FPS, and 4–6 Mbps. Reduce to 540p if frames stall or latency builds up. Use a clean 5 GHz network where available for higher settings.
- **1080p / 60 FPS:** Requires sufficient sender encoder performance, receiver decoder capability, and LAN bandwidth. A TV box may not support the selected profile or frame rate.
- **Bitrate:** A higher value can preserve detail on a strong network but may increase congestion. The sender bounds its network queue and drops frames rather than intentionally accumulating unlimited delay.
- These are starting points, not guarantees. The TV overlay and sender status expose available stream and connection statistics.

## Build from source

### Android TV

Requirements: JDK 17, Android SDK platform 34/build tools, and Gradle 8.7 installed locally.

```bash
cd android-tv-receiver
gradle --no-daemon clean :app:testDebugUnitTest :app:assembleDebug
```

The project intentionally does not include a Gradle wrapper JAR. GitHub Actions installs Gradle 8.7 directly with `gradle/actions/setup-gradle@v4`. Debug APKs are generated under `app/build/outputs/apk/debug/`; they are signed with the Android debug key and are for development/testing. Do not distribute those as stable update releases.

### Windows sender

Requirements: Node.js 22.12+ and npm. Electron downloads its platform runtime during installation; GitHub Actions performs this on `windows-latest`.

```powershell
cd windows-sender
npm ci
npm run typecheck
npm test
npm run dev
```

Package on Windows:

```powershell
npm run dist:win
```

The portable executable and NSIS installer are written to `windows-sender/release/`. The source tree does not contain a Windows icon binary; the tray icon is generated from vector markup at runtime.

## CI and GitHub Releases

- `build-android-tv.yml` builds debug APKs for universal, `armeabi-v7a`, and `arm64-v8a` and uploads them as workflow artifacts.
- `build-windows.yml` type-checks/tests the sender and uploads a portable EXE and NSIS installer.
- Pushing a `v*.*.*` tag triggers `release.yml`, which builds signed release APKs and Windows packages, generates `SHA256SUMS.txt`, and publishes one GitHub Release.

For stable Android release signing, configure these repository Actions secrets:

- `ANDROID_KEYSTORE_BASE64` — base64-encoded release keystore file.
- `ANDROID_KEYSTORE_PASSWORD` — keystore password.
- `ANDROID_KEY_ALIAS` — signing key alias.
- `ANDROID_KEY_PASSWORD` — signing key password.

The release workflow fails if any signing secret is missing. Keep the keystore and passwords private and backed up; a different signing key cannot update already-installed release builds. The Windows EXE/installer is not code-signed unless a Windows signing certificate is configured separately.

The receiver’s updater queries the public `rauell1/LanCast` GitHub Releases API over HTTPS. If the repository is moved, update `GITHUB_REPOSITORY` in `android-tv-receiver/app/build.gradle.kts`.

## Privacy and security

- Screen/audio capture is started only when requested from the Windows UI.
- Media travels directly over the local TCP connection; no telemetry, cloud relay, account, or remote stream server is included.
- The TV displays a short pairing PIN and rate-limits repeated failed attempts. The Windows sender accepts private/local IP ranges and USB loopback only, so the PIN is not sent to public addresses. The custom LAN protocol is not encrypted; the PIN is not strong protection against a hostile device on the same network. Do not expose TCP port 8989 to the Internet.
- Public GitHub access is used only by the optional TV updater. Casting itself works without Internet access once both apps are installed and the devices can communicate locally.
- See `PROTOCOL.md` for framing, discovery, ADB direction, and security details.

## License

LanCast source is licensed under the MIT License. Platform codecs, Electron, Gradle plugins, and other dependencies remain subject to their own terms; review their notices before redistributing packages.
