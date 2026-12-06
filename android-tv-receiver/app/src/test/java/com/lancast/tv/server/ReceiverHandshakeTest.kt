package com.lancast.tv.server

import com.lancast.tv.security.Hex
import com.lancast.tv.security.InMemoryTrustedSenderStore
import com.lancast.tv.security.PacketCipher
import com.lancast.tv.security.Spake2
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Drives the TV handshake with a Kotlin stand-in for the Windows sender over in-memory pipes. */
class ReceiverHandshakeTest {
    private class Link {
        private val toTv = PipedOutputStream()
        private val fromTv = PipedInputStream(1 shl 16)
        val tvInput = DataInputStream(PipedInputStream(toTv, 1 shl 16))
        val tvOutput = DataOutputStream(PipedOutputStream(fromTv))
        val senderOutput = DataOutputStream(toTv)
        val senderInput = DataInputStream(fromTv)
    }

    private fun send(link: Link, type: Int, json: JSONObject) =
        CastProtocol.write(link.senderOutput, CastProtocol.Packet(type, 0, 0, json.toString().toByteArray()))

    private fun receive(link: Link): CastProtocol.Packet = CastProtocol.read(link.senderInput)!!

    /** Runs the sender side; returns the ACCEPT JSON or the REJECT reason. */
    private fun sender(link: Link, senderId: String, mode: Spake2.AuthMode, password: ByteArray, remember: Boolean): Pair<JSONObject?, String?> {
        send(link, CastProtocol.Type.HELLO, JSONObject().put("protocol", 2).put("senderId", senderId).put("senderName", "Test PC"))
        val info = receive(link)
        assertEquals(CastProtocol.Type.PAIR_INFO, info.type)
        val party = Spake2.Party(Spake2.Role.SENDER, mode, password)
        send(link, CastProtocol.Type.PAKE, JSONObject().put("auth", mode.wire).put("share", Hex.encode(party.publicShare)).put("remember", remember))
        val reply = receive(link)
        if (reply.type == CastProtocol.Type.REJECT) return null to String(reply.payload)
        val result = party.finish(Hex.decode(JSONObject(String(reply.payload)).getString("share")), senderId, "receiver-test-0001")
        send(link, CastProtocol.Type.CONFIRM, JSONObject().put("confirm", Hex.encode(result.confirmSender)))
        val accept = receive(link)
        if (accept.type == CastProtocol.Type.REJECT) return null to String(accept.payload)
        val opened = PacketCipher(result.keys.receiverToSenderKey, result.keys.receiverToSenderNonce).open(accept.header, accept.payload)
        val json = JSONObject(String(opened))
        assertTrue(Spake2.constantTimeEquals(Hex.decode(json.getString("confirm")), result.confirmReceiver))
        return json to null
    }

    private fun runBoth(handshake: ReceiverHandshake, senderBlock: (Link) -> Pair<JSONObject?, String?>): Pair<Pair<JSONObject?, String?>, Result<ReceiverHandshake.Session>> {
        val link = Link()
        val pool = Executors.newSingleThreadExecutor()
        val tv = pool.submit<Result<ReceiverHandshake.Session>> { runCatching { handshake.run(link.tvInput, link.tvOutput) } }
        val senderResult = senderBlock(link)
        val tvResult = tv.get(5, TimeUnit.SECONDS)
        pool.shutdownNow()
        return senderResult to tvResult
    }

    @Test fun pinPairingIssuesTrustTokenThatWorksNextTime() {
        val pins = PairingPinManager()
        val store = InMemoryTrustedSenderStore()
        val handshake = ReceiverHandshake(pins, store, "receiver-test-0001", "Test TV", listOf("h264"))
        val (first, tvFirst) = runBoth(handshake) { sender(it, "sender-test-0001", Spake2.AuthMode.PIN, pins.currentPin.toByteArray(), true) }
        val token = Hex.decode(first.first!!.getString("trustToken"))
        assertTrue(tvFirst.getOrThrow().trusted)
        assertTrue(store.has("sender-test-0001"))

        val (second, tvSecond) = runBoth(handshake) { sender(it, "sender-test-0001", Spake2.AuthMode.TOKEN, token, true) }
        assertTrue(second.first != null && !second.first!!.has("trustToken"))
        assertTrue(tvSecond.getOrThrow().trusted)
    }

    @Test fun wrongPinIsRejectedAndCounted() {
        val pins = PairingPinManager()
        val wrong = if (pins.currentPin == "0000") "1111" else "0000"
        val handshake = ReceiverHandshake(pins, InMemoryTrustedSenderStore(), "receiver-test-0001", "Test TV", listOf("h264"))
        repeat(5) {
            val (result, tv) = runBoth(handshake) { sender(it, "sender-test-0002", Spake2.AuthMode.PIN, wrong.toByteArray(), false) }
            assertTrue(result.second!!.contains("PIN"))
            assertTrue(tv.exceptionOrNull() is ReceiverHandshake.Rejected)
        }
        assertTrue(pins.isLocked())
    }

    @Test fun unknownTokenIsRejected() {
        val handshake = ReceiverHandshake(PairingPinManager(), InMemoryTrustedSenderStore(), "receiver-test-0001", "Test TV", listOf("h264"))
        val (result, _) = runBoth(handshake) { sender(it, "sender-test-0003", Spake2.AuthMode.TOKEN, ByteArray(32), false) }
        assertTrue(result.second!!.contains("does not trust"))
    }

    @Test fun opusHeadIsValidRfc7845Header() {
        val head = com.lancast.tv.decoder.AudioStreamPlayer.buildOpusHead()
        assertEquals(19, head.size)
        assertEquals("OpusHead", String(head, 0, 8, Charsets.US_ASCII))
        assertEquals(1, head[8].toInt())
        assertEquals(2, head[9].toInt())
    }
}
