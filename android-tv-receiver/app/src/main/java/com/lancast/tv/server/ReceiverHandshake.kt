package com.lancast.tv.server

import com.lancast.tv.security.Hex
import com.lancast.tv.security.PacketCipher
import com.lancast.tv.security.Spake2
import com.lancast.tv.security.TrustedSenderStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException

/**
 * The TV side of the protocol-2 pairing exchange:
 *
 * HELLO (sender id) -> PAIR_INFO (TV id, trusted?, codecs) -> PAKE (SPAKE2 share) -> PAKE_REPLY (share)
 * -> CONFIRM (sender MAC) -> sealed ACCEPT (TV MAC, optional trust token).
 *
 * The TV checks the sender's MAC before revealing its own, so a wrong PIN costs the caller one
 * attempt against the PIN lockout without leaking anything that could be checked offline.
 */
class ReceiverHandshake(
    private val pinManager: PairingPinManager,
    private val trustStore: TrustedSenderStore,
    private val receiverId: String,
    private val receiverName: String,
    private val codecs: List<String>,
    private val audioCodecs: List<String> = listOf("pcm_s16le")
) {
    class Session(
        val senderId: String,
        val senderName: String,
        val trusted: Boolean,
        val inbound: PacketCipher,
        val outbound: PacketCipher,
        val protocolVersion: Int = CastProtocol.VERSION,
        val senderToReceiverKey: ByteArray = ByteArray(0),
        val senderToReceiverNonce: ByteArray = ByteArray(0)
    )

    /** Thrown after a REJECT has been sent; the message is safe to show on screen. */
    class Rejected(message: String) : IOException(message)

    /** Thrown when a LAN discovery probe only wanted PAIR_INFO and disconnected cleanly. */
    class ProbeCompleted : IOException("Discovery probe completed")

    @Throws(IOException::class)
    fun run(input: DataInputStream, output: DataOutputStream): Session {
        val hello = expect(input, CastProtocol.Type.HELLO, output)
        val senderId = hello.optString("senderId")
        val requestedProtocol = hello.optInt("protocol")
        val validProtocol = requestedProtocol == CastProtocol.VERSION || requestedProtocol == CastProtocol.COMPAT_VERSION
        if (!validProtocol || !TrustedSenderStore.ID_PATTERN.matches(senderId)) {
            reject(output, "Invalid pairing request")
        }
        val senderName = hello.optString("senderName", "Windows PC").take(80).ifBlank { "Windows PC" }
        val knownToken = trustStore.token(senderId)
        val negotiatedVersion = minOf(requestedProtocol, CastProtocol.VERSION)
        writeJson(output, CastProtocol.Type.PAIR_INFO, JSONObject()
            .put("protocol", negotiatedVersion)
            .put("receiverId", receiverId)
            .put("receiverName", receiverName)
            .put("trusted", knownToken != null)
            .put("pinLocked", pinManager.isLocked())
            .put("codecs", JSONArray(codecs))
            .put("audioCodecs", JSONArray(audioCodecs))
            .put("features", JSONArray(listOf(
                "stats", "fragments", "udp-media", "fec", "input-hid", "gamepad",
                "hdr10", "surround-51", "surround-71", "cec-wake", "qr-pair", "clipboard", "media-drop"
            ))))
        if (senderId == "lancast-scan-00000001") throw ProbeCompleted()

        val pake = expect(input, CastProtocol.Type.PAKE, output)
        val mode = when (pake.optString("auth")) {
            "pin" -> Spake2.AuthMode.PIN
            "token" -> Spake2.AuthMode.TOKEN
            else -> reject(output, "Invalid pairing request")
        }
        val password = when (mode) {
            Spake2.AuthMode.TOKEN -> knownToken ?: reject(output, "This TV does not trust this PC. Pair again with the PIN.")
            Spake2.AuthMode.PIN -> {
                if (pinManager.isLocked()) reject(output, "PIN temporarily locked after too many attempts. Try again shortly.")
                pinManager.currentPin.toByteArray(Charsets.UTF_8)
            }
        }
        val share = pake.optString("share")
        if (share.length != 130) reject(output, "Invalid pairing request")
        val party = Spake2.Party(Spake2.Role.RECEIVER, mode, password)
        val result = try { party.finish(Hex.decode(share), senderId, receiverId) } catch (_: Exception) {
            reject(output, "Invalid pairing request")
        }
        writeJson(output, CastProtocol.Type.PAKE_REPLY, JSONObject().put("share", Hex.encode(party.publicShare)))

        val confirm = expect(input, CastProtocol.Type.CONFIRM, output)
        val mac = try { Hex.decode(confirm.optString("confirm")) } catch (_: Exception) { ByteArray(0) }
        if (!Spake2.constantTimeEquals(mac, result.confirmSender)) {
            if (mode == Spake2.AuthMode.PIN) {
                pinManager.recordFailure()
                reject(output, "PIN incorrect or temporarily locked")
            }
            reject(output, "This TV does not trust this PC. Pair again with the PIN.")
        }
        if (mode == Spake2.AuthMode.PIN) pinManager.recordSuccess()

        val inbound = PacketCipher(result.keys.senderToReceiverKey, result.keys.senderToReceiverNonce)
        val outbound = PacketCipher(result.keys.receiverToSenderKey, result.keys.receiverToSenderNonce)
        val accept = JSONObject().put("confirm", Hex.encode(result.confirmReceiver))
        val trusted = if (mode == Spake2.AuthMode.PIN && pake.optBoolean("remember", false)) {
            accept.put("trustToken", Hex.encode(trustStore.issue(senderId, senderName)))
            true
        } else mode == Spake2.AuthMode.TOKEN
        CastProtocol.writeSealed(output, outbound, CastProtocol.Type.ACCEPT, 0, 0, accept.toString().toByteArray(Charsets.UTF_8))
        return Session(
            senderId = senderId,
            senderName = senderName,
            trusted = trusted,
            inbound = inbound,
            outbound = outbound,
            protocolVersion = negotiatedVersion,
            senderToReceiverKey = result.keys.senderToReceiverKey.copyOf(),
            senderToReceiverNonce = result.keys.senderToReceiverNonce.copyOf()
        )
    }

    private fun expect(input: DataInputStream, type: Int, output: DataOutputStream): JSONObject {
        val packet = CastProtocol.read(input) ?: throw IOException("Sender closed the connection during pairing")
        if (packet.type != type || packet.flags != 0 || packet.payload.isEmpty() || packet.payload.size > MAX_HANDSHAKE_PACKET) {
            reject(output, "Invalid pairing request")
        }
        return try { JSONObject(String(packet.payload, Charsets.UTF_8)) } catch (_: Exception) { reject(output, "Invalid pairing request") }
    }

    private fun writeJson(output: DataOutputStream, type: Int, value: JSONObject) {
        CastProtocol.write(output, CastProtocol.Packet(type, 0, 0, value.toString().toByteArray(Charsets.UTF_8)))
    }

    private fun reject(output: DataOutputStream, reason: String): Nothing {
        try { CastProtocol.write(output, CastProtocol.Packet(CastProtocol.Type.REJECT, 0, 0, reason.toByteArray(Charsets.UTF_8))) } catch (_: IOException) { }
        throw Rejected(reason)
    }

    companion object {
        private const val MAX_HANDSHAKE_PACKET = 4 * 1024
    }
}
