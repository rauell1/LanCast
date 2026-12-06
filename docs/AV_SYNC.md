# LanCast Audio/Video Synchronization Design

<div align="justify">

LanCast synchronizes video and audio around one rule: **audio is the master clock, and video rendering follows it.** Human ears detect even a 2 millisecond gap or click in audio immediately, while eyes tolerate small single-frame adjustments when video frames are paced cleanly onto the TV refresh grid.

</div>

## Clocks

<div align="justify">

- **Sender video timestamps:** Taken directly from hardware capture (`VideoFrame.timestamp` in microseconds) and paced by `FramePacer` so capture jitter never turns into uneven frame intervals.
- **Sender audio timestamps:** Derived monotonically from the 48 kHz capture sample count (`basePtsUs + samplesSent * 1_000_000 / 48_000`), avoiding main-thread wall-clock jitter.
- **Receiver audio clock:** `AudioStreamPlayer` runs at `Process.THREAD_PRIORITY_URGENT_AUDIO`, never calls `Thread.sleep()`, and samples `AudioTrack.getTimestamp()` periodically.
- **Receiver video clock:** `VideoFramePacer` maps sender timestamps onto `System.nanoTime()` with slow drift correction (`alpha = 0.03`), adds an adaptive jitter buffer target (`16 ms` to `55 ms`), and applies the audio master clock offset before calling `MediaCodec.releaseOutputBuffer(index, renderTimeNs)`.

</div>

## Buffers and Priority

<div align="justify">

- **Sender TCP queue:** Bounded by time (~150 ms of media at the active bitrate). Audio and control packets are never dropped; when video exceeds the time budget, P-frames are dropped cleanly until the next keyframe.
- **Sender IPC:** High-rate video and audio frames move from renderer to main process over a `MessageChannelMain` `MessagePort` with transferable `ArrayBuffer`s, eliminating per-packet structured-clone copies and awaited IPC round trips.
- **Receiver video queue:** GOP-safe overflow handling flushes to the next keyframe and requests `CONTROL keyframe` instead of dropping middle reference frames.

</div>
