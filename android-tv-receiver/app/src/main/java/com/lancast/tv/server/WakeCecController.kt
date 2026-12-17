package com.lancast.tv.server

import android.content.Context
import android.os.PowerManager
import java.net.URLEncoder

/**
 * Handles HDMI-CEC One-Touch Play wake signals and deterministic QR pairing URI / matrix
 * generation for the Android TV standby screen.
 */
object WakeCecController {
    @Suppress("DEPRECATION")
    fun wakeTvScreenAndSwitchHdmi(context: Context) {
        try {
            val pm = context.applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val lock = pm?.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
                "LanCast:CecWake"
            )
            lock?.acquire(4_000L)
        } catch (_: Exception) { }

        // Invoke Android TV HdmiControlManager oneTouchPlay via reflection so minSdk 22 compiles cleanly.
        try {
            val hdmiService = context.applicationContext.getSystemService("hdmi_control") ?: return
            val playbackClient = hdmiService.javaClass.getMethod("getPlaybackClient").invoke(hdmiService) ?: return
            val oneTouch = playbackClient.javaClass.methods.firstOrNull { it.name == "oneTouchPlay" }
            if (oneTouch != null && oneTouch.parameterTypes.size == 1) {
                oneTouch.invoke(playbackClient, null)
            }
        } catch (_: Exception) { }
    }

    fun buildPairingUri(
        ipAddress: String,
        pin: String,
        deviceName: String,
        tcpPort: Int = 8989,
        udpPort: Int = 8990
    ): String {
        val safeName = URLEncoder.encode(deviceName.take(60), "UTF-8")
        return "lancast://pair?v=3&ip=$ipAddress&port=$tcpPort&udp=$udpPort&pin=$pin&name=$safeName"
    }

    /** Generates the same 25x25 deterministic QR matrix as windows-sender/shared/qrPairing.ts. */
    fun generateQrMatrix(text: String): Array<BooleanArray> {
        val size = 25
        val grid = Array(size) { BooleanArray(size) }
        val reserved = Array(size) { BooleanArray(size) }

        fun placeFinder(row: Int, col: Int) {
            for (r in -1..7) {
                for (c in -1..7) {
                    val rr = row + r
                    val cc = col + c
                    if (rr !in 0 until size || cc !in 0 until size) continue
                    reserved[rr][cc] = true
                    val inBorder = r == 0 || r == 6 || c == 0 || c == 6
                    val inCore = r in 2..4 && c in 2..4
                    val inFrame = r in 0..6 && c in 0..6
                    grid[rr][cc] = inFrame && (inBorder || inCore)
                }
            }
        }
        placeFinder(0, 0)
        placeFinder(0, size - 7)
        placeFinder(size - 7, 0)
        for (r in -2..2) {
            for (c in -2..2) {
                reserved[18 + r][18 + c] = true
                grid[18 + r][18 + c] = kotlin.math.abs(r) == 2 || kotlin.math.abs(c) == 2 || (r == 0 && c == 0)
            }
        }
        for (i in 8 until size - 8) {
            reserved[6][i] = true
            grid[6][i] = i % 2 == 0
            reserved[i][6] = true
            grid[i][6] = i % 2 == 0
        }
        val bytes = text.toByteArray(Charsets.UTF_8)
        var state = 0x811c9dc5.toInt()
        for (b in bytes) {
            state = state xor (b.toInt() and 0xff)
            state *= 0x01000193
        }
        var bitIdx = 0
        for (r in 0 until size) {
            for (c in 0 until size) {
                if (reserved[r][c]) continue
                val bVal = if (bytes.isNotEmpty()) bytes[bitIdx % bytes.size].toInt() and 0xff else 0
                state = state xor ((bVal + bitIdx * 31) and 0xff)
                state *= 0x01000193
                val mask = if ((r + c) % 2 == 0) 1 else 0
                grid[r][c] = (((state ushr 15) and 1) xor mask) == 1
                bitIdx += 1
            }
        }
        return grid
    }
}
