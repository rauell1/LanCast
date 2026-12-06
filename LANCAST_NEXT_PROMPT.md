# Prompt: make LanCast's video and audio perfectly smooth at the highest quality

Copy everything below the line into a new Claude Code session on the `rauell1/LanCast` repository.

---

You are working on **LanCast** (`rauell1/LanCast`), an open source, encrypted, local network screen and audio casting suite. It has two apps:

- `windows-sender/`: Electron 45, React 19 and TypeScript. The renderer captures a screen or window, encodes with WebCodecs (H.264, H.265 or AV1 video; Opus or PCM16 audio) and hands each packet to the main process over IPC. The main process seals packets with AES-256-GCM and writes them to one TCP socket.
- `android-tv-receiver/`: Kotlin and Jetpack Compose, minSdk 22, targetSdk 35. It reads the socket, decrypts, decodes with `MediaCodec` to a `SurfaceView`, and plays audio through `AudioTrack`.

The wire format is in `PROTOCOL.md` (protocol 2, SPAKE2 pairing, AES-GCM with counter nonces). Shared crypto vectors live in `protocol/test-vectors-v2.json` and both test suites check them. The current release is 1.2.9.

## Your mission

**First and most important:** make video and sound delivery *smooth*. That means no stutter, judder, frozen frames, audio crackles, dropouts, or drifting lip sync, on ordinary home Wi-Fi as well as 5 GHz, Ethernet and USB.

**Second:** let the user get *both* top video quality and top sound quality at the same time, without one starving the other.

**Third:** while you are in the code, fix the other weaknesses listed under "Further improvements" and leave LanCast the best it can be.

Work in phases. Measure before and after each phase, and do not move on until the current phase's numbers meet its targets.

## Targets (definition of done)

Measure these with the tooling you build in Phase 0, at 1080p60 on 5 GHz Wi-Fi and at 720p60 on 2.4 GHz Wi-Fi:

| Metric | Target |
| --- | --- |
| Displayed frame rate | Stays within 1 FPS of the chosen rate for a 30 minute session |
| Frame interval jitter on the TV (95th percentile) | Under 4 ms at 60 FPS |
| Frames dropped or repeated on the TV | Under 0.1% when the network is healthy |
| Audio underruns (TV) | Zero in 30 minutes on a healthy network |
| Lip sync (audio minus video) | Within +45 ms / -15 ms, with no drift over time (ITU-R BT.1359) |
| Glass to glass latency | Under 80 ms on 5 GHz or Ethernet in Low latency mode; under 150 ms in Smooth mode |
| Recovery after a 2 second Wi-Fi blip | Picture and sound back within 1 second of the link returning, with no lasting latency build-up |
| Video quality at 1080p60, 20 Mbps, H.265 | VMAF 93 or higher on a desktop text test clip and a fast motion test clip |
| Audio quality | Transparent: lossless PCM path is bit-exact; Opus Hi-Fi at 256 kbps or more with no audible artefacts |

## Known problems in the current code (verify each one first)

These are what I found reading 1.2.9. Confirm each one with a measurement or a test before you change it, and record anything else you find.

### Sender (Windows)

1. **The renderer is throttled when hidden.** `electron/main.ts` creates the `BrowserWindow` without `backgroundThrottling: false`, and it hides the window to the tray while casting. Chromium then throttles timers, `requestAnimationFrame` and `requestVideoFrameCallback` in a hidden page (with "intensive throttling" after a few minutes), so the capture loop, adaptive bitrate timer and audio handoff can stall. Fix this first: set `backgroundThrottling: false` and move capture and encoding into a dedicated Worker.
2. **Capture and encode run on the UI thread.** `src/encoder.ts` reads `MediaStreamTrackProcessor` frames and encodes them on the renderer main thread, so React renders, GC pauses and IPC compete with every frame. Move video capture, scaling and encoding into a dedicated Worker, transferring the `MediaStreamTrack` (or a `ReadableStream<VideoFrame>`) to it.
3. **Frame timestamps come from `performance.now()` at encode time.** They should come from the capture timestamp (`VideoFrame.timestamp`), so the TV can pace frames evenly and match them to audio. The `0.85 × frameInterval` gate also causes uneven cadence when capture runs at the display rate. Replace it with a proper frame pacer that picks frames by capture time.
4. **Scaling goes through a 2D canvas.** When the source size differs from the output, `drawImage` onto a canvas converts YUV to RGB and back, costing time, colour accuracy and sharpness. Use `VideoFrame` with `visibleRect` and `displayWidth`/`displayHeight`, or a WebGPU or OffscreenCanvas scaler in the Worker that stays in GPU memory and uses a high quality filter.
5. **A keyframe every 2 seconds** (`frameCount % (fps * 2)`). Big periodic I-frames cause bitrate spikes that back up Wi-Fi and stutter. Use a long GOP (or infinite with periodic intra refresh if the encoder supports it), and send keyframes only on start, on resync, and when the TV asks for one (it already sends `CONTROL keyframe`).
6. **Changing bitrate forces a keyframe.** `setBitrate` calls `encoder.configure()` and sets `forceKeyFrame = true`, so every adaptive step causes a spike. Reconfigure without forcing a keyframe (Chromium keeps the reference chain when only the bitrate changes), and check this with a test.
7. **Encoder settings leave quality on the table.** H.264 uses Constrained Baseline (`avc1.4200xx`). Prefer High profile (`avc1.6400xx`) when `isConfigSupported` accepts it. Expose `bitrateMode` (`constant` for Low latency, `variable` for Quality), set `contentHint` on the track (`"motion"` for video and games, `"detail"` or `"text"` for desktop work), and consider 4:4:4 or a sharpening pass for text-heavy content where the hardware allows it.
8. **The socket can queue seconds of video.** `electron/castSession.ts` allows `writableLength` up to 4 MiB before reporting back pressure. At 5 Mbps that is more than 6 seconds of delay. Limit the queue by *time* (about 100 to 150 ms of media at the current bitrate). Drop whole video frames up to the next keyframe when it is exceeded, and never drop audio.
9. **Audio waits behind video on one TCP stream.** A large keyframe (hundreds of KB) blocks every small audio packet behind it, causing audio gaps. Add a sender side priority scheduler: split large video frames into slices (for example 16 to 64 KB, as a new `VIDEO_FRAGMENT` message or a fragment flag) so audio and control packets can go between slices.
10. **Each packet takes an awaited `ipcRenderer.invoke` round trip** with a structured clone copy. Replace this with a `MessagePort` (`MessageChannelMain`) and transfer `ArrayBuffer`s so the hot path makes no copies and needs no round trip. Batch small audio packets if needed.
11. **Audio capture.** The audio worklet posts small blocks to the main thread, which encodes them (`handlePlanarAudio`). Move audio encoding into the Worker or a dedicated audio Worker fed through a lock-free ring buffer (`SharedArrayBuffer`). Timestamps should follow the sample clock of the capture device, as they partly do now, and must be resynchronised safely if the device clock jumps.
12. **The AudioContext uses `latencyHint: "playback"`**, which adds buffering on the capture side. Measure `"interactive"` against `"playback"` and choose per mode.

### Receiver (Android TV)

13. **No video jitter buffer or paced rendering.** `HardwareVideoDecoder` releases each output buffer with `releaseOutputBuffer(index, true)` as soon as it is decoded, so network jitter becomes on-screen judder. Add a small adaptive jitter buffer (target 1 to 3 frames, tuned live from measured jitter) and render with `releaseOutputBuffer(index, renderTimeNs)`, mapping sender timestamps onto the TV's `System.nanoTime()` clock with drift correction.
14. **The decode loop polls.** It uses `queue.poll(8 ms)` and `dequeueInputBuffer(10 ms)`, and drains output only between polls. Switch to asynchronous `MediaCodec.setCallback` on a dedicated `HandlerThread` (API 23+; keep the synchronous path for API 22) so input and output are serviced the moment they are ready.
15. **Dropping frames in the middle of a GOP corrupts the picture.** The 4-frame `ArrayBlockingQueue` drops the oldest P-frames when full, breaking the reference chain until the next keyframe. Never drop individual reference frames: if the buffer overflows, flush to the next keyframe and send `CONTROL keyframe`.
16. **The display refresh rate is not matched.** Call `Surface.setFrameRate()` (API 30+) with the stream FPS, and on TVs pick a `Display.Mode` with `preferredDisplayModeId` that matches 60, 50 or 120 Hz when the TV offers seamless switching. A 60 FPS stream on a 50 Hz panel will always judder.
17. **Wi-Fi power saving adds jitter.** Hold a `WifiLock` of type `WIFI_MODE_FULL_LOW_LATENCY` (API 29+), or `WIFI_MODE_FULL_HIGH_PERF` on older versions, while a session is active.
18. **Audio sync works by sleeping and dropping.** `AudioStreamPlayer.alignWithVideo()` calls `Thread.sleep()` and discards chunks to chase the video position. Replace it with a proper design: audio is the master clock (use `AudioTrack.getTimestamp()`), video rendering follows audio through the jitter buffer from item 13, and clock drift between the PC's and the TV's sample clocks is corrected by tiny, inaudible resampling (or by inserting or dropping single samples during quiet passages). Never sleep the audio thread.
19. **The audio buffer is sized by guesswork.** `minBuffer * 3` and a 48-chunk queue. Make the audio jitter buffer adaptive (for example 20 to 120 ms, driven by measured arrival jitter). Use `AudioTrack.Builder` with `PERFORMANCE_MODE_LOW_LATENCY` in Low latency mode, and add Opus packet loss concealment for late packets so a gap never becomes a click.
20. **There is an extra copy per packet.** `queueFrame` and `enqueue` each `copyOf()` the decrypted payload. Decrypt straight into pooled buffers and hand those to `MediaCodec` input buffers.
21. **Thread priorities.** Give the network, decode and audio threads `Process.THREAD_PRIORITY_DISPLAY` / `THREAD_PRIORITY_URGENT_AUDIO` as appropriate.

### Control loop

22. **The adaptive controller only sees the sender's side.** Add a `STATS` message (TV to PC, about every 500 ms) carrying arrival jitter, jitter buffer depth, late and dropped frames, decode time, audio buffer level and underruns. Feed it into `AdaptiveBitrateController`, alongside latency and back pressure. Let the controller step **resolution and frame rate** as well as bitrate (for example 1080p60, then 1080p30 or 900p60, then 720p60), with hysteresis, and say what it is doing in the UI.

## Phase 0: measure first

Build the tools you need to prove each fix. Do not change playback behaviour in this phase.

- **Stats overlay on the TV**, toggled from the remote: a frame interval graph, jitter buffer depth, decode time, audio buffer level, underruns, measured A/V offset, bitrate, codec and resolution.
- **Sender stats panel**: capture FPS, encode time, encoder queue, socket queue in milliseconds, dropped frames per reason, live bitrate, and audio packet rate.
- **A built-in test pattern source** in the sender: a moving bar, a frame counter and timestamp, and a flash with a click every second. Paired with the TV overlay, this lets you measure glass to glass latency and lip sync with a phone camera, and spot dropped or repeated frames.
- **A network impairment harness for tests**: a TCP proxy in `windows-sender/tests` that adds latency, jitter, bandwidth limits and short outages, used by automated tests of the session, scheduler and adaptive controller.
- **Log export**: both apps write a short, structured performance log you can attach to a bug report. It must not contain the PIN, tokens, keys or screen content.

Record a baseline of every target metric before Phase 1 and put it in the PR description.

## Phase 1: smooth video

Items 1 to 6, 8, 13 to 17 and 20 to 21. Order: hidden-window throttling, Worker pipeline, capture timestamps and pacing, GOP and keyframe policy, time-bounded send queue, then on the TV the async decoder, jitter buffer with paced rendering, refresh rate matching, Wi-Fi lock and thread priorities.

## Phase 2: smooth audio and correct lip sync

Items 9 to 12, 18 and 19. Design A/V sync around one rule: **audio is the master clock, and everything else follows it.** Write a short design note in `PROTOCOL.md` or `docs/` that covers clocks, buffers and drift correction.

## Phase 3: top quality video and sound together

- **Quality presets** in the sender, mapped to concrete settings and shown in plain words:
  - **Smooth (default):** adaptive, jitter buffer about 60 ms, long GOP.
  - **Low latency:** small buffers, constant bitrate, `PERFORMANCE_MODE_LOW_LATENCY`.
  - **Best quality:** larger buffer, variable bitrate, High profile or H.265/AV1, highest bitrate the link supports.
  - **Custom:** the existing individual controls.
- **Make sure video can never starve audio.** Reserve audio bandwidth in the scheduler before video and count it in the adaptive budget. High quality audio must stay intact while video adapts.
- **Lossless audio option:** keep PCM, and add 24-bit or 32-bit float PCM (or FLAC if the TV can decode it) for USB, Ethernet and strong 5 GHz links. Offer Opus at 256 to 510 kbps stereo as "Hi-Fi" for Wi-Fi. Check the true capture sample rate, avoid needless resampling, and add a 44.1 kHz path where the source is 44.1 kHz.
- **Surround (optional, behind a capability check):** if the Windows loopback device and the TV both support it, carry 5.1 Opus or PCM.
- **Colour accuracy:** signal colour space, primaries, transfer and range (BT.709 limited or full) in `CONFIG`, and set them on the TV `MediaFormat`. Investigate HDR10 passthrough with H.265 Main10 or AV1 10-bit where Windows HDR capture and the TV support it.
- **Text clarity:** a "Sharp text" mode for desktop work (content hint `"detail"`, a higher minimum quantiser floor, and 4:4:4 where available).
- **Raise the ceiling safely:** keep the 50 Mbps limit for Wi-Fi, allow up to about 100 Mbps for USB and Ethernet, and check every value on both ends.

## Phase 4: transport

- Implement the priority scheduler and video fragmentation from item 9 as **protocol version 3**. Add new message types for `STATS` and video fragments, update `PROTOCOL.md`, extend the shared test vectors, and keep the security properties: every packet authenticated, nonces never reused, the handshake unchanged. Negotiate the version in `HELLO`/`PAIR_INFO` so a 1.3 sender and a 1.2.9 TV (and the reverse) still work on protocol 2, or show a clear update message.
- **Evaluate a UDP media path** (RTP-style packets with forward error correction and NACK retransmission, AES-GCM per packet, the session key from the existing SPAKE2 handshake, control kept on TCP). Prototype it behind a setting, compare it with TCP on the impairment harness and on real Wi-Fi, and keep it only if it clearly wins on jitter and recovery. Write down the result either way.
- Tune socket buffers (`SO_SNDBUF`/`SO_RCVBUF`) and confirm `TCP_NODELAY` on both ends.

## Further improvements (after Phases 0 to 4)

Pick these up once playback meets every target, in roughly this order:

1. **Instrumented Android tests** (emulator in CI) for the decoder, jitter buffer and audio clock, plus JVM unit tests for the pacing and drift maths.
2. **End to end soak test** in CI: the sender with the test pattern, the impairment proxy, and a headless receiver harness that checks frame continuity and A/V offset over 10 minutes.
3. **Windows code signing**, so SmartScreen stops warning, and a signed auto update path.
4. **Multi-monitor and per-app audio capture** (Windows process loopback) so only the cast app's sound goes to the TV.
5. **Accessibility and UX:** clear plain-language status, keyboard navigation in the sender, and an onboarding check that tests the network and suggests a preset.
6. **Battery and thermal awareness** on laptops: prefer hardware encoders, and step down gracefully when Windows reports battery saver or thermal throttling.
7. **Code health:** split `src/encoder.ts` (about 800 lines) and `App.tsx` (about 700 lines) into focused modules; split `MainActivity.kt` into a ViewModel and services; add lint (ESLint, ktlint or detekt) to CI.
8. **Documentation:** a troubleshooting guide covering Wi-Fi isolation, 2.4 versus 5 GHz, refresh rates and DRM, with screenshots taken from the real apps.

## Constraints

- **Security:** never weaken pairing or encryption. Every new message is sealed and authenticated. Never log the PIN, tokens, keys or frame contents.
- **Compatibility:** keep minSdk 22 working. Gate newer Android APIs behind `Build.VERSION.SDK_INT` checks with sensible fallbacks. Keep Windows 10 and 11 support.
- **No binaries in the repository.** `.gitignore` bans them, including `gradle-wrapper.jar`; use the existing `gradlew` launchers.
- **Tests:** add tests for every behaviour you change. Run `npm run typecheck`, `npm test` and `npm run build` in `windows-sender`, and `./gradlew :app:testDebugUnitTest :app:assembleDebug` in `android-tv-receiver`. If the Android SDK cannot be downloaded in your environment, run the pure Kotlin logic on a plain JVM as a check, and rely on CI for the full Android build.
- **Never skip, disable or weaken a test** to get green.
- **Documentation style:** no em dashes or en dashes anywhere in docs or UI text. Wrap prose paragraphs in Markdown docs in `<div align="justify">`. Update `README.md`, `PROTOCOL.md` and `CHANGELOG.md`.
- **Workflow:** work on a feature branch and open a draft PR per phase (or one PR with a commit per phase). Each PR description has before and after numbers for every target metric, how they were measured, and anything you could not verify. Ship as 1.3.0 once Phases 0 to 3 meet their targets. Tag the release only when I ask.

## Start here

1. Read `PROTOCOL.md`, `windows-sender/src/encoder.ts`, `windows-sender/electron/castSession.ts`, `windows-sender/electron/main.ts`, `android-tv-receiver/.../decoder/HardwareVideoDecoder.kt`, `.../decoder/AudioStreamPlayer.kt` and `.../server/CastReceiverServer.kt`.
2. Confirm or reject each numbered problem above, with evidence.
3. Propose the Phase 0 plan in a few lines, then build it.
4. Report the baseline numbers before changing any playback behaviour.
