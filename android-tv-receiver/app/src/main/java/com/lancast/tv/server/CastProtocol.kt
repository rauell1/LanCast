package com.lancast.tv.server

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.IOException

/** Versioned LAN protocol. All header integers are big-endian; PCM payload samples are little-endian. */
object CastProtocol {
    const val VERSION = 1
    const val HEADER_SIZE = 20
    const val MAX_PAYLOAD = 8 * 1024 * 1024
    const val FLAG_KEY_FRAME = 1
    const val FLAG_WINDOWS_ORIGIN_PING = 1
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
    }

    data class Packet(val type: Int, val flags: Int, val timestampUs: Long, val payload: ByteArray)

    @Throws(IOException::class)
    fun read(input: DataInputStream): Packet? {
        val magic = try {
            input.readInt()
        } catch (_: EOFException) {
            return null
        }
        if (magic != MAGIC) throw IOException("Invalid LanCast packet magic")
        val version = input.readUnsignedByte()
        if (version != VERSION) throw IOException("Unsupported LanCast protocol version: $version")
        val type = input.readUnsignedByte()
        val flags = input.readUnsignedShort()
        val timestamp = input.readLong()
        if (timestamp < 0L) throw IOException("Invalid packet timestamp")
        val length = input.readInt()
        if (length < 0 || length > MAX_PAYLOAD) throw IOException("Invalid packet length: $length")
        val payload = ByteArray(length)
        input.readFully(payload)
        return Packet(type, flags, timestamp, payload)
    }

    @Throws(IOException::class)
    fun write(output: DataOutputStream, packet: Packet) {
        require(packet.type in 0..255) { "Packet type is out of range" }
        require(packet.flags in 0..0xffff) { "Packet flags are out of range" }
        require(packet.timestampUs >= 0L) { "Packet timestamp must be non-negative" }
        require(packet.payload.size <= MAX_PAYLOAD) { "Packet payload exceeds protocol limit" }
        output.writeInt(MAGIC)
        output.writeByte(VERSION)
        output.writeByte(packet.type)
        output.writeShort(packet.flags)
        output.writeLong(packet.timestampUs)
        output.writeInt(packet.payload.size)
        output.write(packet.payload)
        output.flush()
    }
}
