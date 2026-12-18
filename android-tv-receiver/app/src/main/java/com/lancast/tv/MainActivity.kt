package com.lancast.tv

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface
import java.nio.ByteBuffer
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.lancast.tv.decoder.AudioStreamPlayer
import com.lancast.tv.decoder.HardwareVideoDecoder
import com.lancast.tv.decoder.VideoHealth
import com.lancast.tv.decoder.VideoStallDetector
import com.lancast.tv.discovery.LocalNetworkInfo
import com.lancast.tv.discovery.NsdBroadcaster
import com.lancast.tv.security.PreferencesTrustedSenderStore
import com.lancast.tv.security.TrustedSender
import com.lancast.tv.server.CastReceiverServer
import com.lancast.tv.server.PairingPinManager
import com.lancast.tv.ui.CastSurfaceScreen
import com.lancast.tv.ui.RemoteCommand
import com.lancast.tv.ui.StandbyScreen
import com.lancast.tv.updater.TvGitHubUpdater
import kotlinx.coroutines.launch
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.atomic.AtomicLong

private data class ReceiverUiState(
    val connected: Boolean = false,
    val deviceName: String = "LanCast TV",
    val ipAddress: String = "Checking…",
    val networkName: String = "SSID unavailable",
    val pin: String = "----",
    val status: String = "Starting LanCast receiver…",
    val updateStatus: String = "",
    val availableUpdateVersion: String? = null,
    val availableUpdateNotes: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val fps: Double = 0.0,
    val bitrateMbps: Double = 0.0,
    val latencyMs: Double? = null,
    val decodeMs: Double = 0.0,
    val droppedFrames: Long = 0L,
    val decodedFrames: Long = 0L,
    val p95JitterMs: Double = 0.0,
    val videoQueueDepth: Int = 0,
    val audioBufferMs: Int = 0,
    val audioUnderruns: Int = 0,
    val measuredAvOffsetMs: Double? = null,
    val frameIntervalsMs: List<Float> = emptyList(),
    val muted: Boolean = false,
    val paused: Boolean = false,
    val syncOffsetMs: Int = 0,
    val codecLabel: String = "H.264",
    val audioLabel: String = "PCM",
    val videoHealth: VideoHealth = VideoHealth.OK,
    val trustedSenders: List<TrustedSender> = emptyList()
)

class MainActivity : ComponentActivity() {
    private var uiState by mutableStateOf(ReceiverUiState())
    private lateinit var pinManager: PairingPinManager
    private lateinit var receiver: CastReceiverServer
    private lateinit var broadcaster: NsdBroadcaster
    private lateinit var videoDecoder: HardwareVideoDecoder
    private lateinit var audioPlayer: AudioStreamPlayer
    private lateinit var trustStore: PreferencesTrustedSenderStore
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val pinRefreshHandler = Handler(Looper.getMainLooper())
    private val receivedVideoPackets = AtomicLong()
    private val stallDetector = VideoStallDetector()
    private val pinRefreshTask = object : Runnable {
        override fun run() {
            if (::pinManager.isInitialized && !uiState.connected) {
                val current = pinManager.currentPin
                if (uiState.pin != current) uiState = uiState.copy(pin = current)
            }
            pinRefreshHandler.postDelayed(this, 60_000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableImmersiveFullscreen()

        pinManager = PairingPinManager()
        pinRefreshHandler.postDelayed(pinRefreshTask, 60_000L)
        trustStore = PreferencesTrustedSenderStore(this)
        val receiverId = PreferencesTrustedSenderStore.receiverId(this)
        val initialName = PreferencesTrustedSenderStore.receiverName(this)
        val codecs = HardwareVideoDecoder.supportedCodecs()
        val audioCodecs = AudioStreamPlayer.supportedAudioCodecs()
        audioPlayer = AudioStreamPlayer(
            onError = { message -> runOnUiThread { uiState = uiState.copy(status = "Audio: $message") } }
        )
        videoDecoder = HardwareVideoDecoder(
            onError = { message -> runOnUiThread { uiState = uiState.copy(status = "Video decoder: $message") } },
            onNeedKeyFrame = { if (::receiver.isInitialized) receiver.sendControl("keyframe") },
            masterClockOffsetNsProvider = { audioPlayer.masterClockOffsetNs() }
        )
        uiState = uiState.copy(
            deviceName = initialName,
            ipAddress = localIpv4(),
            networkName = localNetworkSummary(),
            pin = pinManager.currentPin,
            trustedSenders = trustStore.list()
        )
        registerNetworkMonitor()

        receiver = CastReceiverServer(
            context = this,
            pinManager = pinManager,
            trustStore = trustStore,
            receiverId = receiverId,
            receiverNameProvider = { uiState.deviceName },
            codecs = codecs,
            audioCodecs = audioCodecs,
            onStatus = { message -> runOnUiThread { uiState = uiState.copy(status = message, pin = pinManager.currentPin) } },
            onTrustChanged = { runOnUiThread { uiState = uiState.copy(trustedSenders = trustStore.list()) } },
            onConnection = { connected, _, graceful ->
                runOnUiThread {
                    val idle = if (graceful) "Waiting for a Windows sender on port 8989" else "Connection lost. Waiting for the PC to reconnect…"
                    uiState = uiState.copy(
                        connected = connected,
                        status = if (!connected) idle else uiState.status,
                        muted = if (connected) false else uiState.muted,
                        latencyMs = null,
                        decodedFrames = if (connected) uiState.decodedFrames else 0L,
                        paused = false,
                        videoHealth = VideoHealth.OK
                    )
                    if (!connected) synchronized(stallDetector) { stallDetector.clear() }
                    if (connected) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    else {
                        window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        audioPlayer.stop()
                        videoDecoder.stop()
                    }
                }
            },
            onConfig = { config ->
                val width = config.optInt("width")
                val height = config.optInt("height")
                val fps = config.optInt("fps", 60)
                val codec = config.optString("videoCodec", "h264")
                val audioCodec = config.optString("audioCodec", AudioStreamPlayer.CODEC_PCM)
                val audioChannels = config.optInt("audioChannels", 2)
                val hdr10 = config.optBoolean("hdr10", false)
                val lowLatency = config.optBoolean("lowLatency", true)
                val label = when (codec) {
                    "av1" -> if (hdr10) "AV1 HDR10" else "AV1"
                    "h265" -> if (hdr10) "H.265 HDR10" else "H.265"
                    else -> "H.264"
                }
                val chLabel = when (audioChannels) {
                    8 -> " 7.1"
                    6 -> " 5.1"
                    else -> ""
                }
                val aLabel = when (audioCodec) {
                    AudioStreamPlayer.CODEC_OPUS -> "Opus$chLabel"
                    AudioStreamPlayer.CODEC_PCM24 -> "PCM 24-bit$chLabel"
                    else -> "PCM$chLabel"
                }
                runOnUiThread {
                    matchDisplayRefreshRate(fps)
                    uiState = uiState.copy(
                        width = width,
                        height = height,
                        codecLabel = label,
                        audioLabel = aLabel,
                        paused = false,
                        status = "Receiving ${width}x$height $label @ ${fps}Hz · $aLabel"
                    )
                }
                videoDecoder.configure(width, height, codec, fps, hdr10)
                synchronized(stallDetector) {
                    stallDetector.reset(SystemClock.elapsedRealtime(), receivedVideoPackets.get(), videoDecoder.decodedFrames)
                }
                try {
                    audioPlayer.setSyncOffsetMs(uiState.syncOffsetMs)
                    audioPlayer.start(audioCodec, lowLatency, audioChannels)
                } catch (e: Exception) {
                    runOnUiThread { uiState = uiState.copy(status = "Video connected; audio unavailable: ${e.message ?: "AudioTrack error"}") }
                }
            },
            onVideo = { bytes, timestampUs, keyFrame ->
                receivedVideoPackets.incrementAndGet()
                videoDecoder.queueFrame(bytes, timestampUs, keyFrame)
            },
            onAudio = { bytes, timestampUs -> audioPlayer.enqueue(bytes, timestampUs) },
            onStats = { fps, bitrate ->
                val vPts = videoDecoder.lastRenderedPtsUs
                val aPts = audioPlayer.lastAudioPtsUs
                val avOffset = if (vPts > 0L && aPts > 0L) (aPts - vPts) / 1_000.0 else null
                val intervals = videoDecoder.snapshotFrameIntervals()
                val jitter = videoDecoder.p95JitterMs()
                val health = synchronized(stallDetector) {
                    stallDetector.update(SystemClock.elapsedRealtime(), receivedVideoPackets.get(), videoDecoder.decodedFrames, uiState.paused)
                }
                runOnUiThread {
                    uiState = uiState.copy(
                        fps = fps,
                        bitrateMbps = bitrate,
                        decodeMs = videoDecoder.avgDecodeMs,
                        droppedFrames = videoDecoder.droppedFrames,
                        decodedFrames = videoDecoder.decodedFrames,
                        p95JitterMs = jitter,
                        videoQueueDepth = videoDecoder.queueDepth,
                        audioBufferMs = audioPlayer.bufferedMs,
                        audioUnderruns = audioPlayer.underrunCount,
                        measuredAvOffsetMs = avOffset,
                        frameIntervalsMs = intervals,
                        videoHealth = health
                    )
                }
            },
            onLatency = { latency -> runOnUiThread { uiState = uiState.copy(latencyMs = latency) } },
            onRemoteControl = { action ->
                runOnUiThread {
                    if (action == "pause") uiState = uiState.copy(paused = true)
                    else if (action == "resume") uiState = uiState.copy(paused = false)
                }
            },
            receiverTelemetryProvider = {
                org.json.JSONObject()
                    .put("p95JitterMs", videoDecoder.p95JitterMs())
                    .put("decodeMs", videoDecoder.avgDecodeMs)
                    .put("videoQueueDepth", videoDecoder.queueDepth)
                    .put("audioBufferMs", audioPlayer.bufferedMs)
                    .put("audioUnderruns", audioPlayer.underrunCount)
                    .put("droppedFrames", videoDecoder.droppedFrames)
                    .put("decodedFrames", videoDecoder.decodedFrames)
                    .put("videoHealth", uiState.videoHealth.name)
            },
            onClipboardSync = { text ->
                runOnUiThread {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    val synced = try {
                        cm?.setPrimaryClip(ClipData.newPlainText("LanCast Clipboard", text)) != null
                    } catch (_: SecurityException) {
                        false
                    }
                    val status = if (synced) {
                        "Clipboard synced (${text.length} chars)"
                    } else {
                        "Could not copy the PC's clipboard text on this TV"
                    }
                    uiState = uiState.copy(status = status)
                }
            },
            onMediaDrop = { fileName, kind, sizeBytes ->
                runOnUiThread {
                    val kb = (sizeBytes / 1024L).coerceAtLeast(1L)
                    uiState = uiState.copy(status = "Received $kind drop: $fileName ($kb KB)")
                }
            }
        )
        broadcaster = NsdBroadcaster(this, receiverId, deviceNameProvider = { uiState.deviceName }) { message ->
            runOnUiThread {
                val idleStatus = uiState.status.startsWith("Starting") || uiState.status.startsWith("Waiting for a Windows sender") ||
                    uiState.status.startsWith("LAN discovery") || uiState.status.startsWith("mDNS registration")
                if (!uiState.connected && idleStatus) uiState = uiState.copy(status = message)
            }
        }
        receiver.start()
        broadcaster.start()
        // Silently check GitHub Releases on startup so TV updates are surfaced automatically over Wi-Fi.
        lifecycleScope.launch {
            val update = TvGitHubUpdater().checkAvailableUpdate()
            if (update != null) {
                uiState = uiState.copy(
                    availableUpdateVersion = update.version,
                    availableUpdateNotes = update.releaseNotes,
                    updateStatus = "Update v${update.version} is ready over Wi-Fi. Select Install update below."
                )
            }
        }

        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                if (uiState.connected) {
                    CastSurfaceScreen(
                        width = uiState.width,
                        height = uiState.height,
                        fps = uiState.fps,
                        bitrateMbps = uiState.bitrateMbps,
                        latencyMs = uiState.latencyMs,
                        decodeMs = uiState.decodeMs,
                        droppedFrames = uiState.droppedFrames,
                        decodedFrames = uiState.decodedFrames,
                        p95JitterMs = uiState.p95JitterMs,
                        videoQueueDepth = uiState.videoQueueDepth,
                        audioBufferMs = uiState.audioBufferMs,
                        audioUnderruns = uiState.audioUnderruns,
                        measuredAvOffsetMs = uiState.measuredAvOffsetMs,
                        frameIntervalsMs = uiState.frameIntervalsMs,
                        status = uiState.status,
                        codecLabel = uiState.codecLabel,
                        audioLabel = uiState.audioLabel,
                        muted = uiState.muted,
                        paused = uiState.paused,
                        syncOffsetMs = uiState.syncOffsetMs,
                        videoHealth = uiState.videoHealth,
                        onSurfaceChanged = { surface: Surface? -> videoDecoder.setSurface(surface) },
                        onRemote = { command -> handleRemote(command) },
                        onMute = {
                            val next = !uiState.muted
                            uiState = uiState.copy(muted = next)
                            audioPlayer.setMuted(next)
                        },
                        onAdjustSync = { deltaMs ->
                            val next = (uiState.syncOffsetMs + deltaMs).coerceIn(-500, 500)
                            uiState = uiState.copy(syncOffsetMs = next)
                            audioPlayer.setSyncOffsetMs(next)
                        },
                        onExportLog = { exportTvPerfLog() },
                        onDisconnect = { receiver.disconnectCurrent() },
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    StandbyScreen(
                        deviceName = uiState.deviceName,
                        ipAddress = uiState.ipAddress,
                        networkName = uiState.networkName,
                        pairingPin = uiState.pin,
                        status = uiState.status,
                        updateStatus = uiState.updateStatus,
                        availableUpdateVersion = uiState.availableUpdateVersion,
                        availableUpdateNotes = uiState.availableUpdateNotes,
                        trustedSenders = uiState.trustedSenders,
                        onRenameDevice = { newName ->
                            val saved = PreferencesTrustedSenderStore.setReceiverName(this@MainActivity, newName)
                            uiState = uiState.copy(deviceName = saved, status = "TV name updated to $saved")
                            broadcaster.restart()
                        },
                        onForgetOne = { senderId ->
                            trustStore.forget(senderId)
                            uiState = uiState.copy(
                                trustedSenders = trustStore.list(),
                                status = "Trusted PC forgotten. It will need the PIN next time."
                            )
                        },
                        onForgetTrusted = {
                            trustStore.forgetAll()
                            uiState = uiState.copy(trustedSenders = emptyList(), status = "All trusted PCs forgotten. They will need the PIN next time.")
                        },
                        onCheckUpdate = {
                            uiState = uiState.copy(updateStatus = "Checking GitHub Releases…")
                            lifecycleScope.launch {
                                val result = TvGitHubUpdater().checkAndInstall(this@MainActivity) { progress ->
                                    runOnUiThread { uiState = uiState.copy(updateStatus = progress) }
                                }
                                uiState = uiState.copy(updateStatus = result)
                            }
                        }
                    )
                }
            }
        }
    }

    private fun matchDisplayRefreshRate(targetFps: Int) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        try {
            @Suppress("DEPRECATION")
            val activeDisplay = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) display else windowManager.defaultDisplay
            val modes = activeDisplay?.supportedModes ?: return
            val current = activeDisplay.mode
            val desired = if (targetFps <= 30) 60f else targetFps.toFloat()
            val best = modes
                .filter { it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight }
                .minByOrNull { kotlin.math.abs(it.refreshRate - desired) }
            if (best != null && best.modeId != current.modeId && kotlin.math.abs(best.refreshRate - desired) < 2.5f) {
                val attrs = window.attributes
                attrs.preferredDisplayModeId = best.modeId
                window.attributes = attrs
            }
        } catch (_: Exception) { }
    }

    private fun enableImmersiveFullscreen() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.hide(WindowInsetsCompat.Type.systemBars())
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }

    private fun registerNetworkMonitor() {
        try {
            val cm = applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val callback = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) { refreshNetworkInfo() }
                override fun onLost(network: Network) { refreshNetworkInfo() }
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) { refreshNetworkInfo() }
            }
            val request = NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .build()
            cm.registerNetworkCallback(request, callback)
            connectivityManager = cm
            networkCallback = callback
        } catch (_: Exception) { /* Fall back to static initial read */ }
    }

    private fun refreshNetworkInfo() {
        runOnUiThread {
            val ip = localIpv4()
            val net = localNetworkSummary()
            if (uiState.ipAddress != ip || uiState.networkName != net) {
                uiState = uiState.copy(ipAddress = ip, networkName = net)
            }
        }
    }

    private fun exportTvPerfLog() {
        try {
            val file = java.io.File(cacheDir, "lancast-tv-perf.json")
            val json = org.json.JSONObject()
                .put("exportedAtMs", System.currentTimeMillis())
                .put("role", "receiver")
                .put("width", uiState.width)
                .put("height", uiState.height)
                .put("codec", uiState.codecLabel)
                .put("audioCodec", uiState.audioLabel)
                .put("fps", uiState.fps)
                .put("bitrateMbps", uiState.bitrateMbps)
                .put("latencyMs", uiState.latencyMs)
                .put("decodeMs", uiState.decodeMs)
                .put("p95JitterMs", uiState.p95JitterMs)
                .put("videoQueueDepth", uiState.videoQueueDepth)
                .put("audioBufferMs", uiState.audioBufferMs)
                .put("audioUnderruns", uiState.audioUnderruns)
                .put("measuredAvOffsetMs", uiState.measuredAvOffsetMs)
                .put("droppedFrames", uiState.droppedFrames)
            file.writeText(json.toString(2))
            uiState = uiState.copy(status = "Saved performance log to ${file.name}")
        } catch (_: Exception) {
            uiState = uiState.copy(status = "Could not export performance log")
        }
    }

    private fun handleRemote(command: RemoteCommand) {
        when (command) {
            RemoteCommand.TOGGLE_PAUSE -> handleRemote(if (uiState.paused) RemoteCommand.RESUME else RemoteCommand.PAUSE)
            RemoteCommand.PAUSE -> if (!uiState.paused) {
                receiver.sendControl("pause")
                uiState = uiState.copy(paused = true)
            }
            RemoteCommand.RESUME -> if (uiState.paused) {
                receiver.sendControl("resume")
                uiState = uiState.copy(paused = false)
            }
            RemoteCommand.QUALITY_UP -> {
                receiver.sendControl("quality-up")
                uiState = uiState.copy(status = "Asked the PC for higher quality")
            }
            RemoteCommand.QUALITY_DOWN -> {
                receiver.sendControl("quality-down")
                uiState = uiState.copy(status = "Asked the PC for lower quality")
            }
            RemoteCommand.MUTE_TOGGLE -> {
                receiver.sendControl("mute-toggle")
            }
        }
    }

    /** Forwards Bluetooth gamepad analog sticks & triggers as Protocol v3 HID_INPUT packets. */
    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        if (uiState.connected && ::receiver.isInitialized && (event.source and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK) {
            val lx = (event.getAxisValue(MotionEvent.AXIS_X) * 32767f).toInt().coerceIn(-32768, 32767)
            val ly = (event.getAxisValue(MotionEvent.AXIS_Y) * 32767f).toInt().coerceIn(-32768, 32767)
            val rx = (event.getAxisValue(MotionEvent.AXIS_Z) * 32767f).toInt().coerceIn(-32768, 32767)
            val ry = (event.getAxisValue(MotionEvent.AXIS_RZ) * 32767f).toInt().coerceIn(-32768, 32767)
            val lt = (event.getAxisValue(MotionEvent.AXIS_LTRIGGER) * 255f).toInt().coerceIn(0, 255)
            val rt = (event.getAxisValue(MotionEvent.AXIS_RTRIGGER) * 255f).toInt().coerceIn(0, 255)
            val payload = ByteBuffer.allocate(14)
                .put(1) // HID_KIND_GAMEPAD
                .put(0) // padIndex 0
                .putShort(0) // buttonsMask
                .putShort(lx.toShort())
                .putShort(ly.toShort())
                .putShort(rx.toShort())
                .putShort(ry.toShort())
                .put(lt.toByte())
                .put(rt.toByte())
                .array()
            receiver.sendHidInput(payload)
            return true
        }
        return super.dispatchGenericMotionEvent(event)
    }

    /** Forwards Bluetooth gamepad buttons to the PC while keeping TV D-pad remote controls local. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (uiState.connected && ::receiver.isInitialized && (event.source and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD) {
            val bit = when (event.keyCode) {
                KeyEvent.KEYCODE_BUTTON_A -> 1 shl 0
                KeyEvent.KEYCODE_BUTTON_B -> 1 shl 1
                KeyEvent.KEYCODE_BUTTON_X -> 1 shl 2
                KeyEvent.KEYCODE_BUTTON_Y -> 1 shl 3
                KeyEvent.KEYCODE_BUTTON_L1 -> 1 shl 4
                KeyEvent.KEYCODE_BUTTON_R1 -> 1 shl 5
                KeyEvent.KEYCODE_BUTTON_SELECT -> 1 shl 6
                KeyEvent.KEYCODE_BUTTON_START -> 1 shl 7
                else -> 0
            }
            if (bit != 0) {
                val buttons = if (event.action == KeyEvent.ACTION_DOWN) bit else 0
                val payload = ByteBuffer.allocate(14)
                    .put(1)
                    .put(0)
                    .putShort(buttons.toShort())
                    .putShort(0).putShort(0).putShort(0).putShort(0)
                    .put(0).put(0)
                    .array()
                receiver.sendHidInput(payload)
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onDestroy() {
        pinRefreshHandler.removeCallbacks(pinRefreshTask)
        networkCallback?.let { cb -> try { connectivityManager?.unregisterNetworkCallback(cb) } catch (_: Exception) { } }
        networkCallback = null
        broadcaster.stop()
        receiver.stop()
        audioPlayer.stop()
        videoDecoder.stop()
        super.onDestroy()
    }

    private fun localNetworkSummary(): String = LocalNetworkInfo.networkSummary(this)

    private fun localIpv4(): String =
        LocalNetworkInfo.findLocalIpv4(this)?.address?.hostAddress ?: "Check TV Wi-Fi settings"
}
