package com.lancast.tv.server

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Process
import android.os.SystemClock
import com.lancast.tv.security.PacketCipher
import com.lancast.tv.security.TrustedSenderStore
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class CastReceiverServer(
    private val context: Context,
    private val pinManager: PairingPinManager,
    private val trustStore: TrustedSenderStore,
    private val receiverId: String,
    private val receiverNameProvider: () -> String,
    private val codecs: List<String>,
    private val audioCodecs: List<String> = listOf("pcm_s16le"),
    private val onStatus: (String) -> Unit,
    /** connected, sender name, and whether the sender said goodbye (false means the link dropped). */
    private val onConnection: (Boolean, String?, Boolean) -> Unit,
    private val onTrustChanged: () -> Unit,
    private val onConfig: (JSONObject) -> Unit,
    private val onVideo: (ByteArray, Long, Boolean) -> Unit,
    private val onAudio: (ByteArray, Long) -> Unit,
    private val onStats: (Double, Double) -> Unit,
    private val onLatency: (Double) -> Unit,
    private val onRemoteControl: (String) -> Unit = {},
    private val receiverTelemetryProvider: () -> JSONObject? = { null },
    private val onClipboardSync: (String) -> Unit = {},
    private val onMediaDrop: (String, String, Long) -> Unit = { _, _, _ -> }
) {
    private val running = AtomicBoolean(false)
    @Volatile private var serverSocket: ServerSocket? = null
    @Volatile private var currentClient: Socket? = null
    private var worker: Thread? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    /** The live, paired session; used to send CONTROL and DISCONNECT from the UI thread. */
    private class LiveSession(val output: DataOutputStream, val cipher: PacketCipher, val lock: Any, val executor: ScheduledExecutorService)
    @Volatile private var live: LiveSession? = null
    @Volatile private var localDisconnect = false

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

    /** Ends the session politely so the PC does not try to reconnect. */
    fun disconnectCurrent() {
        localDisconnect = true
        val session = live
        if (session == null) {
            try { currentClient?.close() } catch (_: IOException) { }
            return
        }
        try {
            session.executor.execute {
                try { writeSecure(session, CastProtocol.Type.DISCONNECT, 0, 0, ByteArray(0)) } catch (_: IOException) { }
                try { currentClient?.close() } catch (_: IOException) { }
            }
        } catch (_: Exception) {
            try { currentClient?.close() } catch (_: IOException) { }
        }
    }

    /** Asks the PC to pause, resume, change quality, or send a keyframe. Safe to call from any thread. */
    fun sendControl(action: String) {
        val session = live ?: return
        try {
            session.executor.execute {
                try { writeSecure(session, CastProtocol.Type.CONTROL, 0, 0, JSONObject().put("action", action).toString().toByteArray(Charsets.UTF_8)) }
                catch (_: IOException) { }
            }
        } catch (_: Exception) { }
    }

    /** Forwards a binary Protocol v3 HID event (gamepad, keyboard, mouse) over the encrypted channel. */
    fun sendHidInput(hidPayload: ByteArray) {
        val session = live ?: return
        if (hidPayload.isEmpty() || hidPayload.size > 64) return
        try {
            session.executor.execute {
                try { writeSecure(session, CastProtocol.Type.HID_INPUT, 0, SystemClock.elapsedRealtimeNanos() / 1_000L, hidPayload) }
                catch (_: IOException) { }
            }
        } catch (_: Exception) { }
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
        releaseWifiLock()
        onConnection(false, null, true)
    }

    @Suppress("DEPRECATION")
    private fun acquireWifiLock() {
        try {
            if (wifiLock?.isHeld == true) return
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wifi.createWifiLock(mode, "LanCastStreaming").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { }
    }

    private fun releaseWifiLock() {
        try { if (wifiLock?.isHeld == true) wifiLock?.release() } catch (_: RuntimeException) { }
        wifiLock = null
    }

    private fun acceptLoop() {
        try { Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY) } catch (_: Exception) { }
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
                localDisconnect = false
                var graceful = true
                var paired = false
                try {
                    socket.tcpNoDelay = true
                    socket.keepAlive = true
                    try { socket.receiveBufferSize = 2 * 1024 * 1024 } catch (_: Exception) { }
                    socket.soTimeout = PAIRING_TIMEOUT_MS
                    val outcome = handleClient(socket) { paired = true }
                    graceful = outcome
                } catch (e: CastProtocol.LegacyProtocolException) {
                    // Answer an old sender in its own framing so it can show why.
                    try {
                        CastProtocol.write(DataOutputStream(socket.getOutputStream()),
                            CastProtocol.Packet(CastProtocol.Type.REJECT, 0, 0, "This TV runs LanCast TV 1.1 or newer. Update LanCast for Windows.".toByteArray(Charsets.UTF_8)),
                            CastProtocol.LEGACY_VERSION)
                    } catch (_: IOException) { }
                    if (running.get()) onStatus(e.message ?: "Sender uses an older protocol")
                } catch (e: ReceiverHandshake.ProbeCompleted) {
                    graceful = true
                } catch (e: ReceiverHandshake.Rejected) {
                    if (running.get()) onStatus("Pairing refused: ${e.message}")
                } catch (e: Exception) {
                    graceful = localDisconnect
                    if (running.get() && !localDisconnect) onStatus(e.message ?: "Sender disconnected")
                } finally {
                    live?.executor?.shutdownNow()
                    live = null
                    releaseWifiLock()
                    try { socket.close() } catch (_: IOException) { }
                    currentClient = null
                    if (paired) onConnection(false, null, graceful)
                    if (running.get() && graceful) onStatus("Waiting for a Windows sender on port $PORT")
                    else if (running.get() && paired) onStatus("Connection lost. Waiting for the PC to reconnect…")
                }
            }
        } catch (e: Exception) {
            if (running.get()) onStatus("Could not listen on port $PORT: ${e.message ?: "permission or network error"}")
        } finally {
            try { serverSocket?.close() } catch (_: IOException) { }
            serverSocket = null
        }
    }

    /** Returns true when the sender ended the session with DISCONNECT. */
    private fun handleClient(socket: Socket, onPaired: () -> Unit): Boolean {
        val input = DataInputStream(socket.getInputStream())
        val output = DataOutputStream(socket.getOutputStream())
        val remote = socket.inetAddress?.hostAddress
        onStatus("Pairing request from ${remote ?: "local device"}")
        val session = ReceiverHandshake(pinManager, trustStore, receiverId, receiverNameProvider(), codecs, audioCodecs).run(input, output)
        if (session.trusted) onTrustChanged()
        // Both sides ping every 3 seconds; 12 seconds of silence means the peer vanished and the socket must be freed.
        socket.soTimeout = SESSION_IDLE_TIMEOUT_MS
        acquireWifiLock()
        onPaired()
        onConnection(true, session.senderName, true)
        onStatus("Connected to ${session.senderName} · encrypted")

        val pingSentAtNs = ConcurrentHashMap<Long, Long>()
        val outputLock = Any()
        val pinger = Executors.newSingleThreadScheduledExecutor { runnable -> Thread(runnable, "LanCast-Ping").apply { isDaemon = true } }
        val liveSession = LiveSession(output, session.outbound, outputLock, pinger)
        live = liveSession
        pinger.scheduleAtFixedRate({
            val sentAtNs = SystemClock.elapsedRealtimeNanos()
            val stamp = sentAtNs / 1_000L
            pingSentAtNs[stamp] = sentAtNs
            val cutoffNs = sentAtNs - PING_RETENTION_NS
            pingSentAtNs.entries.filter { it.value < cutoffNs }.forEach { pingSentAtNs.remove(it.key, it.value) }
            try {
                if (!socket.isClosed) writeSecure(liveSession, CastProtocol.Type.PING, 0, stamp, ByteArray(0))
            } catch (_: IOException) {
                pingSentAtNs.remove(stamp)
            }
        }, 2, 3, TimeUnit.SECONDS)

        val frames = AtomicInteger(0)
        val bytes = AtomicLong(0L)
        val udpFramesReceived = AtomicLong(0L)
        val configured = AtomicBoolean(false)
        var activeAudioCodec = "pcm_s16le"
        var activeAudioChannels = 2
        var fragmentBuffer: java.io.ByteArrayOutputStream? = null
        var expectedFragmentIndex = 0
        var expectedFragmentCount = 0
        var fragmentTimestampUs = 0L
        var fragmentFlags = 0
        val statsLastAtNs = AtomicLong(System.nanoTime())

        // Periodically report TV decoder & audio health back to the sender for closed-loop adaptive quality
        // and UDP delivery watchdog verification.
        pinger.scheduleAtFixedRate({
            try {
                val statsJson = receiverTelemetryProvider() ?: JSONObject()
                statsJson.put("udpFrames", udpFramesReceived.get())
                if (!socket.isClosed) {
                    writeSecure(liveSession, CastProtocol.Type.STATS, 0, 0, statsJson.toString().toByteArray(Charsets.UTF_8))
                }
            } catch (_: Exception) { }
        }, 500, 500, TimeUnit.MILLISECONDS)

        // Update TV HUD FPS/bitrate once per second regardless of whether media arrives over TCP or UDP.
        pinger.scheduleAtFixedRate({
            try {
                val now = System.nanoTime()
                val prev = statsLastAtNs.getAndSet(now)
                val seconds = ((now - prev).coerceAtLeast(1_000_000L)) / 1_000_000_000.0
                val f = frames.getAndSet(0)
                val b = bytes.getAndSet(0L)
                onStats(f / seconds, (b * 8.0 / seconds) / 1_000_000.0)
            } catch (_: Exception) { }
        }, 1_000, 1_000, TimeUnit.MILLISECONDS)

        // Start Protocol v3 encrypted UDP media receiver with XOR-FEC recovery + NACK reporting + probe handshake.
        var udpReceiver: UdpMediaReceiver? = null
        if (session.protocolVersion >= CastProtocol.VERSION && session.senderToReceiverKey.size == 32 && session.senderToReceiverNonce.size == 4) {
            try {
                var boundPort = UDP_PORT
                val probeConfirmed = AtomicBoolean(false)
                val udp = UdpMediaReceiver(
                    key = session.senderToReceiverKey,
                    noncePrefix = session.senderToReceiverNonce,
                    onVideo = { data, ptsUs, isKey ->
                        if (configured.get()) {
                            onVideo(data, ptsUs, isKey)
                            frames.incrementAndGet()
                            udpFramesReceived.incrementAndGet()
                            bytes.addAndGet(data.size.toLong())
                        }
                    },
                    onAudio = { data, ptsUs ->
                        if (configured.get()) {
                            onAudio(data, ptsUs)
                            bytes.addAndGet(data.size.toLong())
                        }
                    },
                    onNack = { missingSeqs ->
                        try {
                            val seqArray = org.json.JSONArray()
                            missingSeqs.forEach { seqArray.put(it) }
                            val payload = JSONObject().put("seqs", seqArray).toString().toByteArray(Charsets.UTF_8)
                            pinger.execute {
                                try { if (!socket.isClosed) writeSecure(liveSession, CastProtocol.Type.UDP_NACK, 0, 0, payload) }
                                catch (_: IOException) { }
                            }
                        } catch (_: Exception) { }
                    },
                    onProbe = {
                        if (probeConfirmed.compareAndSet(false, true)) {
                            val readyPayload = JSONObject()
                                .put("udpReady", true)
                                .put("udpPort", boundPort)
                                .put("fecGroupSize", 4)
                                .toString()
                                .toByteArray(Charsets.UTF_8)
                            pinger.execute {
                                try { if (!socket.isClosed) writeSecure(liveSession, CastProtocol.Type.UDP_NEGOTIATE, 0, 0, readyPayload) }
                                catch (_: IOException) { }
                            }
                        }
                    }
                )
                boundPort = udp.start(UDP_PORT)
                udpReceiver = udp
                val negPayload = JSONObject()
                    .put("udpPort", boundPort)
                    .put("fecGroupSize", 4)
                    .toString()
                    .toByteArray(Charsets.UTF_8)
                writeSecure(liveSession, CastProtocol.Type.UDP_NEGOTIATE, 0, 0, negPayload)
            } catch (_: Exception) {
                udpReceiver?.stop()
                udpReceiver = null
            }
        }
        try {
            while (running.get() && !socket.isClosed) {
                val sealed = CastProtocol.read(input) ?: return false
                val packet = CastProtocol.Packet(sealed.type, sealed.flags, sealed.timestampUs, session.inbound.open(sealed.header, sealed.payload))
                when (packet.type) {
                    CastProtocol.Type.CONFIG -> {
                        if (packet.flags != 0 || packet.payload.isEmpty() || packet.payload.size > MAX_CONFIG_PACKET) throw IOException("Invalid stream configuration packet")
                        val config = JSONObject(String(packet.payload, Charsets.UTF_8))
                        val width = config.optInt("width", 0)
                        val height = config.optInt("height", 0)
                        val fps = config.optInt("fps", 0)
                        val bitrateMbps = config.optDouble("bitrateMbps", Double.NaN)
                        if (width !in 64..4096 || height !in 64..4096 || width % 2 != 0 || height % 2 != 0) throw IOException("Invalid stream dimensions")
                        if ((fps != 30 && fps != 60 && fps != 120) || !bitrateMbps.isFinite() || bitrateMbps !in 2.0..100.0) throw IOException("Invalid stream quality settings")
                        val codec = config.optString("videoCodec")
                        if (codec !in codecs) throw IOException("Sender codec $codec is not supported by this TV")
                        val audioCodec = config.optString("audioCodec", "pcm_s16le")
                        val audioChannels = config.optInt("audioChannels", 2)
                        if (audioCodec !in audioCodecs ||
                            config.optInt("audioSampleRate", 48_000) != 48_000 ||
                            (audioChannels != 2 && audioChannels != 6 && audioChannels != 8)) {
                            throw IOException("Unsupported audio format $audioCodec ($audioChannels ch); expected ${audioCodecs.joinToString("/")} 2/6/8 ch at 48 kHz")
                        }
                        activeAudioCodec = audioCodec
                        activeAudioChannels = audioChannels
                        onConfig(config)
                        configured.set(true)
                    }
                    CastProtocol.Type.VIDEO -> {
                        val allowedVideoFlags = CastProtocol.FLAG_KEY_FRAME or CastProtocol.FLAG_HDR10
                        if ((packet.flags and allowedVideoFlags.inv()) != 0 || !configured.get() || packet.payload.isEmpty() || packet.payload.size > MAX_VIDEO_PACKET) throw IOException("Invalid or unconfigured video frame")
                        fragmentBuffer = null
                        onVideo(packet.payload, packet.timestampUs, (packet.flags and CastProtocol.FLAG_KEY_FRAME) != 0)
                        frames.incrementAndGet()
                        bytes.addAndGet(packet.payload.size.toLong())
                    }
                    CastProtocol.Type.VIDEO_FRAGMENT -> {
                        val allowedVideoFlags = CastProtocol.FLAG_KEY_FRAME or CastProtocol.FLAG_HDR10
                        if ((packet.flags and allowedVideoFlags.inv()) != 0 || !configured.get() || packet.payload.size <= 4) throw IOException("Invalid video fragment")
                        val fragIdx = ((packet.payload[0].toInt() and 0xff) shl 8) or (packet.payload[1].toInt() and 0xff)
                        val fragCount = ((packet.payload[2].toInt() and 0xff) shl 8) or (packet.payload[3].toInt() and 0xff)
                        if (fragCount <= 0 || fragCount > 256 || fragIdx >= fragCount) throw IOException("Invalid video fragment header")
                        if (fragIdx == 0) {
                            fragmentBuffer = java.io.ByteArrayOutputStream(packet.payload.size * fragCount)
                            expectedFragmentIndex = 0
                            expectedFragmentCount = fragCount
                            fragmentTimestampUs = packet.timestampUs
                            fragmentFlags = packet.flags
                        }
                        val acc = fragmentBuffer
                        if (acc != null && fragIdx == expectedFragmentIndex && fragCount == expectedFragmentCount && packet.timestampUs == fragmentTimestampUs) {
                            val sliceLen = packet.payload.size - 4
                            if (acc.size() + sliceLen > MAX_VIDEO_PACKET) throw IOException("Reassembled video frame exceeds limit")
                            acc.write(packet.payload, 4, sliceLen)
                            expectedFragmentIndex += 1
                            bytes.addAndGet(sliceLen.toLong())
                            if (expectedFragmentIndex == expectedFragmentCount) {
                                val fullFrame = acc.toByteArray()
                                fragmentBuffer = null
                                onVideo(fullFrame, fragmentTimestampUs, (fragmentFlags and CastProtocol.FLAG_KEY_FRAME) != 0)
                                frames.incrementAndGet()
                            }
                        } else {
                            fragmentBuffer = null
                        }
                    }
                    CastProtocol.Type.AUDIO -> {
                        val stride16 = activeAudioChannels * 2
                        val stride24 = activeAudioChannels * 3
                        val misalignedPcm = when (activeAudioCodec) {
                            "pcm_s16le" -> packet.payload.size % stride16 != 0
                            "pcm_s24le" -> packet.payload.size % stride24 != 0
                            else -> false
                        }
                        if (packet.flags != 0 || !configured.get() || packet.payload.isEmpty() || packet.payload.size > MAX_AUDIO_PACKET || misalignedPcm) {
                            throw IOException("Invalid audio packet")
                        }
                        onAudio(packet.payload, packet.timestampUs)
                        bytes.addAndGet(packet.payload.size.toLong())
                    }
                    CastProtocol.Type.PING -> {
                        if (packet.flags !in 0..CastProtocol.FLAG_WINDOWS_ORIGIN_PING || packet.payload.isNotEmpty()) throw IOException("Invalid PING packet")
                        writeSecure(liveSession, CastProtocol.Type.PONG, packet.flags, packet.timestampUs, ByteArray(0))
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
                    CastProtocol.Type.CONTROL -> {
                        if (packet.flags != 0 || packet.payload.isEmpty() || packet.payload.size > MAX_CONFIG_PACKET) throw IOException("Invalid CONTROL packet")
                        val action = JSONObject(String(packet.payload, Charsets.UTF_8)).optString("action")
                        if (action == "pause" || action == "resume") onRemoteControl(action)
                    }
                    CastProtocol.Type.CEC_WAKE -> {
                        WakeCecController.wakeTvScreenAndSwitchHdmi(context)
                        onStatus("HDMI-CEC One-Touch Play wake triggered")
                    }
                    CastProtocol.Type.CLIPBOARD_SYNC -> {
                        if (packet.payload.isNotEmpty() && packet.payload.size <= MAX_CLIPBOARD_PACKET) {
                            val clipJson = JSONObject(String(packet.payload, Charsets.UTF_8))
                            val text = clipJson.optString("text", "").take(16_384)
                            if (text.isNotEmpty()) onClipboardSync(text)
                        }
                    }
                    CastProtocol.Type.MEDIA_DROP -> {
                        if (packet.payload.isNotEmpty() && packet.payload.size <= MAX_CONFIG_PACKET) {
                            val dropJson = JSONObject(String(packet.payload, Charsets.UTF_8))
                            val fileName = dropJson.optString("fileName", "shared-media").take(120)
                            val kind = dropJson.optString("kind", "media").take(32)
                            val sizeBytes = dropJson.optLong("sizeBytes", 0L).coerceAtLeast(0L)
                            onMediaDrop(fileName, kind, sizeBytes)
                        }
                    }
                    CastProtocol.Type.DISCONNECT -> {
                        if (packet.flags != 0 || packet.payload.isNotEmpty()) throw IOException("Invalid DISCONNECT packet")
                        return true
                    }
                    else -> throw IOException("Unsupported message type ${packet.type}")
                }
            }
        } finally {
            udpReceiver?.stop()
            pinger.shutdownNow()
        }
        return true
    }

    private fun writeSecure(session: LiveSession, type: Int, flags: Int, timestampUs: Long, payload: ByteArray) {
        synchronized(session.lock) { CastProtocol.writeSealed(session.output, session.cipher, type, flags, timestampUs, payload) }
    }

    companion object {
        const val PORT = 8989
        const val UDP_PORT = 8990
        private const val PAIRING_TIMEOUT_MS = 12_000
        private const val SESSION_IDLE_TIMEOUT_MS = 12_000
        private const val PING_RETENTION_NS = 15_000_000_000L
        private const val MAX_CONFIG_PACKET = 16 * 1024
        private const val MAX_CLIPBOARD_PACKET = 64 * 1024
        private const val MAX_VIDEO_PACKET = 4 * 1024 * 1024
        private const val MAX_AUDIO_PACKET = 256 * 1024
        private const val STATS_WINDOW_NS = 1_000_000_000L
    }
}
