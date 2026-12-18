# Roadmap

<div align="justify">

This is what is planned for LanCast, and what is not finished yet. The README's [Not finished yet](README.md#not-finished-yet) list says which features users can rely on today. When an item ships, move it to `CHANGELOG.md` and delete it here.

</div>

## Finish the features announced in 2.0

<div align="justify">

The 2.0 release notes announced these, but only the groundwork is in place. Each item lists what already exists and what is still missing.

</div>

1. **Remote input from the TV to the PC.**
   - *Exists:* the encrypted `HID_INPUT` message (`PROTOCOL.md`), Android gamepad forwarding (`MainActivity.kt`), and decoding and rate limiting on the PC (`electron/hidInjector.ts`).
   - *Missing:* actually applying the events on the PC: a native `SendInput` bridge for mouse and keyboard and a ViGEmBus client for gamepads.
   - *Before release:* a security review, because a paired TV could then control the PC. Keep it opt-in, keep it visible while active, and add a one-key kill switch.
2. **Extend the desktop to the TV (virtual display).**
   - *Exists:* IDD driver detection (`electron/virtualDisplay.ts`).
   - *Missing:* creating a virtual monitor at the TV's resolution, capturing it, and removing it cleanly when casting stops.
3. **Per-app audio.**
   - *Exists:* the `audioRouting: "app-only"` setting and the `capture:listAudioApps` IPC.
   - *Missing:* WASAPI process loopback (Windows 10 2004 and newer) in a native module. The Electron main process also ignores `audioRouting` today (`capture:prepare`).
4. **Native DXGI / Windows Graphics Capture engine.**
   - *Exists:* the `captureEngine` setting.
   - *Missing:* the native engine itself. Build it only if measurements show it beats Electron capture on latency or GPU load.
5. **Clock-synchronised Multi-TV playback.**
   - *Exists:* sending one encoded stream to several TVs (`electron/multiCastManager.ts`).
   - *Missing:* a shared playout clock, so every TV presents each frame at the same moment and stays in step.
6. **HDR10.**
   - *Exists:* the TV configures BT.2020 / PQ decoding when CONFIG says `hdr10`, and the PC has 10-bit codec strings (`src/codecs.ts`).
   - *Missing:* an HDR capture path. Electron capture and the sRGB canvas give 8-bit SDR frames, so the PC now always sends SDR and says so.
7. **5.1 / 7.1 surround.**
   - *Exists:* the TV opens 5.1 and 7.1 `AudioTrack`s when CONFIG asks for them.
   - *Missing:* multichannel capture and encoding on the PC, and a multichannel Opus header on the TV (`AudioStreamPlayer.buildOpusHead()` is stereo only). The PC now always sends stereo and says so.
8. **Media and APK drop to the TV.**
   - *Exists:* the `MEDIA_DROP` message, which carries only a file name, type and size.
   - *Missing:* sending the file itself and doing something with it on the TV. The drop card was removed from the PC app until then.

## Reliability

<div align="justify">

The 2.0.2 to 2.0.4 releases all fixed black-screen bugs, and tests did not catch any of them before release. These items aim to catch that kind of failure in CI instead.

</div>

- **Android instrumented tests** on an emulator, and JVM tests for audio clock drift correction. `VideoFramePacer` and UDP FEC repair have JVM tests since #9.
- **Android instrumented and JVM tests** for `VideoFramePacer`, `UdpMediaReceiver` NACK and FEC recovery, and audio clock drift correction.
- **Black-screen diagnostics on the TV.** When packets arrive but no frames decode, the TV should say so on screen and offer to switch to TCP.

## Security

- Reviewed in December 2026 (see `CHANGELOG.md`): the `:8991` page no longer leaks its token, tokens are 128-bit with a lockout, and update and link URLs are checked after normalisation. `HID_INPUT` needs a fresh review before remote input is allowed to control the PC (item 1).
- Verify update downloads against `SHA256SUMS.txt` from the same release before running them.

## Code health

- Split `windows-sender/src/encoder.ts` and `App.tsx` into focused modules, and split `MainActivity.kt` into a ViewModel and services.
- Work down the lint warnings (React Compiler rules in `App.tsx` and friends) and the detekt baseline, mostly magic numbers and long lines.
- Windows code signing for every release, so SmartScreen stops warning.

<div align="justify">

The 1.3 performance brief this roadmap replaces is kept in [`archive/LANCAST_NEXT_PROMPT.md`](archive/LANCAST_NEXT_PROMPT.md). Releases 1.3.0 to 1.5.0 covered most of it.

</div>
