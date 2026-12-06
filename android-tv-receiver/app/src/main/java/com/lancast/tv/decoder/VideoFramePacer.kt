package com.lancast.tv.decoder

import kotlin.math.abs

/**
 * Maps sender presentation timestamps (microseconds) onto the receiver's monotonic nanosecond
 * clock with an adaptive jitter buffer (1 to 3 frames) and slow drift correction, producing
 * smooth render timestamps for MediaCodec.releaseOutputBuffer(index, renderTimeNs).
 */
class VideoFramePacer(
    private val minBufferNs: Long = 16_000_000L,
    private val maxBufferNs: Long = 55_000_000L
) {
    private var clockOffsetNs: Long? = null
    private var lastArrivalNs: Long = 0L
    private var lastSenderPtsUs: Long = 0L
    private var arrivalJitterNs: Double = 0.0
    var targetBufferNs: Long = minBufferNs
        private set

    fun reset() {
        clockOffsetNs = null
        lastArrivalNs = 0L
        lastSenderPtsUs = 0L
        arrivalJitterNs = 0.0
        targetBufferNs = minBufferNs
    }

    /**
     * Computes the target display timestamp in System.nanoTime() units for a decoded frame.
     * [masterOffsetNs] optionally shifts rendering to follow the audio master clock.
     */
    fun computeRenderTimeNs(ptsUs: Long, nowNs: Long, masterOffsetNs: Long = 0L): Long {
        val ptsNs = ptsUs.coerceAtLeast(0L) * 1_000L
        if (lastArrivalNs > 0L && lastSenderPtsUs > 0L && ptsUs > lastSenderPtsUs) {
            val arrivalDelta = nowNs - lastArrivalNs
            val ptsDelta = (ptsUs - lastSenderPtsUs) * 1_000L
            val transitJitter = abs(arrivalDelta - ptsDelta).toDouble()
            if (transitJitter < 150_000_000.0) {
                arrivalJitterNs = arrivalJitterNs * 0.9 + transitJitter * 0.1
                // Target 2.5x smoothed jitter, clamped between minBufferNs and maxBufferNs.
                targetBufferNs = (arrivalJitterNs * 2.5).toLong().coerceIn(minBufferNs, maxBufferNs)
            }
        }
        lastArrivalNs = nowNs
        lastSenderPtsUs = ptsUs

        val idealOffset = nowNs - ptsNs
        val currentOffset = clockOffsetNs
        val effectiveOffset = if (currentOffset == null || abs(idealOffset - currentOffset) > 250_000_000L) {
            clockOffsetNs = idealOffset
            idealOffset
        } else {
            // Pull offset gently toward the latest arrival floor so clock drift never accumulates.
            val error = idealOffset - currentOffset
            val adjusted = currentOffset + (error * 0.03).toLong()
            clockOffsetNs = adjusted
            adjusted
        }

        val scheduled = ptsNs + effectiveOffset + targetBufferNs + masterOffsetNs
        // Never schedule more than 120 ms in the future or in the past beyond one frame.
        return scheduled.coerceIn(nowNs - 5_000_000L, nowNs + 120_000_000L)
    }
}
