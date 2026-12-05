package com.lancast.tv.server

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException

class CastProtocolTest {
    @Test fun packetHeaderAndPayloadRoundTrip() {
        val payload = byteArrayOf(1, 2, 3, 4)
        val output = ByteArrayOutputStream()
        CastProtocol.write(DataOutputStream(output), CastProtocol.Packet(CastProtocol.Type.VIDEO, CastProtocol.FLAG_KEY_FRAME, 42L, payload))
        val packet = CastProtocol.read(DataInputStream(ByteArrayInputStream(output.toByteArray())))!!
        assertEquals(CastProtocol.Type.VIDEO, packet.type)
        assertEquals(CastProtocol.FLAG_KEY_FRAME, packet.flags)
        assertEquals(42L, packet.timestampUs)
        assertArrayEquals(payload, packet.payload)
    }

    @Test(expected = IOException::class)
    fun rejectsTimestampsOutsideSignedMonotonicRange() {
        val output = ByteArrayOutputStream()
        DataOutputStream(output).apply {
            writeInt(0x4C435354)
            writeByte(CastProtocol.VERSION)
            writeByte(CastProtocol.Type.PING)
            writeShort(0)
            writeLong(-1L)
            writeInt(0)
        }
        CastProtocol.read(DataInputStream(ByteArrayInputStream(output.toByteArray())))
    }

    @Test(expected = CastProtocol.LegacyProtocolException::class)
    fun recognisesProtocolOneSenders() {
        val output = ByteArrayOutputStream()
        CastProtocol.write(DataOutputStream(output), CastProtocol.Packet(CastProtocol.Type.HELLO, 0, 0, ByteArray(0)), CastProtocol.LEGACY_VERSION)
        CastProtocol.read(DataInputStream(ByteArrayInputStream(output.toByteArray())))
    }

    @Test fun readKeepsTheExactHeaderForDecryption() {
        val output = ByteArrayOutputStream()
        CastProtocol.write(DataOutputStream(output), CastProtocol.Packet(CastProtocol.Type.CONTROL, 0, 7L, byteArrayOf(1)))
        val bytes = output.toByteArray()
        val packet = CastProtocol.read(DataInputStream(ByteArrayInputStream(bytes)))!!
        assertArrayEquals(bytes.copyOfRange(0, CastProtocol.HEADER_SIZE), packet.header)
    }
}
