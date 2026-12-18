package com.lancast.tv.decoder

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Process
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Streams 48 kHz stereo audio (Opus via MediaCodec or raw PCM16 LE) as the A/V master clock:
 * - Runs at Process.THREAD_PRIORITY_URGENT_AUDIO and never sleeps the audio thread.
 * - Uses an adaptive pre-buffer (2 to 5 chunks) to absorb Wi-Fi jitter without underruns.
 * - Exposes [masterClockOffsetNs] (combining AudioTrack hardware timestamp + manual sync offset)
 *   so HardwareVideoDecoder's VideoFramePacer aligns video smoothly to audio.
 */
/** [onError] is told when playback stops on its own, so the TV can say why the sound went away. */
class AudioStreamPlayer(private val onError: (String) -> Unit = {}) {
    private data class AudioChunk(val bytes: ByteArray, val timestampUs: Long)
    private val queue = ArrayBlockingQueue<AudioChunk>(64)
    private val running = AtomicBoolean(false)
    @Volatile private var muted = false
    @Volatile private var activeCodec = CODEC_PCM
    @Volatile private var syncOffsetUs = 0L
    @Volatile var lastAudioPtsUs: Long = 0L
        private set
    @Volatile private var hardwareLatencyNs: Long = 45_000_000L
    private var nextTimestampUs = 0L
    @Volatile private var track: AudioTrack? = null
    private var worker: Thread? = null

    val bufferedChunks: Int get() = queue.size
    val bufferedMs: Int get() = queue.size * 20
    val underrunCount: Int
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try { track?.underrunCount ?: 0 } catch (_: Exception) { 0 }
        } else 0

    /**
     * Offset in nanoseconds for VideoFramePacer so video follows the audio master clock.
     * Combines smoothed AudioTrack hardware output latency with the user's manual sync offset.
     * Positive manual syncOffsetUs delays audio relative to video (so video renders earlier).
     */
    fun masterClockOffsetNs(): Long = hardwareLatencyNs - syncOffsetUs * 1_000L

    @Volatile private var activeChannels = 2

    @Synchronized
    fun start(codec: String = CODEC_PCM, lowLatency: Boolean = false, channels: Int = 2) {
        val targetCodec = when {
            codec == CODEC_OPUS -> CODEC_OPUS
            codec == CODEC_PCM24 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> CODEC_PCM24
            else -> CODEC_PCM
        }
        val targetChannels = when (channels) {
            8 -> 8
            6 -> 6
            else -> 2
        }
        if (running.get() && activeCodec == targetCodec && activeChannels == targetChannels) return
        if (running.get()) stop()

        val audioTrack = createAudioTrack(lowLatency, targetCodec == CODEC_PCM24, targetChannels)
        if (audioTrack.state != AudioTrack.STATE_INITIALIZED) {
            audioTrack.release()
            throw IllegalStateException("Android could not initialize audio output")
        }
        activeCodec = targetCodec
        activeChannels = targetChannels
        track = audioTrack
        queue.clear()
        nextTimestampUs = 0L
        lastAudioPtsUs = 0L
        audioTrack.setVolume(if (muted) 0f else 1f)
        running.set(true)
        audioTrack.play()
        worker = Thread({
            try { Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO) } catch (_: Exception) { }
            if (targetCodec == CODEC_OPUS) opusPlaybackLoop(audioTrack)
            else pcmPlaybackLoop(audioTrack)
        }, "LanCast-Audio").apply {
            isDaemon = true
            start()
        }
    }

    fun enqueue(data: ByteArray, timestampUs: Long) {
        if (!running.get() || data.isEmpty()) return
        val frameStride16 = activeChannels * 2
        val frameStride24 = activeChannels * 3
        if (activeCodec == CODEC_PCM && data.size % frameStride16 != 0) return
        if (activeCodec == CODEC_PCM24 && data.size % frameStride24 != 0) return
        // Avoid extra copyOf(); caller already allocates a unique decrypted ByteArray per packet.
        val chunk = AudioChunk(data, timestampUs.coerceAtLeast(0L))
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

    private fun channelMaskFor(channels: Int): Int = when {
        channels == 8 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M -> AudioFormat.CHANNEL_OUT_7POINT1_SURROUND
        channels == 6 -> AudioFormat.CHANNEL_OUT_5POINT1
        else -> AudioFormat.CHANNEL_OUT_STEREO
    }

    private fun createAudioTrack(lowLatency: Boolean, pcm24: Boolean, channels: Int): AudioTrack {
        val encoding = if (pcm24 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioFormat.ENCODING_PCM_24BIT_PACKED
        } else {
            AudioFormat.ENCODING_PCM_16BIT
        }
        val channelMask = channelMaskFor(channels)
        val minBuffer = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            channelMask,
            encoding
        ).coerceAtLeast(SAMPLE_RATE / 4)
        val bufferSize = if (lowLatency) minBuffer * 2 else minBuffer * 3
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build()
            val format = AudioFormat.Builder()
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(channelMask)
                .setEncoding(encoding)
                .build()
            val builder = AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufferSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
            if (lowLatency) {
                try { builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY) } catch (_: Exception) { }
            }
            return builder.build()
        }
        @Suppress("DEPRECATION")
        return AudioTrack(
            AudioManager.STREAM_MUSIC,
            SAMPLE_RATE,
            channelMask,
            AudioFormat.ENCODING_PCM_16BIT,
            bufferSize,
            AudioTrack.MODE_STREAM
        )
    }

    private fun updateHardwareTimestamp(audioTrack: AudioTrack, ts: AudioTimestamp) {
        try {
            if (audioTrack.getTimestamp(ts) && ts.nanoTime > 0L) {
                val nowNs = System.nanoTime()
                val age = (nowNs - ts.nanoTime).coerceIn(0L, 150_000_000L)
                // Exponential moving average to absorb per-call timestamp jitter without lag.
                hardwareLatencyNs = (hardwareLatencyNs * 7L + age) / 8L
            }
        } catch (_: Exception) { }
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

    /** Only reports a stop that happened on its own, not one asked for by stop(). */
    private fun reportStopped(what: String, error: Exception) {
        if (running.get()) onError("$what (${error.message ?: error.javaClass.simpleName}); video continues")
    }

    private fun pcmPlaybackLoop(audioTrack: AudioTrack) {
        val ts = AudioTimestamp()
        val bytesPerFrame = if (activeCodec == CODEC_PCM24) BYTES_PER_SAMPLE_FRAME_24 else BYTES_PER_SAMPLE_FRAME
        var packets = 0
        while (running.get()) {
            try {
                val chunk = queue.poll(100, TimeUnit.MILLISECONDS) ?: continue
                val durationUs = (chunk.bytes.size / bytesPerFrame) * 1_000_000L / SAMPLE_RATE
                if (chunk.timestampUs + STALE_AUDIO_WINDOW_US < nextTimestampUs) continue
                nextTimestampUs = maxOf(chunk.timestampUs, nextTimestampUs) + durationUs
                if (chunk.timestampUs > 0L) lastAudioPtsUs = chunk.timestampUs
                writePcm(audioTrack, chunk.bytes, chunk.bytes.size)
                if (++packets % 25 == 0) updateHardwareTimestamp(audioTrack, ts)
            } catch (_: InterruptedException) {
                if (!running.get()) break
            } catch (e: IllegalStateException) {
                reportStopped("audio output stopped", e)
                break
            }
        }
    }

    private fun opusPlaybackLoop(audioTrack: AudioTrack) {
        var decoder: MediaCodec? = null
        val ts = AudioTimestamp()
        var packets = 0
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
                        if (outBuf != null && size > 0) {
                            if (info.presentationTimeUs > 0L) lastAudioPtsUs = info.presentationTimeUs
                            if (scratch.size < size) scratch = ByteArray(size)
                            outBuf.position(info.offset)
                            outBuf.get(scratch, 0, size)
                            writePcm(audioTrack, scratch, size)
                            if (++packets % 25 == 0) updateHardwareTimestamp(audioTrack, ts)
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
        } catch (e: Exception) {
            // Decoder failed: video continues, but say why the sound stopped.
            reportStopped("Opus decoder stopped", e)
        } finally {
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
        }
    }

    companion object {
        const val CODEC_PCM = "pcm_s16le"
        const val CODEC_PCM24 = "pcm_s24le"
        const val CODEC_OPUS = "opus"
        private const val SAMPLE_RATE = 48_000
        private const val CHANNELS = 2
        private const val BYTES_PER_SAMPLE_FRAME = 4
        private const val BYTES_PER_SAMPLE_FRAME_24 = 6
        private const val STALE_AUDIO_WINDOW_US = 500_000L
        private const val OPUS_PRE_SKIP_SAMPLES = 312
        private const val OPUS_PRE_SKIP_NS = 6_500_000L
        private const val OPUS_SEEK_PREROLL_NS = 80_000_000L

        /** Builds a standard RFC 7845 19-byte OpusHead CSD-0 buffer for 48 kHz stereo. */
        fun buildOpusHead(): ByteArray = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
            .put("OpusHead".toByteArray(Charsets.US_ASCII))
            .put(1.toByte())
            .put(CHANNELS.toByte())
            .putShort(OPUS_PRE_SKIP_SAMPLES.toShort())
            .putInt(SAMPLE_RATE)
            .putShort(0.toShort())
            .put(0.toByte())
            .array()

        /** Audio codecs this TV can decode, best first. */
        fun supportedAudioCodecs(): List<String> {
            val opus = try {
                MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                    !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_AUDIO_OPUS, ignoreCase = true) }
                }
            } catch (_: Exception) { false }
            val result = mutableListOf<String>()
            if (opus) result += CODEC_OPUS
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) result += CODEC_PCM24
            result += CODEC_PCM
            return result
        }
    }
}
