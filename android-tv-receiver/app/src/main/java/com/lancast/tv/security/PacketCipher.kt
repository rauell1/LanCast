package com.lancast.tv.security

import java.nio.ByteBuffer
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * AES-256-GCM for one direction of a LanCast session. The nonce is a 4-byte prefix from the
 * handshake plus an 8-byte big-endian packet counter, so packets must be opened in send order;
 * a replayed, dropped or reordered packet fails authentication. Not thread-safe: callers hold a lock.
 */
class PacketCipher(key: ByteArray, private val noncePrefix: ByteArray) {
    private val keySpec = SecretKeySpec(key, "AES")
    private val cipher: Cipher = Cipher.getInstance("AES/GCM/NoPadding")
    private var counter = 0L

    init {
        require(key.size == 32 && noncePrefix.size == 4) { "Invalid packet cipher parameters" }
    }

    /** Encrypts [plaintext]; [header] must already declare the sealed length (plaintext + 16). */
    fun seal(header: ByteArray, plaintext: ByteArray): ByteArray {
        cipher.init(Cipher.ENCRYPT_MODE, keySpec, GCMParameterSpec(TAG_BITS, nextNonce()))
        cipher.updateAAD(header)
        return cipher.doFinal(plaintext)
    }

    fun open(header: ByteArray, sealed: ByteArray): ByteArray {
        if (sealed.size < TAG_BYTES) throw SecurityException("Encrypted packet is truncated")
        cipher.init(Cipher.DECRYPT_MODE, keySpec, GCMParameterSpec(TAG_BITS, nextNonce()))
        cipher.updateAAD(header)
        return try { cipher.doFinal(sealed) } catch (e: AEADBadTagException) {
            throw SecurityException("Encrypted packet failed authentication")
        } catch (e: javax.crypto.BadPaddingException) {
            throw SecurityException("Encrypted packet failed authentication")
        }
    }

    private fun nextNonce(): ByteArray {
        val nonce = ByteBuffer.allocate(12).put(noncePrefix).putLong(counter).array()
        counter += 1
        return nonce
    }

    companion object {
        const val TAG_BYTES = 16
        private const val TAG_BITS = 128
    }
}
