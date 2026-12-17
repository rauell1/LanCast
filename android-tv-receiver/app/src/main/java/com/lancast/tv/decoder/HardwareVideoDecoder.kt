package com.lancast.tv.decoder

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.os.SystemClock
import android.view.Surface
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * H.264, H.265, or AV1 hardware decoder rendering to a SurfaceView with:
 * - Asynchronous MediaCodec.Callback on a display-priority HandlerThread (API 23+; sync fallback on API 22)
 * - Adaptive jitter buffer + paced releaseOutputBuffer(index, renderTimeNs)
 * - GOP-safe overflow handling (never drops individual P-frames mid-GOP)
 * - Surface.setFrameRate() matching (API 30+) and BT.709 color signaling (API 24+)
 */
class HardwareVideoDecoder(
    private val onError: (String) -> Unit = {},
    /** Called (at most once a second) when frames are being skipped until the next keyframe. */
    private val onNeedKeyFrame: () -> Unit = {},
    /** Optional audio master clock offset provider in nanoseconds. */
    private val masterClockOffsetNsProvider: () -> Long = { 0L }
) {
    private data class EncodedFrame(val bytes: ByteArray, val ptsUs: Long, val keyFrame: Boolean)

    private val queue = ArrayBlockingQueue<EncodedFrame>(8)
    private val availableInputIndices = ArrayBlockingQueue<Int>(16)
    private val running = AtomicBoolean(false)
    private val lock = Any()
    private val enqueueTimesNs = ConcurrentHashMap<Long, Long>()
    private val droppedCounter = AtomicLong(0L)
    private val decodedCounter = AtomicLong(0L)
    private val pacer = VideoFramePacer()

    @Volatile private var surface: Surface? = null
    @Volatile private var width = 0
    @Volatile private var height = 0
    @Volatile private var streamFps = 60
    @Volatile private var hdr10Enabled = false
    @Volatile private var waitingForKeyFrame = true
    @Volatile private var mimeType = MediaFormat.MIMETYPE_VIDEO_AVC
    @Volatile private var lastKeyFrameRequestMs = 0L
    @Volatile var lastRenderedPtsUs: Long = 0L
        private set
    @Volatile var avgDecodeMs: Double = 0.0
        private set
    val droppedFrames: Long get() = droppedCounter.get()
    val decodedFrames: Long get() = decodedCounter.get()
    val queueDepth: Int get() = queue.size
    val jitterBufferMs: Double get() = pacer.targetBufferNs / 1_000_000.0

    private val intervalRing = FloatArray(INTERVAL_RING_SIZE)
    private var intervalIndex = 0
    private var intervalCount = 0
    private var lastRenderNs = 0L
    private val intervalLock = Any()

    private var worker: Thread? = null
    private var codecThread: HandlerThread? = null
    private var asyncCodec: MediaCodec? = null

    fun snapshotFrameIntervals(): List<Float> = synchronized(intervalLock) {
        if (intervalCount == 0) return emptyList()
        val out = ArrayList<Float>(intervalCount)
        val start = if (intervalCount < INTERVAL_RING_SIZE) 0 else intervalIndex
        for (i in 0 until intervalCount) {
            out.add(intervalRing[(start + i) % INTERVAL_RING_SIZE])
        }
        out
    }

    fun p95JitterMs(): Double {
        val samples = snapshotFrameIntervals()
        if (samples.size < 4) return 0.0
        val sorted = samples.sorted()
        val median = sorted[sorted.size / 2]
        val deviations = samples.map { kotlin.math.abs(it - median) }.sorted()
        val p95Index = ((deviations.size - 1) * 95) / 100
        return deviations[p95Index].toDouble()
    }

    fun setSurface(value: Surface?) {
        synchronized(lock) {
            if (surface === value) return
            stopLocked()
            surface = value?.takeIf { it.isValid }
            startLocked()
        }
    }

    fun configure(videoWidth: Int, videoHeight: Int, codec: String = "h264", fps: Int = 60, hdr10: Boolean = false) {
        if (videoWidth !in 64..4096 || videoHeight !in 64..4096) {
            onError("The sender selected an unsupported video size")
            return
        }
        val mime = when (codec) {
            "av1" -> MIME_AV1
            "h265" -> MediaFormat.MIMETYPE_VIDEO_HEVC
            else -> MediaFormat.MIMETYPE_VIDEO_AVC
        }
        synchronized(lock) {
            streamFps = fps.coerceIn(15, 120)
            applySurfaceFrameRate(surface, streamFps)
            if (width == videoWidth && height == videoHeight && mimeType == mime && hdr10Enabled == hdr10 && running.get()) {
                waitingForKeyFrame = true
                return
            }
            stopLocked()
            width = videoWidth
            height = videoHeight
            mimeType = mime
            hdr10Enabled = hdr10
            waitingForKeyFrame = true
            startLocked()
        }
    }

    fun queueFrame(data: ByteArray, ptsUs: Long, keyFrame: Boolean) {
        if (data.isEmpty() || data.size > MAX_FRAME_BYTES) return
        // Avoid extra copyOf(); caller already owns a unique decrypted ByteArray per packet.
        val frame = EncodedFrame(data, ptsUs.coerceAtLeast(0L), keyFrame)
        if (waitingForKeyFrame && !keyFrame) {
            droppedCounter.incrementAndGet()
            requestKeyFrame()
            return
        }
        if (!queue.offer(frame)) {
            // GOP-safe overflow: never drop a single middle P-frame and corrupt the picture.
            // Flush to the next keyframe and ask the sender for one immediately.
            droppedCounter.addAndGet(queue.size.toLong() + if (keyFrame) 0L else 1L)
            queue.clear()
            if (keyFrame) {
                queue.offer(frame)
                waitingForKeyFrame = false
            } else {
                waitingForKeyFrame = true
                requestKeyFrame()
                return
            }
        }
        if (keyFrame) waitingForKeyFrame = false
        drainAsyncInputs()
    }

    fun stop() = synchronized(lock) { stopLocked() }

    private fun requestKeyFrame() {
        val now = SystemClock.elapsedRealtime()
        if (now - lastKeyFrameRequestMs < KEY_FRAME_REQUEST_INTERVAL_MS) return
        lastKeyFrameRequestMs = now
        onNeedKeyFrame()
    }

    private fun requestKeyFrameImmediate() {
        lastKeyFrameRequestMs = SystemClock.elapsedRealtime()
        onNeedKeyFrame()
    }

    private fun applySurfaceFrameRate(target: Surface?, fps: Int) {
        if (target == null || !target.isValid) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                target.setFrameRate(fps.toFloat(), Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE)
            } catch (_: Exception) { }
        }
    }

    private fun startLocked() {
        val currentSurface = surface
        if (running.get() || currentSurface == null || !currentSurface.isValid || width == 0 || height == 0) return
        queue.clear()
        availableInputIndices.clear()
        enqueueTimesNs.clear()
        droppedCounter.set(0L)
        decodedCounter.set(0L)
        avgDecodeMs = 0.0
        pacer.reset()
        synchronized(intervalLock) {
            intervalIndex = 0
            intervalCount = 0
            lastRenderNs = 0L
        }
        waitingForKeyFrame = true
        lastRenderedPtsUs = 0L
        applySurfaceFrameRate(currentSurface, streamFps)
        running.set(true)
        val mime = mimeType
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            startAsyncLocked(currentSurface, width, height, mime)
        } else {
            worker = Thread({ decodeLoopLegacy(currentSurface, width, height, mime) }, "LanCast-Decoder").apply {
                isDaemon = true
                start()
            }
        }
    }

    private fun createConfiguredDecoder(
        mime: String,
        videoWidth: Int,
        videoHeight: Int,
        target: Surface,
        callback: MediaCodec.Callback?,
        handler: Handler?
    ): MediaCodec {
        val candidateNames = ArrayList<String?>()
        candidateNames.add(null) // Platform default decoder first
        try {
            val infos = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            for (info in infos) {
                if (!info.isEncoder && info.supportedTypes.any { it.equals(mime, ignoreCase = true) }) {
                    candidateNames.add(info.name)
                }
            }
        } catch (_: Exception) { }

        var lastError: Exception? = null
        val attempts = listOf(true, false)
        for (codecName in candidateNames.distinct()) {
            for (allowLowLatency in attempts) {
                var decoder: MediaCodec? = null
                try {
                    decoder = if (codecName == null) MediaCodec.createDecoderByType(mime) else MediaCodec.createByCodecName(codecName)
                    val format = buildFormat(decoder, mime, videoWidth, videoHeight, allowLowLatency)
                    if (callback != null && handler != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        decoder.setCallback(callback, handler)
                    }
                    decoder.configure(format, target, null, 0)
                    try { decoder.setVideoScalingMode(MediaCodec.VIDEO_SCALING_MODE_SCALE_TO_FIT) } catch (_: Exception) { }
                    return decoder
                } catch (e: Exception) {
                    lastError = e
                    try { decoder?.release() } catch (_: Exception) { }
                }
            }
        }
        throw lastError ?: IllegalStateException("No compatible decoder available for $mime")
    }

    private fun startAsyncLocked(target: Surface, videoWidth: Int, videoHeight: Int, mime: String) {
        val thread = HandlerThread("LanCast-Codec", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
        codecThread = thread
        val handler = Handler(thread.looper)
        handler.post {
            try {
                val callback = object : MediaCodec.Callback() {
                    override fun onInputBufferAvailable(codec: MediaCodec, index: Int) {
                        if (!running.get()) return
                        availableInputIndices.offer(index)
                        drainAsyncInputs()
                    }

                    override fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
                        if (!running.get() || info.size <= 0 || (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                            try { codec.releaseOutputBuffer(index, false) } catch (_: Exception) { }
                            return
                        }
                        renderOutputBuffer(codec, index, info)
                    }

                    override fun onError(codec: MediaCodec, e: MediaCodec.CodecException) {
                        if (!running.get()) return
                        waitingForKeyFrame = true
                        queue.clear()
                        availableInputIndices.clear()
                        if (e.isRecoverable) {
                            try {
                                codec.flush()
                                codec.start()
                                requestKeyFrameImmediate()
                                return
                            } catch (_: Exception) { }
                        }
                        requestKeyFrameImmediate()
                        onError(e.message ?: "Video decoder error")
                    }

                    override fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat) = Unit
                }
                val decoder = createConfiguredDecoder(mime, videoWidth, videoHeight, target, callback, handler)
                asyncCodec = decoder
                decoder.start()
                // Ask sender for an immediate IDR keyframe now that both Surface and MediaCodec are ready.
                requestKeyFrameImmediate()
            } catch (e: Exception) {
                if (running.get()) onError(e.message ?: "Video decoder failed to start")
            }
        }
    }

    private fun drainAsyncInputs() {
        val codec = asyncCodec ?: return
        if (!running.get()) return
        synchronized(availableInputIndices) {
            while (running.get()) {
                val frame = queue.peek() ?: break
                val inputIndex = availableInputIndices.poll() ?: break
                queue.poll()
                try {
                    val input = codec.getInputBuffer(inputIndex)
                    if (input == null || frame.bytes.size > input.capacity()) {
                        codec.queueInputBuffer(inputIndex, 0, 0, frame.ptsUs, 0)
                        continue
                    }
                    input.clear()
                    input.put(frame.bytes)
                    if (enqueueTimesNs.size > 32) enqueueTimesNs.clear()
                    enqueueTimesNs[frame.ptsUs] = SystemClock.elapsedRealtimeNanos()
                    val flags = if (frame.keyFrame) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                    codec.queueInputBuffer(inputIndex, 0, frame.bytes.size, frame.ptsUs, flags)
                } catch (_: IllegalStateException) {
                    break
                }
            }
        }
    }

    private fun stopLocked() {
        running.set(false)
        val codec = asyncCodec
        asyncCodec = null
        if (codec != null) {
            try { codec.stop() } catch (_: Exception) { }
            try { codec.release() } catch (_: Exception) { }
        }
        codecThread?.quitSafely()
        try { codecThread?.join(500) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        codecThread = null

        worker?.interrupt()
        try { worker?.join(700) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        worker = null
        queue.clear()
        availableInputIndices.clear()
        enqueueTimesNs.clear()
        waitingForKeyFrame = true
        lastRenderedPtsUs = 0L
    }

    private fun buildFormat(
        decoder: MediaCodec,
        mime: String,
        videoWidth: Int,
        videoHeight: Int,
        allowLowLatency: Boolean = true
    ): MediaFormat {
        val format = MediaFormat.createVideoFormat(mime, videoWidth, videoHeight)
        format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, MAX_FRAME_BYTES)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            format.setInteger(MediaFormat.KEY_PRIORITY, 0)
        }
        // Only override color keys explicitly for HDR10. For SDR streams, let the bitstream VUI drive
        // colorimetry so Android TV SoC decoders never mismatch YUV matrix/range into green output.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && hdr10Enabled) {
            format.setInteger(MediaFormat.KEY_COLOR_STANDARD, MediaFormat.COLOR_STANDARD_BT2020)
            format.setInteger(MediaFormat.KEY_COLOR_TRANSFER, MediaFormat.COLOR_TRANSFER_ST2084)
            format.setInteger(MediaFormat.KEY_COLOR_RANGE, MediaFormat.COLOR_RANGE_LIMITED)
        }
        if (allowLowLatency && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val supportsLowLatency = try {
                decoder.codecInfo.getCapabilitiesForType(mime)
                    .isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)
            } catch (_: Exception) { false }
            if (supportsLowLatency) format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
        }
        return format
    }

    private fun renderOutputBuffer(codec: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
        decodedCounter.incrementAndGet()
        val nowElapsedNs = SystemClock.elapsedRealtimeNanos()
        synchronized(intervalLock) {
            if (lastRenderNs > 0L) {
                val dtMs = ((nowElapsedNs - lastRenderNs).coerceAtLeast(0L)) / 1_000_000f
                intervalRing[intervalIndex] = dtMs.coerceAtMost(120f)
                intervalIndex = (intervalIndex + 1) % INTERVAL_RING_SIZE
                if (intervalCount < INTERVAL_RING_SIZE) intervalCount++
            }
            lastRenderNs = nowElapsedNs
        }
        if (info.presentationTimeUs > 0L) {
            lastRenderedPtsUs = info.presentationTimeUs
            val queuedAt = enqueueTimesNs.remove(info.presentationTimeUs)
            if (queuedAt != null) {
                val decodeMs = ((nowElapsedNs - queuedAt).coerceAtLeast(0L)) / 1_000_000.0
                avgDecodeMs = if (avgDecodeMs <= 0.0) decodeMs else (avgDecodeMs * 0.85 + decodeMs * 0.15)
            }
            val renderTimeNs = pacer.computeRenderTimeNs(
                info.presentationTimeUs,
                System.nanoTime(),
                masterClockOffsetNsProvider()
            )
            try {
                codec.releaseOutputBuffer(index, renderTimeNs)
            } catch (_: IllegalStateException) { }
        } else {
            try {
                codec.releaseOutputBuffer(index, true)
            } catch (_: IllegalStateException) { }
        }
    }

    /** Synchronous decode path preserved for Android 5.1 (API 22) compatibility. */
    private fun decodeLoopLegacy(target: Surface, videoWidth: Int, videoHeight: Int, mime: String) {
        try { Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY) } catch (_: Exception) { }
        var decoder: MediaCodec? = null
        try {
            decoder = createConfiguredDecoder(mime, videoWidth, videoHeight, target, null, null)
            decoder.start()
            requestKeyFrameImmediate()
            val info = MediaCodec.BufferInfo()
            while (running.get() && target.isValid) {
                drainOutputLegacy(decoder, info)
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
                if (enqueueTimesNs.size > 32) enqueueTimesNs.clear()
                enqueueTimesNs[frame.ptsUs] = SystemClock.elapsedRealtimeNanos()
                val flags = if (frame.keyFrame) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
                decoder.queueInputBuffer(inputIndex, 0, frame.bytes.size, frame.ptsUs, flags)
            }
        } catch (e: Exception) {
            if (running.get()) onError(e.message ?: "Video decoder failed")
        } finally {
            running.set(false)
            try { decoder?.stop() } catch (_: Exception) { }
            try { decoder?.release() } catch (_: Exception) { }
        }
    }

    private fun drainOutputLegacy(codec: MediaCodec, info: MediaCodec.BufferInfo) {
        while (true) {
            val index = codec.dequeueOutputBuffer(info, 0)
            when {
                index >= 0 -> {
                    if (info.size <= 0 || (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                        try { codec.releaseOutputBuffer(index, false) } catch (_: Exception) { }
                    } else {
                        renderOutputBuffer(codec, index, info)
                    }
                }
                index == MediaCodec.INFO_TRY_AGAIN_LATER -> return
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> Unit
                else -> return
            }
        }
    }

    companion object {
        private const val MIME_AV1 = "video/av01"
        private const val MAX_FRAME_BYTES = 4 * 1024 * 1024
        private const val KEY_FRAME_REQUEST_INTERVAL_MS = 1_000L
        private const val INTERVAL_RING_SIZE = 90

        /** Codecs this TV can decode, as protocol names. H.264 is always listed. */
        fun supportedCodecs(): List<String> {
            val list = mutableListOf("h264")
            try {
                val infos = MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
                val hevc = infos.any { info ->
                    !info.isEncoder && info.supportedTypes.any { it.equals(MediaFormat.MIMETYPE_VIDEO_HEVC, ignoreCase = true) }
                }
                if (hevc) list.add("h265")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val hwAv1 = infos.any { info ->
                        !info.isEncoder &&
                            info.isHardwareAccelerated &&
                            info.supportedTypes.any { it.equals(MIME_AV1, ignoreCase = true) }
                    }
                    if (hwAv1) list.add("av1")
                }
            } catch (_: Exception) { }
            return list
        }
    }
}
