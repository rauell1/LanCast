package com.lancast.tv.decoder

import android.media.MediaCodec
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.SystemClock
import android.view.Surface
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** H.264 or H.265 decoder whose output is rendered directly to the supplied SurfaceView surface. */
class HardwareVideoDecoder(
    private val onError: (String) -> Unit = {},
    /** Called (at most once a second) when frames are being skipped until the next keyframe. */
    private val onNeedKeyFrame: () -> Unit = {}
) {
    private data class EncodedFrame(val bytes: ByteArray, val ptsUs: Long, val keyFrame: Boolean)

    private val queue = ArrayBlockingQueue<EncodedFrame>(4)
    private val running = AtomicBoolean(false)
    private val lock = Any()
    @Volatile private var surface: Surface? = null
    @Volatile private var width = 0
    @Volatile private var height = 0
    @Volatile private var waitingForKeyFrame = true
    @Volatile private var mimeType = MediaFormat.MIMETYPE_VIDEO_AVC
    @Volatile private var lastKeyFrameRequestMs = 0L
    private var worker: Thread? = null

    fun setSurface(value: Surface?) {
        synchronized(lock) {
            if (surface === value) return
            stopLocked()
            surface = value?.takeIf { it.isValid }
            startLocked()
        }
    }

    fun configure(videoWidth: Int, videoHeight: Int, codec: String = "h264") {
        if (videoWidth !in 64..4096 || videoHeight !in 64..4096) {
            onError("The sender selected an unsupported video size")
            return
        }
        val mime = if (codec == "h265") MediaFormat.MIMETYPE_VIDEO_HEVC else MediaFormat.MIMETYPE_VIDEO_AVC
        synchronized(lock) {
            if (width == videoWidth && height == videoHeight && mimeType == mime && running.get()) {
                waitingForKeyFrame = true
                return
            }
            stopLocked()
            width = videoWidth
            height = videoHeight
            mimeType = mime
            waitingForKeyFrame = true
            startLocked()
        }
    }

    fun queueFrame(data: ByteArray, ptsUs: Long, keyFrame: Boolean) {
        if (data.isEmpty() || data.size > MAX_FRAME_BYTES) return
        val frame = EncodedFrame(data.copyOf(), ptsUs.coerceAtLeast(0L), keyFrame)
        if (waitingForKeyFrame && !keyFrame) {
            requestKeyFrame()
            return
        }
        if (!queue.offer(frame)) {
            val dropped = queue.poll()
            if (dropped?.keyFrame == true && !keyFrame) {
                queue.clear()
                waitingForKeyFrame = true
                requestKeyFrame()
                return
            }
            queue.offer(frame)
        }
        if (keyFrame) waitingForKeyFrame = false
    }

    fun stop() = synchronized(lock) { stopLocked() }

    private fun requestKeyFrame() {
        val now = SystemClock.elapsedRealtime()
        if (now - lastKeyFrameRequestMs < KEY_FRAME_REQUEST_INTERVAL_MS) return
        lastKeyFrameRequestMs = now
        onNeedKeyFrame()
    }

    private fun startLocked() {
        val currentSurface = surface
        if (running.get() || currentSurface == null || !currentSurface.isValid || width == 0 || height == 0) return
        queue.clear()
        waitingForKeyFrame = true
        running.set(true)
        val mime = mimeType
        worker = Thread({ decodeLoop(currentSurface, width, height, mime) }, "LanCast-Decoder").apply {
            isDaemon = true
            start()
        }
    }

    private fun stopLocked() {
        running.set(false)
        worker?.interrupt()
        try { worker?.join(700) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        worker = null
        queue.clear()
        waitingForKeyFrame = true
    }

    private fun decodeLoop(target: Surface, videoWidth: Int, videoHeight: Int, mime: String) {
        var decoder: MediaCodec? = null
        try {
            decoder = MediaCodec.createDecoderByType(mime)
            val format = MediaFormat.createVideoFormat(mime, videoWidth, videoHeight)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, MAX_FRAME_BYTES)
            decoder.configure(format, target, null, 0)
            decoder.start()
            val info = MediaCodec.BufferInfo()
            while (running.get() && target.isValid) {
                drainOutput(decoder, info)
                val frame = queue.poll(8, TimeUnit.MILLISECONDS) ?: continue
                val inputIndex = decoder.dequeueInputBuffer(10_000)
                if (inputIndex < 0) continue
                val input = decoder.getInputBuffer(inputIndex)
                if (input == null || frame.bytes.size > input.capacity()) {
                    decoder.queueInputBuffer(inputIndex, 0, 0, frame.ptsUs, 0)
                    continue
                }
                input.clear()
                input.put(frame.bytes)
                decoder.queueInputBuffer(inputIndex, 0, frame.bytes.size, frame.ptsUs, 0)
            }
        } catch (e: Exception) {
            if (running.get()) onError(e.message ?: "Video decoder failed")
        } finally {
            running.set(false)
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
        }
    }

    private fun drainOutput(codec: MediaCodec, info: MediaCodec.BufferInfo) {
        while (true) {
            val index = codec.dequeueOutputBuffer(info, 0)
            when {
                index >= 0 -> codec.releaseOutputBuffer(index, true)
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> return
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> Unit
                else -> return
            }
        }
    }

    companion object {
        private const val MAX_FRAME_BYTES = 4 * 1024 * 1024
        private const val KEY_FRAME_REQUEST_INTERVAL_MS = 1_000L

        /** Codecs this TV can decode in hardware or software, as protocol names. H.264 is always listed. */
        fun supportedCodecs(): List<String> {
            val hevc = try {
                MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                    !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_HEVC, ignoreCase = true) }
                }
            } catch (_: Exception) { false }
            return if (hevc) listOf("h264", "h265") else listOf("h264")
        }
    }
}
