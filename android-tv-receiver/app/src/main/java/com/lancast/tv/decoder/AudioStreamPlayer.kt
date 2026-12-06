package com.lancast.tv.decoder

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Streams 48 kHz stereo audio (Opus via MediaCodec or raw PCM16 LE) with a bounded queue,
 * low-latency AudioTrack output on API 26+, and optional A/V timestamp synchronization.
 */
class AudioStreamPlayer(
    private val videoPtsProvider: () -> Long = { 0L }
) {
    private data class AudioChunk(val bytes: ByteArray, val timestampUs: Long)
    private val queue = ArrayBlockingQueue<AudioChunk>(48)
    private val running = AtomicBoolean(false)
    @Volatile private var muted = false
    @Volatile private var activeCodec = CODEC_PCM
    @Volatile private var syncOffsetUs = 0L
    @Volatile var lastAudioPtsUs: Long = 0L
        private set
    private var nextTimestampUs = 0L
    @Volatile private var track: AudioTrack? = null
    private var worker: Thread? = null

    val bufferedChunks: Int get() = queue.size
    val bufferedMs: Int get() = queue.size * 20
    val underrunCount: Int
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try { track?.underrunCount ?: 0 } catch (_: Exception) { 0 }
        } else 0

    @Synchronized
    fun start(codec: String = CODEC_PCM) {
        val targetCodec = if (codec == CODEC_OPUS) CODEC_OPUS else CODEC_PCM
        if (running.get() && activeCodec == targetCodec) return
        if (running.get()) stop()

        val audioTrack = createAudioTrack()
        if (audioTrack.state != AudioTrack.STATE_INITIALIZED) {
            audioTrack.release()
            throw IllegalStateException("Android could not initialize audio output")
        }
        activeCodec = targetCodec
        track = audioTrack
        queue.clear()
        nextTimestampUs = 0L
        audioTrack.setVolume(if (muted) 0f else 1f)
        running.set(true)
        audioTrack.play()
        worker = Thread({
            if (targetCodec == CODEC_OPUS) opusPlaybackLoop(audioTrack)
            else pcmPlaybackLoop(audioTrack)
        }, "LanCast-Audio").apply {
            isDaemon = true
            start()
        }
    }

    fun enqueue(data: ByteArray, timestampUs: Long) {
        if (!running.get() || data.isEmpty()) return
        if (activeCodec == CODEC_PCM && data.size % BYTES_PER_SAMPLE_FRAME != 0) return
        val chunk = AudioChunk(data.copyOf(), timestampUs.coerceAtLeast(0L))
        if (!queue.offer(chunk)) {
            queue.poll()
            queue.offer(chunk)
        }
    }

    fun setMuted(value: Boolean) {
        muted = value
        track?.setVolume(if (value) 0f else 1f)
    }

    /** Adjusts manual A/V sync offset in milliseconds (-500..+500). Positive delays audio. */
    fun setSyncOffsetMs(offsetMs: Int) {
        syncOffsetUs = offsetMs.coerceIn(-500, 500) * 1_000L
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

    private fun createAudioTrack(): AudioTrack {
        val minBuffer = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(SAMPLE_RATE / 4)
        // Use a generous 3x buffer in standard media mode so Wi-Fi jitter never causes crackles or underruns.
        val bufferSize = minBuffer * 3
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build()
            val format = AudioFormat.Builder()
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .build()
            return AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufferSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
        }
        @Suppress("DEPRECATION")
        return AudioTrack(
            AudioManager.STREAM_MUSIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_STEREO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
            AudioTrack.MODE_STREAM
        )
    }

    /** Only applies explicit user-configured A/V sync offset so normal playback never stutters or drops audio. */
    private fun alignWithVideo(audioPtsUs: Long): Boolean {
        if (syncOffsetUs == 0L) return false
        val videoPts = videoPtsProvider()
        if (videoPts <= 0L || audioPtsUs <= 0L) return false
        val targetPts = audioPtsUs + syncOffsetUs
        val deltaUs = targetPts - videoPts
        if (kotlin.math.abs(deltaUs) > 2_000_000L) return false
        if (deltaUs < -SYNC_DROP_THRESHOLD_US) return true
        if (deltaUs > SYNC_WAIT_THRESHOLD_US) {
            val waitMs = ((deltaUs - SYNC_WAIT_THRESHOLD_US) / 1_000L).coerceAtMost(MAX_SYNC_WAIT_MS)
            if (waitMs > 0L) Thread.sleep(waitMs)
        }
        return false
    }

    private fun writePcm(audioTrack: AudioTrack, data: ByteArray, length: Int) {
        if (muted || length <= 0) return
        var offset = 0
        while (offset < length && running.get()) {
            val written = audioTrack.write(data, offset, length - offset)
            if (written < 0) break
            if (written == 0) Thread.yield() else offset += written
        }
    }

    private fun pcmPlaybackLoop(audioTrack: AudioTrack) {
        while (running.get()) {
            try {
                val chunk = queue.poll(100, TimeUnit.MILLISECONDS) ?: continue
                val durationUs = (chunk.bytes.size / BYTES_PER_SAMPLE_FRAME) * 1_000_000L / SAMPLE_RATE
                if (chunk.timestampUs + STALE_AUDIO_WINDOW_US < nextTimestampUs) continue
                nextTimestampUs = maxOf(chunk.timestampUs, nextTimestampUs) + durationUs
                if (chunk.timestampUs > 0L) lastAudioPtsUs = chunk.timestampUs
                if (alignWithVideo(chunk.timestampUs)) continue
                writePcm(audioTrack, chunk.bytes, chunk.bytes.size)
            } catch (_: InterruptedException) {
                if (!running.get()) break
            } catch (_: IllegalStateException) {
                break
            }
        }
    }

    private fun opusPlaybackLoop(audioTrack: AudioTrack) {
        var decoder: MediaCodec? = null
        try {
            decoder = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS)
            val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, SAMPLE_RATE, CHANNELS)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 65_536)
            format.setByteBuffer("csd-0", ByteBuffer.wrap(buildOpusHead()))
            format.setByteBuffer("csd-1", ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(OPUS_PRE_SKIP_NS).apply { flip() })
            format.setByteBuffer("csd-2", ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(OPUS_SEEK_PREROLL_NS).apply { flip() })
            decoder.configure(format, null, null, 0)
            decoder.start()
            val info = MediaCodec.BufferInfo()
            var scratch = ByteArray(8192)
            while (running.get()) {
                val chunk = queue.poll(20, TimeUnit.MILLISECONDS)
                if (chunk != null) {
                    val inputIndex = decoder.dequeueInputBuffer(10_000)
                    if (inputIndex >= 0) {
                        val input = decoder.getInputBuffer(inputIndex)
                        if (input != null && chunk.bytes.size <= input.capacity()) {
                            input.clear()
                            input.put(chunk.bytes)
                            decoder.queueInputBuffer(inputIndex, 0, chunk.bytes.size, chunk.timestampUs, 0)
                        } else {
                            decoder.queueInputBuffer(inputIndex, 0, 0, chunk.timestampUs, 0)
                        }
                    }
                }
                while (running.get()) {
                    val outIndex = decoder.dequeueOutputBuffer(info, 0)
                    if (outIndex >= 0) {
                        val outBuf = decoder.getOutputBuffer(outIndex)
                        val size = info.size
                        if (outBuf != null && size > 0 && !alignWithVideo(info.presentationTimeUs)) {
                            if (info.presentationTimeUs > 0L) lastAudioPtsUs = info.presentationTimeUs
                            if (scratch.size < size) scratch = ByteArray(size)
                            outBuf.position(info.offset)
                            outBuf.get(scratch, 0, size)
                            writePcm(audioTrack, scratch, size)
                        }
                        decoder.releaseOutputBuffer(outIndex, false)
                    } else if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        continue
                    } else {
                        break
                    }
                }
            }
        } catch (_: InterruptedException) {
            // Normal shutdown
        } catch (_: Exception) {
            // Decoder failed; stop silently so video continues
        } finally {
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
        }
    }

    companion object {
        const val CODEC_PCM = "pcm_s16le"
        const val CODEC_OPUS = "opus"
        private const val SAMPLE_RATE = 48_000
        private const val CHANNELS = 2
        private const val BYTES_PER_SAMPLE_FRAME = 4
        private const val STALE_AUDIO_WINDOW_US = 500_000L
        private const val SYNC_WAIT_THRESHOLD_US = 35_000L
        private const val SYNC_DROP_THRESHOLD_US = 350_000L
        private const val MAX_SYNC_WAIT_MS = 60L
        private const val OPUS_PRE_SKIP_SAMPLES = 312
        private const val OPUS_PRE_SKIP_NS = 6_500_000L
        private const val OPUS_SEEK_PREROLL_NS = 80_000_000L

        /** Builds a standard RFC 7845 19-byte OpusHead CSD-0 buffer for 48 kHz stereo. */
        fun buildOpusHead(): ByteArray = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
            .put("OpusHead".toByteArray(Charsets.US_ASCII))
            .put(1.toByte()) // version
            .put(CHANNELS.toByte())
            .putShort(OPUS_PRE_SKIP_SAMPLES.toShort())
            .putInt(SAMPLE_RATE)
            .putShort(0.toShort()) // output gain
            .put(0.toByte()) // channel mapping family
            .array()

        /** Audio codecs this TV can decode, best first. */
        fun supportedAudioCodecs(): List<String> {
            val opus = try {
                MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                    !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_AUDIO_OPUS, ignoreCase = true) }
                }
            } catch (_: Exception) { false }
            return if (opus) listOf(CODEC_OPUS, CODEC_PCM) else listOf(CODEC_PCM)
        }
    }
}
