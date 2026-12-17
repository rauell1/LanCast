package com.lancast.tv.server

import com.lancast.tv.security.PacketCipher
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.IOException
import java.nio.ByteBuffer

/**
 * Versioned LAN protocol (see PROTOCOL.md). Header integers are big-endian; PCM samples are little-endian.
 * After the SPAKE2 handshake every payload is AES-256-GCM sealed with the 20-byte header as additional data.
 */
object CastProtocol {
    const val VERSION = 3
    const val COMPAT_VERSION = 2
    const val LEGACY_VERSION = 1
    const val HEADER_SIZE = 20
    const val MAX_PAYLOAD = 8 * 1024 * 1024
    const val FLAG_KEY_FRAME = 1
    const val FLAG_WINDOWS_ORIGIN_PING = 1
    const val FLAG_HDR10 = 1 shl 1
    private const val MAGIC = 0x4C435354 // LCST

    object Type {
        const val HELLO = 1
        const val ACCEPT = 2
        const val REJECT = 3
        const val CONFIG = 4
        const val VIDEO = 5
        const val AUDIO = 6
        const val PING = 7
        const val PONG = 8
        const val DISCONNECT = 9
        const val ERROR = 10
        const val PAIR_INFO = 11
        const val PAKE = 12
        const val PAKE_REPLY = 13
        const val CONFIRM = 14
        const val CONTROL = 15
        const val STATS = 16
        const val VIDEO_FRAGMENT = 17
        const val UDP_NEGOTIATE = 18
        const val UDP_NACK = 19
        const val HID_INPUT = 20
        const val CEC_WAKE = 21
        const val CLIPBOARD_SYNC = 22
        const val MEDIA_DROP = 23
    }

    /** A packet as read from the wire; [header] holds the exact header bytes for authenticated decryption. */
    class Packet(val type: Int, val flags: Int, val timestampUs: Long, val payload: ByteArray, val header: ByteArray = ByteArray(0))

    /** Thrown when a peer speaks protocol 1, so the TV can answer in a format that peer understands. */
    class LegacyProtocolException : IOException("The Windows sender uses LanCast protocol 1. Update LanCast for Windows to 1.1.0 or newer.")

    @Throws(IOException::class)
    fun read(input: DataInputStream): Packet? {
        val header = ByteArray(HEADER_SIZE)
        try {
            input.readFully(header, 0, 4)
        } catch (_: EOFException) {
            return null
        }
        input.readFully(header, 4, HEADER_SIZE - 4)
        val buffer = ByteBuffer.wrap(header)
        if (buffer.int != MAGIC) throw IOException("Invalid LanCast packet magic")
        val version = buffer.get().toInt() and 0xff
        if (version == LEGACY_VERSION) throw LegacyProtocolException()
        if (version != COMPAT_VERSION && version != VERSION) throw IOException("Unsupported LanCast protocol version: $version")
        val type = buffer.get().toInt() and 0xff
        val flags = buffer.short.toInt() and 0xffff
        val timestamp = buffer.long
        if (timestamp < 0L) throw IOException("Invalid packet timestamp")
        val length = buffer.int
        if (length < 0 || length > MAX_PAYLOAD) throw IOException("Invalid packet length: $length")
        val payload = ByteArray(length)
        input.readFully(payload)
        return Packet(type, flags, timestamp, payload, header)
    }

    fun header(type: Int, flags: Int, timestampUs: Long, payloadLength: Int, version: Int = VERSION): ByteArray {
        require(type in 0..255) { "Packet type is out of range" }
        require(flags in 0..0xffff) { "Packet flags are out of range" }
        require(timestampUs >= 0L) { "Packet timestamp must be non-negative" }
        require(payloadLength in 0..MAX_PAYLOAD) { "Packet payload exceeds protocol limit" }
        return ByteBuffer.allocate(HEADER_SIZE)
            .putInt(MAGIC)
            .put(version.toByte())
            .put(type.toByte())
            .putShort(flags.toShort())
            .putLong(timestampUs)
            .putInt(payloadLength)
            .array()
    }

    /** Writes a cleartext packet. Used only for the handshake and for REJECT. */
    @Throws(IOException::class)
    fun write(output: DataOutputStream, packet: Packet, version: Int = VERSION) {
        output.write(header(packet.type, packet.flags, packet.timestampUs, packet.payload.size, version))
        output.write(packet.payload)
        output.flush()
    }

    /** Seals and writes a packet. Callers serialize access so the cipher counter matches the wire order. */
    @Throws(IOException::class)
    fun writeSealed(output: DataOutputStream, cipher: PacketCipher, type: Int, flags: Int, timestampUs: Long, plaintext: ByteArray) {
        val header = header(type, flags, timestampUs, plaintext.size + PacketCipher.TAG_BYTES)
        val sealed = cipher.seal(header, plaintext)
        output.write(header)
        output.write(sealed)
        output.flush()
    }
}
