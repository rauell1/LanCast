package com.lancast.tv.security

import org.bouncycastle.crypto.ec.CustomNamedCurves
import org.bouncycastle.math.ec.ECPoint
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * SPAKE2 (RFC 9382) over P-256 with SHA-256, HKDF and HMAC. Mirrors windows-sender/electron/secureChannel.ts;
 * both implementations are checked against protocol/test-vectors-v2.json.
 *
 * The sender is party A (blinds with M), the TV is party B (blinds with N). The password is the
 * four-digit PIN, or a 256-bit trust token the TV issued after an earlier PIN pairing.
 */
object Spake2 {
    private const val INVALID_SHARE = "Peer sent an invalid SPAKE2 share"

    const val CONTEXT = "LanCast-SPAKE2-P256-SHA256-v2"
    const val M_HEX = "02886e2f97ace46e55ba9dd7242579f2993b64e16ef3dcab95afd497333d8fa12f"
    const val N_HEX = "03d8bbd6c639c62937b04d997f38c3770719c629d7014d49a24b4f98baa1292b49"

    private val params = CustomNamedCurves.getByName("secp256r1")
    private val curve = params.curve
    private val generator: ECPoint = params.g
    val order: BigInteger = params.n
    private val mBytes = Hex.decode(M_HEX)
    private val nBytes = Hex.decode(N_HEX)
    private val pointM: ECPoint = curve.decodePoint(mBytes)
    private val pointN: ECPoint = curve.decodePoint(nBytes)
    private val random = SecureRandom()

    enum class Role { SENDER, RECEIVER }
    enum class AuthMode(val wire: String) { PIN("pin"), TOKEN("token") }

    class SessionKeys(
        val senderToReceiverKey: ByteArray,
        val receiverToSenderKey: ByteArray,
        val senderToReceiverNonce: ByteArray,
        val receiverToSenderNonce: ByteArray
    )

    class Result(val confirmSender: ByteArray, val confirmReceiver: ByteArray, val keys: SessionKeys)

    fun passwordScalar(mode: AuthMode, password: ByteArray): BigInteger {
        val digest = sha256(concat(CONTEXT.toByteArray(Charsets.UTF_8), byteArrayOf(0), mode.wire.toByteArray(Charsets.UTF_8), byteArrayOf(0), password))
        return BigInteger(1, digest).mod(order.subtract(BigInteger.ONE)).add(BigInteger.ONE)
    }

    fun randomScalar(): BigInteger {
        val bytes = ByteArray(48)
        random.nextBytes(bytes)
        return BigInteger(1, bytes).mod(order.subtract(BigInteger.ONE)).add(BigInteger.ONE)
    }

    class Party(val role: Role, mode: AuthMode, password: ByteArray, private val scalar: BigInteger = randomScalar()) {
        private val w = passwordScalar(mode, password)
        val publicShare: ByteArray

        init {
            require(scalar.signum() > 0 && scalar < order) { "Invalid SPAKE2 scalar" }
            val blind = if (role == Role.SENDER) pointM else pointN
            publicShare = generator.multiply(scalar).add(blind.multiply(w)).normalize().getEncoded(false)
        }

        fun finish(peerShare: ByteArray, senderId: String, receiverId: String): Result {
            val peer = decodePoint(peerShare)
            val unblind = if (role == Role.SENDER) pointN else pointM
            val shared = peer.subtract(unblind.multiply(w)).multiply(scalar).normalize()
            if (shared.isInfinity) throw SecurityException("SPAKE2 produced an invalid shared point")
            val shareA = if (role == Role.SENDER) publicShare else peerShare
            val shareB = if (role == Role.SENDER) peerShare else publicShare
            val transcript = ByteArrayOutputStream().apply {
                lengthPrefixed(senderId.toByteArray(Charsets.UTF_8))
                lengthPrefixed(receiverId.toByteArray(Charsets.UTF_8))
                lengthPrefixed(mBytes)
                lengthPrefixed(nBytes)
                lengthPrefixed(shareA)
                lengthPrefixed(shareB)
                lengthPrefixed(shared.getEncoded(false))
                lengthPrefixed(toFixedBytes(w, 32))
            }.toByteArray()
            val transcriptHash = sha256(transcript)
            val ke = transcriptHash.copyOfRange(0, 16)
            val ka = transcriptHash.copyOfRange(16, 32)
            val confirmationKeys = hkdf(ka, ByteArray(0), "ConfirmationKeys", 32)
            val material = hkdf(ke, transcriptHash, "LanCast v2 session keys", 72)
            return Result(
                confirmSender = hmac(confirmationKeys.copyOfRange(0, 16), transcript),
                confirmReceiver = hmac(confirmationKeys.copyOfRange(16, 32), transcript),
                keys = SessionKeys(
                    senderToReceiverKey = material.copyOfRange(0, 32),
                    receiverToSenderKey = material.copyOfRange(32, 64),
                    senderToReceiverNonce = material.copyOfRange(64, 68),
                    receiverToSenderNonce = material.copyOfRange(68, 72)
                )
            )
        }
    }

    fun decodePoint(bytes: ByteArray): ECPoint {
        val point = try {
            require(bytes.isNotEmpty()) { "empty share" }
            curve.decodePoint(bytes)
        } catch (e: IllegalArgumentException) {
            throw SecurityException(INVALID_SHARE, e)
        }
        if (point.isInfinity || !point.isValid) throw SecurityException(INVALID_SHARE)
        return point
    }

    /** RFC 5869 HKDF-SHA256. An empty salt means HashLen zero bytes, as the RFC specifies. */
    fun hkdf(ikm: ByteArray, salt: ByteArray, info: String, length: Int): ByteArray {
        val prk = hmac(if (salt.isEmpty()) ByteArray(32) else salt, ikm)
        val infoBytes = info.toByteArray(Charsets.UTF_8)
        val output = ByteArrayOutputStream()
        var previous = ByteArray(0)
        var counter = 1
        while (output.size() < length) {
            previous = hmac(prk, concat(previous, infoBytes, byteArrayOf(counter.toByte())))
            output.write(previous)
            counter += 1
        }
        return output.toByteArray().copyOf(length)
    }

    fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(if (key.isEmpty()) ByteArray(32) else key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    fun constantTimeEquals(left: ByteArray, right: ByteArray): Boolean = MessageDigest.isEqual(left, right)

    private fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    private fun ByteArrayOutputStream.lengthPrefixed(value: ByteArray) {
        write(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putLong(value.size.toLong()).array())
        write(value)
    }

    private fun toFixedBytes(value: BigInteger, length: Int): ByteArray {
        val raw = value.toByteArray()
        val trimmed = if (raw.size > length) raw.copyOfRange(raw.size - length, raw.size) else raw
        return ByteArray(length - trimmed.size) + trimmed
    }

    private fun concat(vararg parts: ByteArray): ByteArray {
        val output = ByteArrayOutputStream()
        parts.forEach { output.write(it) }
        return output.toByteArray()
    }
}

object Hex {
    fun encode(bytes: ByteArray): String = buildString(bytes.size * 2) {
        bytes.forEach { append(Character.forDigit((it.toInt() shr 4) and 0xf, 16)); append(Character.forDigit(it.toInt() and 0xf, 16)) }
    }

    fun decode(hex: String): ByteArray {
        require(hex.length % 2 == 0 && hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) { "Invalid hex value" }
        return ByteArray(hex.length / 2) { index -> hex.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
    }
}
