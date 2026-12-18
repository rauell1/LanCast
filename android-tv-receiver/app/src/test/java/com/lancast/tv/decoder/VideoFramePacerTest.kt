package com.lancast.tv.decoder

import org.junit.Assert.assertEquals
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

    @Test fun clockDriftBetweenPcAndTvNeverAccumulates() {
        // The PC clock runs 0.1% fast for 10 minutes at 60 FPS: without correction the delay would grow by 600 ms.
        val pacer = VideoFramePacer()
        val frameUs = 16_667L
        val baseNowNs = 5_000_000_000L
        var maxDelayMs = 0.0
        var minDelayMs = Double.MAX_VALUE
        for (i in 0 until 36_000) {
            val ptsUs = i * frameUs
            val arrivalNs = baseNowNs + (i * frameUs * 1_000L * 0.999).toLong()
            val delayMs = (pacer.computeRenderTimeNs(ptsUs, arrivalNs) - arrivalNs) / 1_000_000.0
            if (i > 600) {
                maxDelayMs = maxOf(maxDelayMs, delayMs)
                minDelayMs = minOf(minDelayMs, delayMs)
            }
        }
        assertTrue("render delay drifted to $maxDelayMs ms", maxDelayMs < 40.0)
        assertTrue("render delay fell to $minDelayMs ms", minDelayMs > -5.0)
    }

    @Test fun jitterBufferGrowsWithJitterAndStaysWithinBounds() {
        val calm = VideoFramePacer(minBufferNs = 16_000_000L, maxBufferNs = 55_000_000L)
        val rough = VideoFramePacer(minBufferNs = 16_000_000L, maxBufferNs = 55_000_000L)
        val frameUs = 16_667L
        for (i in 0 until 300) {
            val nowNs = 1_000_000_000L + i * frameUs * 1_000L
            calm.computeRenderTimeNs(i * frameUs, nowNs)
            val jitterNs = (if (i % 2 == 0) 30L else -30L) * 1_000_000L
            rough.computeRenderTimeNs(i * frameUs, nowNs + jitterNs)
        }
        assertEquals(16_000_000L, calm.targetBufferNs)
        assertTrue("rough link should use a deeper buffer", rough.targetBufferNs > 40_000_000L)
        assertTrue(rough.targetBufferNs <= 55_000_000L)
    }

    @Test fun renderTimesAreAlwaysWithinTheSafeWindow() {
        val pacer = VideoFramePacer()
        val random = java.util.Random(7)
        var ptsUs = 0L
        for (i in 0 until 2_000) {
            ptsUs += if (random.nextInt(50) == 0) 2_000_000L else 16_667L // occasional jumps, like a pause
            val nowNs = 1_000_000_000L + i * 16_667_000L + random.nextInt(40_000_000)
            val renderNs = pacer.computeRenderTimeNs(ptsUs, nowNs, masterOffsetNs = random.nextInt(400_000_000).toLong() - 200_000_000L)
            assertTrue(renderNs >= nowNs - 5_000_000L)
            assertTrue(renderNs <= nowNs + 120_000_000L)
        }
    }

    @Test fun resetReturnsToTheMinimumBuffer() {
        val pacer = VideoFramePacer(minBufferNs = 16_000_000L, maxBufferNs = 55_000_000L)
        for (i in 0 until 100) pacer.computeRenderTimeNs(i * 16_667L, 1_000_000_000L + i * 16_667_000L + (if (i % 2 == 0) 25_000_000L else 0L))
        assertTrue(pacer.targetBufferNs > 16_000_000L)
        pacer.reset()
        assertEquals(16_000_000L, pacer.targetBufferNs)
    }

    @Test fun audioMasterOffsetShiftsRendering() {
        val plain = VideoFramePacer()
        val shifted = VideoFramePacer()
        val a = plain.computeRenderTimeNs(100_000L, 2_000_000_000L)
        val b = shifted.computeRenderTimeNs(100_000L, 2_000_000_000L, masterOffsetNs = 30_000_000L)
        assertEquals(30_000_000L, b - a)
    }
}
