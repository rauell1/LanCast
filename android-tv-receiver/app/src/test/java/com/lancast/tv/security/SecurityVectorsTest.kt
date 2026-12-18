package com.lancast.tv.security

import com.lancast.tv.server.CastProtocol
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.math.BigInteger

/** Checks the Kotlin implementation against vectors produced by the Windows sender's TypeScript code. */
class SecurityVectorsTest {
    private val vectors: JSONObject by lazy {
        val file = listOf("../../protocol/test-vectors-v2.json", "../protocol/test-vectors-v2.json", "protocol/test-vectors-v2.json")
            .map(::File).firstOrNull { it.isFile } ?: error("protocol/test-vectors-v2.json not found from ${File(".").absolutePath}")
        JSONObject(file.readText())
    }

    private fun hex(name: String) = Hex.decode(vectors.getString(name))

    @Test fun passwordScalarsMatch() {
        assertEquals(vectors.getString("pinScalar"), Spake2.passwordScalar(Spake2.AuthMode.PIN, "0427".toByteArray()).toString(16).padStart(64, '0'))
        assertEquals(vectors.getString("tokenScalar"), Spake2.passwordScalar(Spake2.AuthMode.TOKEN, hex("tokenHex")).toString(16).padStart(64, '0'))
    }

    @Test fun spake2ExchangeMatchesTypeScript() {
        val pin = vectors.getString("pin").toByteArray()
        val sender = Spake2.Party(Spake2.Role.SENDER, Spake2.AuthMode.PIN, pin, BigInteger(vectors.getString("senderScalar"), 16))
        val receiver = Spake2.Party(Spake2.Role.RECEIVER, Spake2.AuthMode.PIN, pin, BigInteger(vectors.getString("receiverScalar"), 16))
        assertEquals(vectors.getString("senderShare"), Hex.encode(sender.publicShare))
        assertEquals(vectors.getString("receiverShare"), Hex.encode(receiver.publicShare))
        val result = receiver.finish(sender.publicShare, vectors.getString("senderId"), vectors.getString("receiverId"))
        assertEquals(vectors.getString("confirmSender"), Hex.encode(result.confirmSender))
        assertEquals(vectors.getString("confirmReceiver"), Hex.encode(result.confirmReceiver))
        assertEquals(vectors.getString("senderToReceiverKey"), Hex.encode(result.keys.senderToReceiverKey))
        assertEquals(vectors.getString("receiverToSenderKey"), Hex.encode(result.keys.receiverToSenderKey))
        assertEquals(vectors.getString("senderToReceiverNonce"), Hex.encode(result.keys.senderToReceiverNonce))
        assertEquals(vectors.getString("receiverToSenderNonce"), Hex.encode(result.keys.receiverToSenderNonce))
    }

    @Test fun firstSealedPacketMatchesAndOpens() {
        val wire = hex("firstSealedVideoPacket")
        val header = wire.copyOfRange(0, CastProtocol.HEADER_SIZE)
        val body = wire.copyOfRange(CastProtocol.HEADER_SIZE, wire.size)
        val opened = PacketCipher(hex("senderToReceiverKey"), hex("senderToReceiverNonce")).open(header, body)
        assertEquals("LanCast frame", String(opened, Charsets.UTF_8))
        val resealed = PacketCipher(hex("senderToReceiverKey"), hex("senderToReceiverNonce"))
            .seal(CastProtocol.header(CastProtocol.Type.VIDEO, 1, 42, opened.size + PacketCipher.TAG_BYTES, CastProtocol.COMPAT_VERSION), opened)
        assertArrayEquals(body, resealed)
    }

    @Test fun wrongPinGivesDifferentConfirmation() {
        val sender = Spake2.Party(Spake2.Role.SENDER, Spake2.AuthMode.PIN, "1111".toByteArray())
        val receiver = Spake2.Party(Spake2.Role.RECEIVER, Spake2.AuthMode.PIN, "2222".toByteArray())
        val a = sender.finish(receiver.publicShare, "sender-0001", "receiver-0001")
        val b = receiver.finish(sender.publicShare, "sender-0001", "receiver-0001")
        assertFalse(Spake2.constantTimeEquals(a.confirmSender, b.confirmSender))
        assertNotEquals(Hex.encode(a.keys.senderToReceiverKey), Hex.encode(b.keys.senderToReceiverKey))
    }

    @Test fun tamperedOrReplayedPacketsAreRejected() {
        val key = ByteArray(32) { 7 }
        val prefix = byteArrayOf(1, 2, 3, 4)
        val header = CastProtocol.header(CastProtocol.Type.AUDIO, 0, 5, 3 + PacketCipher.TAG_BYTES)
        val sealed = PacketCipher(key, prefix).seal(header, byteArrayOf(9, 9, 9))
        val opener = PacketCipher(key, prefix)
        opener.open(header, sealed)
        try { opener.open(header, sealed); fail("replay accepted") } catch (_: SecurityException) { }
        val tampered = header.copyOf().also { it[6] = 1 }
        try {
            PacketCipher(key, prefix).open(tampered, sealed)
            fail("tampered header accepted")
        } catch (e: SecurityException) {
            assertTrue("keeps the cipher failure as its cause", e.cause is javax.crypto.BadPaddingException)
        }
    }

    @Test fun invalidSharesAreRejected() {
        val party = Spake2.Party(Spake2.Role.RECEIVER, Spake2.AuthMode.PIN, "0427".toByteArray())
        try { party.finish(ByteArray(65), "sender-0001", "receiver-0001"); fail("zero share accepted") } catch (_: SecurityException) { }
    }

    @Test fun malformedSharesAreSecurityErrors() {
        try { Spake2.decodePoint(ByteArray(0)); fail("empty share accepted") } catch (_: SecurityException) { }
        val badPrefix = ByteArray(65).also { it[0] = 0x07 }
        try {
            Spake2.decodePoint(badPrefix)
            fail("bad encoding accepted")
        } catch (e: SecurityException) {
            assertTrue("keeps the decoding failure as its cause", e.cause is IllegalArgumentException)
        }
    }
}
