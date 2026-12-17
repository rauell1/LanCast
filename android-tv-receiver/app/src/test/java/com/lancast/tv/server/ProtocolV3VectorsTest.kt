package com.lancast.tv.server

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer

class ProtocolV3VectorsTest {
    private fun loadVectors(): JSONObject {
        val candidates = listOf(
            File("../protocol/test-vectors-v3.json"),
            File("../../protocol/test-vectors-v3.json"),
            File("protocol/test-vectors-v3.json")
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate protocol/test-vectors-v3.json")
        return JSONObject(file.readText(Charsets.UTF_8))
    }

    private fun hexToBytes(hex: String): ByteArray {
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            out[i] = hex.substring(i * 2, i * 2 + 2).toInt(16).toByte()
        }
        return out
    }

    @Test
    fun udpShardVectorMatchesAndroidHeaderLayout() {
        val v = loadVectors().getJSONObject("udpShard")
        val raw = hexToBytes(v.getString("encodedHex"))
        val buf = ByteBuffer.wrap(raw)
        assertEquals(0x4C435533, buf.int)
        assertEquals(v.getInt("seq"), buf.int)
        assertEquals(v.getInt("frameId"), buf.int)
        assertEquals(v.getInt("shardIndex"), buf.short.toInt() and 0xffff)
        assertEquals(v.getInt("shardCount"), buf.short.toInt() and 0xffff)
        assertEquals(v.getInt("fecBlockId"), buf.short.toInt() and 0xffff)
        assertEquals(v.getInt("fecBlockSize"), buf.get().toInt() and 0xff)
        assertEquals(v.getInt("flags"), buf.get().toInt() and 0xff)
        assertEquals(v.getLong("timestampUs"), buf.long)
        val payload = ByteArray(raw.size - 28)
        buf.get(payload)
        assertTrue(payload.contentEquals(hexToBytes(v.getString("payloadHex"))))
    }

    @Test
    fun qrMatrixMatchesTypeScriptSenderExactly() {
        val q = loadVectors().getJSONObject("qrPairing")
        val uri = q.getString("uri")
        val matrix = WakeCecController.generateQrMatrix(uri)
        assertEquals(q.getInt("matrixSize"), matrix.size)
        val row0 = matrix[0].joinToString("") { if (it) "1" else "0" }
        val row12 = matrix[12].joinToString("") { if (it) "1" else "0" }
        assertEquals(q.getString("matrixRow0"), row0)
        assertEquals(q.getString("matrixRow12"), row12)
    }

    @Test
    fun castProtocolV3MessageTypesAreUnique() {
        val types = setOf(
            CastProtocol.Type.UDP_NEGOTIATE,
            CastProtocol.Type.UDP_NACK,
            CastProtocol.Type.HID_INPUT,
            CastProtocol.Type.CEC_WAKE,
            CastProtocol.Type.CLIPBOARD_SYNC,
            CastProtocol.Type.MEDIA_DROP
        )
        assertEquals(6, types.size)
    }
}
