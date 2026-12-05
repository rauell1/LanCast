package com.lancast.tv.decoder

import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Streams PCM16 little-endian, 48 kHz stereo audio with a bounded queue. */
class AudioStreamPlayer {
    private data class PcmChunk(val bytes: ByteArray, val timestampUs: Long)
    private val queue = ArrayBlockingQueue<PcmChunk>(24)
    private val running = AtomicBoolean(false)
    @Volatile private var muted = false
    private var nextTimestampUs = 0L
    @Volatile private var track: AudioTrack? = null
    private var worker: Thread? = null

    @Synchronized
    fun start() {
        if (running.get()) return
        val minBuffer = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(SAMPLE_RATE / 2)
        val audioTrack = AudioTrack(
            AudioManager.STREAM_MUSIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT,
            minBuffer * 2,
            AudioTrack.MODE_STREAM
        )
        if (audioTrack.state != AudioTrack.STATE_INITIALIZED) {
            audioTrack.release()
            throw IllegalStateException("Android could not initialize PCM audio output")
        }
        track = audioTrack
        queue.clear()
        nextTimestampUs = 0L
        muted = false
        running.set(true)
        audioTrack.play()
        worker = Thread({ playbackLoop(audioTrack) }, "LanCast-Audio").apply {
            isDaemon = true
            start()
        }
    }

    fun enqueue(data: ByteArray, timestampUs: Long) {
        if (!running.get() || data.isEmpty() || data.size % BYTES_PER_SAMPLE_FRAME != 0) return
        val chunk = PcmChunk(data.copyOf(), timestampUs.coerceAtLeast(0L))
        if (!queue.offer(chunk)) {
            queue.poll()
            queue.offer(chunk)
        }
    }

    fun setMuted(value: Boolean) {
        muted = value
        track?.setVolume(if (value) 0f else 1f)
    }

    @Synchronized
    fun stop() {
        if (!running.getAndSet(false)) return
        worker?.interrupt()
        try { worker?.join(500) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        worker = null
        queue.clear()
        track?.let {
            try { it.pause(); it.flush(); it.stop() } catch (_: IllegalStateException) { }
            it.release()
        }
        track = null
    }

    private fun playbackLoop(audioTrack: AudioTrack) {
        while (running.get()) {
            try {
                val chunk = queue.poll(100, TimeUnit.MILLISECONDS) ?: continue
                val durationUs = (chunk.bytes.size / BYTES_PER_SAMPLE_FRAME) * 1_000_000L / SAMPLE_RATE
                if (chunk.timestampUs + STALE_AUDIO_WINDOW_US < nextTimestampUs) continue
                nextTimestampUs = maxOf(chunk.timestampUs, nextTimestampUs) + durationUs
                if (muted) continue
                var offset = 0
                while (offset < chunk.bytes.size && running.get()) {
                    val written = audioTrack.write(chunk.bytes, offset, chunk.bytes.size - offset)
                    if (written < 0) break
                    if (written == 0) Thread.yield() else offset += written
                }
            } catch (_: InterruptedException) {
                if (!running.get()) break
            } catch (_: IllegalStateException) {
                break
            }
        }
    }

    companion object {
        private const val SAMPLE_RATE = 48_000
        private const val BYTES_PER_SAMPLE_FRAME = 4
        private const val STALE_AUDIO_WINDOW_US = 500_000L
    }
}
