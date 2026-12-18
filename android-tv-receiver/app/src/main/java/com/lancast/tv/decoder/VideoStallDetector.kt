package com.lancast.tv.decoder

/** What the TV should tell the viewer about the picture. */
enum class VideoHealth {
    /** Frames are decoding, or the stream is paused or not configured yet. */
    OK,
    /** Configured recently and still waiting for the first picture. */
    WAITING_FOR_FIRST_FRAME,
    /** Connected and configured, but no video packets have arrived from the PC. */
    NO_VIDEO_ARRIVING,
    /** Video packets keep arriving, but the decoder is not producing frames from them. */
    NOT_DECODING,
}

/**
 * Turns two counters, video packets received and frames decoded, into a [VideoHealth]
 * so a black screen comes with a reason instead of silence.
 *
 * Pure logic with the clock passed in, so it is unit tested on the JVM. Call [reset] when a new
 * stream is configured and [update] about once a second.
 *
 * A still desktop can legitimately send very few frames, so "no video arriving" is only reported
 * before the first picture of a stream. "Not decoding" is reported whenever packets keep arriving
 * while the decoded count stands still for [stallMs].
 */
class VideoStallDetector(
    private val firstFrameGraceMs: Long = 5_000L,
    private val stallMs: Long = 3_000L,
) {
    private var configured = false
    private var configuredAtMs = 0L
    private var decodedAtConfig = 0L
    private var lastDecoded = 0L
    private var lastDecodedChangeMs = 0L
    private var lastReceived = 0L
    private var receivedSinceDecodeStall = 0L

    fun reset(nowMs: Long, receivedPackets: Long, decodedFrames: Long) {
        configured = true
        configuredAtMs = nowMs
        decodedAtConfig = decodedFrames
        lastDecoded = decodedFrames
        lastDecodedChangeMs = nowMs
        lastReceived = receivedPackets
        receivedSinceDecodeStall = 0L
    }

    fun clear() {
        configured = false
    }

    fun update(nowMs: Long, receivedPackets: Long, decodedFrames: Long, paused: Boolean): VideoHealth {
        val newPackets = (receivedPackets - lastReceived).coerceAtLeast(0L)
        lastReceived = receivedPackets
        if (decodedFrames != lastDecoded) {
            lastDecoded = decodedFrames
            lastDecodedChangeMs = nowMs
            receivedSinceDecodeStall = 0L
        } else {
            receivedSinceDecodeStall += newPackets
        }
        if (!configured || paused) {
            // A pause is not a stall: restart the clocks so resuming gets a fresh grace period.
            lastDecodedChangeMs = nowMs
            receivedSinceDecodeStall = 0L
            if (configured) configuredAtMs = nowMs
            return VideoHealth.OK
        }

        val hasPicture = decodedFrames > decodedAtConfig
        val stalledFor = nowMs - lastDecodedChangeMs
        if (stalledFor >= stallMs && receivedSinceDecodeStall > 0L) return VideoHealth.NOT_DECODING
        if (hasPicture) return VideoHealth.OK
        if (nowMs - configuredAtMs < firstFrameGraceMs) return VideoHealth.WAITING_FOR_FIRST_FRAME
        return if (receivedSinceDecodeStall > 0L) VideoHealth.NOT_DECODING else VideoHealth.NO_VIDEO_ARRIVING
    }
}
