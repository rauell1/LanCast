package com.lancast.tv.decoder

import org.junit.Assert.assertEquals
import org.junit.Test

class VideoStallDetectorTest {
    private val detector = VideoStallDetector(firstFrameGraceMs = 5_000L, stallMs = 3_000L)

    @Test
    fun okBeforeAnyStreamIsConfigured() {
        assertEquals(VideoHealth.OK, detector.update(10_000L, 0L, 0L, paused = false))
    }

    @Test
    fun waitsDuringTheFirstFrameGracePeriod() {
        detector.reset(0L, 0L, 0L)
        assertEquals(VideoHealth.WAITING_FOR_FIRST_FRAME, detector.update(1_000L, 0L, 0L, paused = false))
        assertEquals(VideoHealth.WAITING_FOR_FIRST_FRAME, detector.update(4_000L, 0L, 0L, paused = false))
    }

    @Test
    fun reportsNoVideoWhenConfiguredButNothingArrives() {
        // The 1.3.0 to 2.0.4 desktop bug: CONFIG arrives, media never does.
        detector.reset(0L, 0L, 0L)
        assertEquals(VideoHealth.NO_VIDEO_ARRIVING, detector.update(6_000L, 0L, 0L, paused = false))
    }

    @Test
    fun reportsNotDecodingWhenPacketsArriveWithoutPictures() {
        detector.reset(0L, 0L, 0L)
        detector.update(1_000L, 60L, 0L, paused = false)
        assertEquals(VideoHealth.NOT_DECODING, detector.update(6_000L, 300L, 0L, paused = false))
    }

    @Test
    fun okWhileFramesKeepDecoding() {
        detector.reset(0L, 0L, 0L)
        var received = 0L
        var decoded = 0L
        for (second in 1..10) {
            received += 60
            decoded += 60
            assertEquals(VideoHealth.OK, detector.update(second * 1_000L, received, decoded, paused = false))
        }
    }

    @Test
    fun aStillDesktopThatSendsNothingIsNotAStall() {
        detector.reset(0L, 0L, 0L)
        detector.update(1_000L, 5L, 5L, paused = false)
        // No new packets and no new frames for a long time: the picture is simply not changing.
        assertEquals(VideoHealth.OK, detector.update(60_000L, 5L, 5L, paused = false))
    }

    @Test
    fun detectsDecodingStoppingMidStream() {
        detector.reset(0L, 0L, 0L)
        detector.update(1_000L, 60L, 60L, paused = false)
        detector.update(2_000L, 120L, 60L, paused = false)
        assertEquals(VideoHealth.OK, detector.update(3_000L, 180L, 60L, paused = false))
        assertEquals(VideoHealth.NOT_DECODING, detector.update(4_500L, 240L, 60L, paused = false))
        // Recovers as soon as frames decode again.
        assertEquals(VideoHealth.OK, detector.update(5_000L, 300L, 90L, paused = false))
    }

    @Test
    fun pauseIsNeverAStallAndResumeGetsAFreshGracePeriod() {
        detector.reset(0L, 0L, 0L)
        assertEquals(VideoHealth.OK, detector.update(20_000L, 0L, 0L, paused = true))
        assertEquals(VideoHealth.WAITING_FOR_FIRST_FRAME, detector.update(21_000L, 0L, 0L, paused = false))
    }

    @Test
    fun aNewStreamNeedsItsOwnFirstPicture() {
        detector.reset(0L, 0L, 0L)
        detector.update(1_000L, 60L, 60L, paused = false)
        detector.reset(2_000L, 60L, 60L)
        assertEquals(VideoHealth.WAITING_FOR_FIRST_FRAME, detector.update(3_000L, 60L, 60L, paused = false))
        assertEquals(VideoHealth.NO_VIDEO_ARRIVING, detector.update(8_000L, 60L, 60L, paused = false))
    }

    @Test
    fun clearStopsReporting() {
        detector.reset(0L, 0L, 0L)
        detector.clear()
        assertEquals(VideoHealth.OK, detector.update(60_000L, 0L, 0L, paused = false))
    }
}
