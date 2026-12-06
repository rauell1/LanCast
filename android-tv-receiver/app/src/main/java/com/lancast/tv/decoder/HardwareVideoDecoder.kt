package com.lancast.tv.decoder

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.os.Build
import android.os.SystemClock
import android.view.Surface
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/** H.264, H.265, or AV1 decoder whose output is rendered directly to the supplied SurfaceView surface. */
class HardwareVideoDecoder(
    private val onError: (String) -> Unit = {},
    /** Called (at most once a second) when frames are being skipped until the next keyframe. */
    private val onNeedKeyFrame: () -> Unit = {}
) {
    private data class EncodedFrame(val bytes: ByteArray, val ptsUs: Long, val keyFrame: Boolean)

    private val queue = ArrayBlockingQueue<EncodedFrame>(4)
    private val running = AtomicBoolean(false)
    private val lock = Any()
    private val enqueueTimesNs = ConcurrentHashMap<Long, Long>()
    private val droppedCounter = AtomicLong(0L)
    @Volatile private var surface: Surface? = null
    @Volatile private var width = 0
    @Volatile private var height = 0
    @Volatile private var waitingForKeyFrame = true
    @Volatile private var mimeType = MediaFormat.MIMETYPE_VIDEO_AVC
    @Volatile private var lastKeyFrameRequestMs = 0L
    /** Latest presentation timestamp rendered to the surface, used for A/V sync. */
    @Volatile var lastRenderedPtsUs: Long = 0L
        private set
    /** Exponential moving average of hardware decode latency in milliseconds. */
    @Volatile var avgDecodeMs: Double = 0.0
        private set
    val droppedFrames: Long get() = droppedCounter.get()
    val queueDepth: Int get() = queue.size
    private val intervalRing = FloatArray(INTERVAL_RING_SIZE)
    private var intervalIndex = 0
    private var intervalCount = 0
    private var lastRenderNs = 0L
    private val intervalLock = Any()
    private var worker: Thread? = null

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

    fun configure(videoWidth: Int, videoHeight: Int, codec: String = "h264") {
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
            droppedCounter.incrementAndGet()
            requestKeyFrame()
            return
        }
        if (!queue.offer(frame)) {
            val dropped = queue.poll()
            droppedCounter.incrementAndGet()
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
        enqueueTimesNs.clear()
        droppedCounter.set(0L)
        avgDecodeMs = 0.0
        synchronized(intervalLock) {
            intervalIndex = 0
            intervalCount = 0
            lastRenderNs = 0L
        }
        waitingForKeyFrame = true
        lastRenderedPtsUs = 0L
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
        enqueueTimesNs.clear()
        waitingForKeyFrame = true
        lastRenderedPtsUs = 0L
    }

    private fun decodeLoop(target: Surface, videoWidth: Int, videoHeight: Int, mime: String) {
        var decoder: MediaCodec? = null
        try {
            decoder = MediaCodec.createDecoderByType(mime)
            val format = MediaFormat.createVideoFormat(mime, videoWidth, videoHeight)
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, MAX_FRAME_BYTES)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                format.setInteger(MediaFormat.KEY_PRIORITY, 0)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                val supportsLowLatency = try {
                    decoder.codecInfo.getCapabilitiesForType(mime)
                        .isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)
                } catch (_: Exception) { false }
                if (supportsLowLatency) format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
            }
            decoder.configure(format, target, null, 0)
            try { decoder.setVideoScalingMode(MediaCodec.VIDEO_SCALING_MODE_SCALE_TO_FIT) } catch (_: Exception) { }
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
                if (enqueueTimesNs.size > 32) enqueueTimesNs.clear()
                enqueueTimesNs[frame.ptsUs] = SystemClock.elapsedRealtimeNanos()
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
                index >= 0 -> {
                    val nowNs = SystemClock.elapsedRealtimeNanos()
                    synchronized(intervalLock) {
                        if (lastRenderNs > 0L) {
                            val dtMs = ((nowNs - lastRenderNs).coerceAtLeast(0L)) / 1_000_000f
                            intervalRing[intervalIndex] = dtMs.coerceAtMost(120f)
                            intervalIndex = (intervalIndex + 1) % INTERVAL_RING_SIZE
                            if (intervalCount < INTERVAL_RING_SIZE) intervalCount++
                        }
                        lastRenderNs = nowNs
                    }
                    if (info.presentationTimeUs > 0L) {
                        lastRenderedPtsUs = info.presentationTimeUs
                        val queuedAt = enqueueTimesNs.remove(info.presentationTimeUs)
                        if (queuedAt != null) {
                            val decodeMs = ((nowNs - queuedAt).coerceAtLeast(0L)) / 1_000_000.0
                            avgDecodeMs = if (avgDecodeMs <= 0.0) decodeMs else (avgDecodeMs * 0.85 + decodeMs * 0.15)
                        }
                    }
                    codec.releaseOutputBuffer(index, true)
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
