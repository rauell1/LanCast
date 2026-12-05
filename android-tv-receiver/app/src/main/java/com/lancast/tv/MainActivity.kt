package com.lancast.tv

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import com.lancast.tv.decoder.AudioStreamPlayer
import com.lancast.tv.decoder.HardwareVideoDecoder
import com.lancast.tv.discovery.NsdBroadcaster
import com.lancast.tv.security.PreferencesTrustedSenderStore
import com.lancast.tv.server.CastReceiverServer
import com.lancast.tv.server.PairingPinManager
import com.lancast.tv.ui.CastSurfaceScreen
import com.lancast.tv.ui.RemoteCommand
import com.lancast.tv.ui.StandbyScreen
import com.lancast.tv.updater.TvGitHubUpdater
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.Inet4Address
import java.net.NetworkInterface

private data class ReceiverUiState(
    val connected: Boolean = false,
    val ipAddress: String = "Checking…",
    val networkName: String = "SSID unavailable",
    val pin: String = "----",
    val status: String = "Starting LanCast receiver…",
    val updateStatus: String = "",
    val width: Int = 0,
    val height: Int = 0,
    val fps: Double = 0.0,
    val bitrateMbps: Double = 0.0,
    val latencyMs: Double? = null,
    val muted: Boolean = false,
    val paused: Boolean = false,
    val codecLabel: String = "H.264",
    val trustedSenders: List<String> = emptyList()
)

class MainActivity : ComponentActivity() {
    private var uiState by mutableStateOf(ReceiverUiState())
    private lateinit var pinManager: PairingPinManager
    private lateinit var receiver: CastReceiverServer
    private lateinit var broadcaster: NsdBroadcaster
    private lateinit var videoDecoder: HardwareVideoDecoder
    private lateinit var audioPlayer: AudioStreamPlayer
    private lateinit var trustStore: PreferencesTrustedSenderStore
    private val pinRefreshHandler = Handler(Looper.getMainLooper())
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
        window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_FULLSCREEN
            or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)

        pinManager = PairingPinManager()
        pinRefreshHandler.postDelayed(pinRefreshTask, 60_000L)
        audioPlayer = AudioStreamPlayer()
        trustStore = PreferencesTrustedSenderStore(this)
        val receiverId = PreferencesTrustedSenderStore.receiverId(this)
        val codecs = HardwareVideoDecoder.supportedCodecs()
        videoDecoder = HardwareVideoDecoder(
            onError = { message -> runOnUiThread { uiState = uiState.copy(status = "Video decoder: $message") } },
            onNeedKeyFrame = { if (::receiver.isInitialized) receiver.sendControl("keyframe") }
        )
        uiState = uiState.copy(ipAddress = localIpv4(), networkName = localWifiSsid(), pin = pinManager.currentPin, trustedSenders = trustedNames())

        receiver = CastReceiverServer(
            context = this,
            pinManager = pinManager,
            trustStore = trustStore,
            receiverId = receiverId,
            receiverName = "LanCast TV · ${android.os.Build.MODEL.take(32)}",
            codecs = codecs,
            onStatus = { message -> runOnUiThread { uiState = uiState.copy(status = message, pin = pinManager.currentPin) } },
            onTrustChanged = { runOnUiThread { uiState = uiState.copy(trustedSenders = trustedNames()) } },
            onConnection = { connected, _, graceful ->
                runOnUiThread {
                    val idle = if (graceful) "Waiting for a Windows sender on port 8989" else "Connection lost. Waiting for the PC to reconnect…"
                    uiState = uiState.copy(connected = connected, status = if (!connected) idle else uiState.status, muted = if (connected) false else uiState.muted, latencyMs = null, paused = false)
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
                val codec = config.optString("videoCodec", "h264")
                val label = if (codec == "h265") "H.265" else "H.264"
                runOnUiThread { uiState = uiState.copy(width = width, height = height, codecLabel = label, paused = false, status = "Receiving ${width}×$height $label") }
                videoDecoder.configure(width, height, codec)
                try { audioPlayer.start() } catch (e: Exception) {
                    runOnUiThread { uiState = uiState.copy(status = "Video connected; audio unavailable: ${e.message ?: "AudioTrack error"}") }
                }
            },
            onVideo = { bytes, timestampUs, keyFrame -> videoDecoder.queueFrame(bytes, timestampUs, keyFrame) },
            onAudio = { bytes, timestampUs -> audioPlayer.enqueue(bytes, timestampUs) },
            onStats = { fps, bitrate -> runOnUiThread { uiState = uiState.copy(fps = fps, bitrateMbps = bitrate) } },
            onLatency = { latency -> runOnUiThread { uiState = uiState.copy(latencyMs = latency) } }
        )
        broadcaster = NsdBroadcaster(this, receiverId) { message ->
            runOnUiThread {
                val idleStatus = uiState.status.startsWith("Starting") || uiState.status.startsWith("Waiting for a Windows sender") ||
                    uiState.status.startsWith("LAN discovery") || uiState.status.startsWith("mDNS registration")
                if (!uiState.connected && idleStatus) uiState = uiState.copy(status = message)
            }
        }
        receiver.start()
        broadcaster.start()

        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                if (uiState.connected) {
                    CastSurfaceScreen(
                        width = uiState.width,
                        height = uiState.height,
                        fps = uiState.fps,
                        bitrateMbps = uiState.bitrateMbps,
                        latencyMs = uiState.latencyMs,
                        status = uiState.status,
                        codecLabel = uiState.codecLabel,
                        muted = uiState.muted,
                        paused = uiState.paused,
                        onSurfaceChanged = { surface: Surface? -> videoDecoder.setSurface(surface) },
                        onRemote = { command -> handleRemote(command) },
                        onMute = {
                            val next = !uiState.muted
                            uiState = uiState.copy(muted = next)
                            audioPlayer.setMuted(next)
                        },
                        onDisconnect = { receiver.disconnectCurrent() },
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    StandbyScreen(
                        deviceName = "LanCast TV · ${android.os.Build.MODEL}",
                        ipAddress = uiState.ipAddress,
                        networkName = uiState.networkName,
                        pairingPin = uiState.pin,
                        status = uiState.status,
                        updateStatus = uiState.updateStatus,
                        trustedSenders = uiState.trustedSenders,
                        onForgetTrusted = {
                            trustStore.forgetAll()
                            uiState = uiState.copy(trustedSenders = emptyList(), status = "Trusted PCs forgotten. They will need the PIN next time.")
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

    private fun trustedNames(): List<String> = trustStore.list().map { it.name }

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
        }
    }

    override fun onDestroy() {
        pinRefreshHandler.removeCallbacks(pinRefreshTask)
        broadcaster.stop()
        receiver.stop()
        audioPlayer.stop()
        videoDecoder.stop()
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    private fun localWifiSsid(): String {
        return try {
            val wifi = applicationContext.getSystemService(android.content.Context.WIFI_SERVICE) as android.net.wifi.WifiManager
            val value = wifi.connectionInfo?.ssid?.trim('"')
            value?.takeIf { it.isNotBlank() && it != "<unknown ssid>" } ?: "SSID unavailable (Android privacy restriction)"
        } catch (_: Exception) { "SSID unavailable" }
    }

    private fun localIpv4(): String {
        return try {
            val address = NetworkInterface.getNetworkInterfaces()?.toList()
                ?.asSequence()
                ?.filter { it.isUp && !it.isLoopback }
                ?.flatMap { it.inetAddresses.toList().asSequence() }
                ?.filterIsInstance<Inet4Address>()
                ?.firstOrNull { it.isSiteLocalAddress && !it.isLoopbackAddress }
            address?.hostAddress ?: "Unavailable, enter IP manually"
        } catch (_: Exception) { "Unavailable, enter IP manually" }
    }
}
