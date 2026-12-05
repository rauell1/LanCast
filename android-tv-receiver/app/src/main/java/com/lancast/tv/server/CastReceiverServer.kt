package com.lancast.tv.server

import android.content.Context
import android.net.wifi.WifiManager
import android.os.SystemClock
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

class CastReceiverServer(
    private val context: Context,
    private val pinManager: PairingPinManager,
    private val onStatus: (String) -> Unit,
    private val onConnection: (Boolean, String?) -> Unit,
    private val onConfig: (JSONObject) -> Unit,
    private val onVideo: (ByteArray, Long, Boolean) -> Unit,
    private val onAudio: (ByteArray, Long) -> Unit,
    private val onStats: (Double, Double) -> Unit,
    private val onLatency: (Double) -> Unit
) {
    private val running = AtomicBoolean(false)
    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var currentClient: Socket? = null
    private var worker: Thread? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    @Synchronized
    fun start() {
        if (!running.compareAndSet(false, true)) return
        try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            multicastLock = wifi.createMulticastLock("LanCastReceiver").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { }
        worker = Thread(::acceptLoop, "LanCast-Receiver").apply {
            isDaemon = true
            start()
        }
    }

    fun disconnectCurrent() {
        try { currentClient?.close() } catch (_: IOException) { }
    }

    @Synchronized
    fun stop() {
        if (!running.getAndSet(false)) return
        disconnectCurrent()
        try { serverSocket?.close() } catch (_: IOException) { }
        try { worker?.join(900) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        worker = null
        serverSocket = null
        try { if (multicastLock?.isHeld == true) multicastLock?.release() } catch (_: RuntimeException) { }
        multicastLock = null
        onConnection(false, null)
    }

    private fun acceptLoop() {
        try {
            val listener = ServerSocket()
            listener.reuseAddress = true
            listener.bind(InetSocketAddress(PORT))
            serverSocket = listener
            onStatus("Waiting for a Windows sender on port $PORT")
            while (running.get()) {
                val socket = try { listener.accept() } catch (e: SocketException) {
                    if (running.get()) onStatus("Receiver socket closed: ${e.message ?: "network error"}")
                    break
                }
                currentClient = socket
                try {
                    socket.tcpNoDelay = true
                    socket.keepAlive = true
                    socket.soTimeout = PAIRING_TIMEOUT_MS
                    handleClient(socket)
                } catch (e: Exception) {
                    if (running.get()) onStatus(e.message ?: "Sender disconnected")
                } finally {
                    try { socket.close() } catch (_: IOException) { }
                    currentClient = null
                    onConnection(false, null)
                    if (running.get()) onStatus("Waiting for a Windows sender on port $PORT")
                }
            }
        } catch (e: Exception) {
            if (running.get()) onStatus("Could not listen on port $PORT: ${e.message ?: "permission or network error"}")
        } finally {
            try { serverSocket?.close() } catch (_: IOException) { }
            serverSocket = null
        }
    }

    private fun handleClient(socket: Socket) {
        val input = DataInputStream(socket.getInputStream())
        val output = DataOutputStream(socket.getOutputStream())
        val remote = socket.inetAddress?.hostAddress
        onStatus("Pairing request from ${remote ?: "local device"}")
        val hello = CastProtocol.read(input)
        if (hello == null || hello.type != CastProtocol.Type.HELLO) {
            sendText(output, CastProtocol.Type.REJECT, "Expected HELLO")
            return
        }
        if (hello.flags != 0 || hello.payload.isEmpty() || hello.payload.size > MAX_HELLO_PACKET) {
            sendText(output, CastProtocol.Type.REJECT, "Invalid pairing request")
            return
        }
        val helloJson = try { JSONObject(String(hello.payload, Charsets.UTF_8)) } catch (_: Exception) {
            sendText(output, CastProtocol.Type.REJECT, "Invalid pairing request")
            return
        }
        if (!pinManager.verify(helloJson.optString("pin"))) {
            sendText(output, CastProtocol.Type.REJECT, "PIN incorrect or temporarily locked")
            return
        }
        sendText(output, CastProtocol.Type.ACCEPT, "Paired")
        socket.soTimeout = 0
        onConnection(true, remote)
        onStatus("Connected to ${remote ?: "Windows sender"}")

        val pingSentAtNs = ConcurrentHashMap<Long, Long>()
        val outputLock = Any()
        val pinger = Executors.newSingleThreadScheduledExecutor { runnable -> Thread(runnable, "LanCast-Ping").apply { isDaemon = true } }
        pinger.scheduleAtFixedRate({
            val sentAtNs = SystemClock.elapsedRealtimeNanos()
            val stamp = sentAtNs / 1_000L
            pingSentAtNs[stamp] = sentAtNs
            val cutoffNs = sentAtNs - PING_RETENTION_NS
            pingSentAtNs.entries.filter { it.value < cutoffNs }.forEach { pingSentAtNs.remove(it.key, it.value) }
            try {
                synchronized(outputLock) {
                    if (!socket.isClosed) CastProtocol.write(output, CastProtocol.Packet(CastProtocol.Type.PING, 0, stamp, ByteArray(0)))
                }
            } catch (_: IOException) {
                pingSentAtNs.remove(stamp)
            }
        }, 2, 3, TimeUnit.SECONDS)

        var frames = 0
        var bytes = 0L
        var configured = false
        var startedAt = System.nanoTime()
        try {
            while (running.get() && !socket.isClosed) {
                val packet = CastProtocol.read(input) ?: break
                when (packet.type) {
                    CastProtocol.Type.CONFIG -> {
                        if (packet.flags != 0 || packet.payload.isEmpty() || packet.payload.size > MAX_CONFIG_PACKET) throw IOException("Invalid stream configuration packet")
                        val config = JSONObject(String(packet.payload, Charsets.UTF_8))
                        val width = config.optInt("width", 0)
                        val height = config.optInt("height", 0)
                        val fps = config.optInt("fps", 0)
                        val bitrateMbps = config.optDouble("bitrateMbps", Double.NaN)
                        if (width !in 64..4096 || height !in 64..4096 || width % 2 != 0 || height % 2 != 0) throw IOException("Invalid stream dimensions")
                        if ((fps != 30 && fps != 60) || !bitrateMbps.isFinite() || bitrateMbps !in 2.0..15.0) throw IOException("Invalid stream quality settings")
                        if (config.optString("videoCodec") != "h264") throw IOException("Sender codec is not supported")
                        if (config.optString("audioCodec", "pcm_s16le") != "pcm_s16le" ||
                            config.optInt("audioSampleRate", 48_000) != 48_000 || config.optInt("audioChannels", 2) != 2) {
                            throw IOException("Unsupported audio format; expected PCM16 stereo at 48 kHz")
                        }
                        configured = true
                        onConfig(config)
                    }
                    CastProtocol.Type.VIDEO -> {
                        if ((packet.flags and CastProtocol.FLAG_KEY_FRAME.inv()) != 0 || !configured || packet.payload.isEmpty() || packet.payload.size > MAX_VIDEO_PACKET) throw IOException("Invalid or unconfigured video frame")
                        onVideo(packet.payload, packet.timestampUs, (packet.flags and CastProtocol.FLAG_KEY_FRAME) != 0)
                        frames += 1
                        bytes += packet.payload.size
                    }
                    CastProtocol.Type.AUDIO -> {
                        if (packet.flags != 0 || !configured || packet.payload.isEmpty() || packet.payload.size > MAX_AUDIO_PACKET || packet.payload.size % PCM_BYTES_PER_SAMPLE_FRAME != 0) {
                            throw IOException("Invalid PCM audio packet")
                        }
                        onAudio(packet.payload, packet.timestampUs)
                        bytes += packet.payload.size
                    }
                    CastProtocol.Type.PING -> {
                        if (packet.flags !in 0..CastProtocol.FLAG_WINDOWS_ORIGIN_PING || packet.payload.isNotEmpty()) throw IOException("Invalid PING packet")
                        synchronized(outputLock) {
                            CastProtocol.write(output, CastProtocol.Packet(CastProtocol.Type.PONG, packet.flags, packet.timestampUs, ByteArray(0)))
                        }
                    }
                    CastProtocol.Type.PONG -> {
                        if (packet.flags !in 0..CastProtocol.FLAG_WINDOWS_ORIGIN_PING || packet.payload.isNotEmpty()) throw IOException("Invalid PONG packet")
                        if (packet.flags == 0) {
                            val sentAtNs = pingSentAtNs.remove(packet.timestampUs)
                            if (sentAtNs != null) {
                                val roundTripNs = (SystemClock.elapsedRealtimeNanos() - sentAtNs).coerceAtLeast(0L)
                                onLatency(roundTripNs / 2_000_000.0)
                            }
                        }
                    }
                    CastProtocol.Type.DISCONNECT -> {
                        if (packet.flags != 0 || packet.payload.isNotEmpty()) throw IOException("Invalid DISCONNECT packet")
                        break
                    }
                    else -> throw IOException("Unsupported message type ${packet.type}")
                }
                val now = System.nanoTime()
                val elapsed = now - startedAt
                if (elapsed >= STATS_WINDOW_NS) {
                    val seconds = elapsed / 1_000_000_000.0
                    onStats(frames / seconds, (bytes * 8.0 / seconds) / 1_000_000.0)
                    frames = 0
                    bytes = 0L
                    startedAt = now
                }
            }
        } finally {
            pinger.shutdownNow()
        }
    }

    private fun sendText(output: DataOutputStream, type: Int, text: String) {
        CastProtocol.write(output, CastProtocol.Packet(type, 0, 0, text.toByteArray(Charsets.UTF_8)))
    }

    companion object {
        const val PORT = 8989
        private const val PAIRING_TIMEOUT_MS = 12_000
        private const val PING_RETENTION_NS = 15_000_000_000L
        private const val MAX_HELLO_PACKET = 4 * 1024
        private const val MAX_CONFIG_PACKET = 16 * 1024
        private const val MAX_VIDEO_PACKET = 4 * 1024 * 1024
        private const val MAX_AUDIO_PACKET = 256 * 1024
        private const val PCM_BYTES_PER_SAMPLE_FRAME = 4
        private const val STATS_WINDOW_NS = 1_000_000_000L
    }
}
