package com.lancast.tv.decoder

import org.junit.Assert.assertTrue
import org.junit.Test

class VideoFramePacerTest {
    @Test fun smoothsNetworkJitterIntoSteadyRenderIntervals() {
        val pacer = VideoFramePacer(minBufferNs = 16_000_000L, maxBufferNs = 55_000_000L)
        val frameUs = 16_667L
        val frameNs = frameUs * 1_000L
        val baseNowNs = 1_000_000_000L
        val jitterPatternMs = longArrayOf(0, 6, -4, 8, -5, 3, -3, 5, -2, 4, 0, -4)
        val renderTimes = mutableListOf<Long>()
        for (i in 0 until 60) {
            val ptsUs = i * frameUs
            val jitterNs = jitterPatternMs[i % jitterPatternMs.size] * 1_000_000L
            val arrivalNs = baseNowNs + i * frameNs + jitterNs
            renderTimes.add(pacer.computeRenderTimeNs(ptsUs, arrivalNs))
        }
        // After warm-up, consecutive render intervals should stay close to 16.67 ms despite +/-8 ms arrival jitter.
        val intervalsMs = (15 until renderTimes.size).map { (renderTimes[it] - renderTimes[it - 1]) / 1_000_000.0 }
        val maxDeviation = intervalsMs.maxOf { kotlin.math.abs(it - 16.667) }
        assertTrue("Expected smooth paced render intervals, max deviation was $maxDeviation ms", maxDeviation < 4.5)
    }

    @Test fun resyncsCleanlyAfterLargeClockJump() {
        val pacer = VideoFramePacer()
        val t1 = pacer.computeRenderTimeNs(100_000L, 1_000_000_000L)
        val t2 = pacer.computeRenderTimeNs(5_000_000L, 2_000_000_000L)
        assertTrue(t2 > t1)
        assertTrue(t2 >= 2_000_000_000L)
    }
}
