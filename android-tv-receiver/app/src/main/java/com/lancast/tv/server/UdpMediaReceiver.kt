package com.lancast.tv.server

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Protocol v3 encrypted UDP media receiver with XOR-FEC single-shard loss recovery
 * and selective NACK reporting for multi-shard losses.
 */
class UdpMediaReceiver(
    private val key: ByteArray,
    noncePrefix: ByteArray,
    private val onVideo: (ByteArray, Long, Boolean) -> Unit,
    private val onAudio: (ByteArray, Long) -> Unit,
    private val onNack: (List<Int>) -> Unit = {},
    private val onProbe: () -> Unit = {}
) {
    private val udpPrefix = ByteArray(4) { i -> (noncePrefix[i].toInt() xor 0x55).toByte() }
    private val keySpec = SecretKeySpec(key, "AES")
    private val running = AtomicBoolean(false)
    @Volatile private var socket: DatagramSocket? = null
    private var thread: Thread? = null

    private data class ParityBlock(val startIndex: Int, val blockSize: Int, val payload: ByteArray)
    private class PendingFrame(
        val shardCount: Int,
        val isAudio: Boolean,
        val isKey: Boolean,
        val timestampUs: Long
    ) {
        val data = HashMap<Int, ByteArray>()
        val parity = HashMap<Int, ParityBlock>()
    }

    private val pending = LinkedHashMap<Int, PendingFrame>()
    private val completedFrames = LinkedHashSet<Int>()
    private val seenSeqs = HashSet<Int>()
    private var highestSeq = -1
    var boundPort: Int = 0
        private set

    fun start(preferredPort: Int = 8990): Int {
        if (!running.compareAndSet(false, true)) return boundPort
        val sock = try { DatagramSocket(preferredPort) } catch (_: Exception) { DatagramSocket(0) }
        try { sock.receiveBufferSize = 2 * 1024 * 1024 } catch (_: Exception) { }
        socket = sock
        boundPort = sock.localPort
        thread = Thread({ receiveLoop(sock) }, "LanCast-UDP-Media").apply {
            isDaemon = true
            start()
        }
        return boundPort
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        try { socket?.close() } catch (_: Exception) { }
        socket = null
        thread?.interrupt()
        thread = null
        pending.clear()
        completedFrames.clear()
        seenSeqs.clear()
    }

    private fun receiveLoop(sock: DatagramSocket) {
        val buf = ByteArray(2048)
        val packet = DatagramPacket(buf, buf.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        while (running.get()) {
            try {
                sock.receive(packet)
                if (packet.length < HEADER_SIZE + TAG_BYTES) continue
                val aad = buf.copyOfRange(0, HEADER_SIZE)
                val header = ByteBuffer.wrap(aad)
                if (header.int != UDP_MAGIC) continue
                val seq = header.int
                val frameId = header.int
                val shardIndex = header.short.toInt() and 0xffff
                val shardCount = header.short.toInt() and 0xffff
                val fecBlockId = header.short.toInt() and 0xffff
                val fecBlockSize = header.get().toInt() and 0xff
                val flags = header.get().toInt() and 0xff
                val timestampUs = header.long

                val nonce = ByteArray(12)
                System.arraycopy(udpPrefix, 0, nonce, 0, 4)
                ByteBuffer.wrap(nonce, 4, 8).putLong(seq.toLong() and 0xffffffffL)
                cipher.init(Cipher.DECRYPT_MODE, keySpec, GCMParameterSpec(128, nonce))
                cipher.updateAAD(aad)
                val plain = cipher.doFinal(buf, HEADER_SIZE, packet.length - HEADER_SIZE)

                if ((flags and FLAG_PROBE) != 0) {
                    onProbe()
                    continue
                }
                ingestShard(seq, frameId, shardIndex, shardCount, fecBlockId, fecBlockSize, flags, timestampUs, plain)
            } catch (_: Exception) {
                if (!running.get()) break
            }
        }
    }

    private fun ingestShard(
        seq: Int,
        frameId: Int,
        shardIndex: Int,
        shardCount: Int,
        fecBlockId: Int,
        fecBlockSize: Int,
        flags: Int,
        timestampUs: Long,
        payload: ByteArray
    ) {
        if (shardCount !in 1..4096 || shardIndex !in 0 until shardCount) return
        seenSeqs.add(seq)
        if (seq > highestSeq) highestSeq = seq
        if (seenSeqs.size > 4096) {
            seenSeqs.removeAll { it < highestSeq - 2048 }
        }
        if (completedFrames.contains(frameId)) return
        val frame = pending.getOrPut(frameId) {
            if (pending.size >= 24) {
                val evictKey = pending.entries.firstOrNull { !it.value.isKey }?.key ?: pending.keys.first()
                pending.remove(evictKey)
            }
            PendingFrame(shardCount, (flags and FLAG_AUDIO) != 0, (flags and FLAG_KEY_FRAME) != 0, timestampUs)
        }
        if ((flags and FLAG_FEC_PARITY) != 0) {
            frame.parity[fecBlockId] = ParityBlock(shardIndex, fecBlockSize, payload)
        } else {
            frame.data[shardIndex] = payload
        }
        for (block in frame.parity.values) {
            var missingIdx = -1
            var missingCount = 0
            val present = ArrayList<ByteArray>(block.blockSize)
            for (i in 0 until block.blockSize) {
                val idx = block.startIndex + i
                val part = frame.data[idx]
                if (part != null) present.add(part)
                else {
                    missingIdx = idx
                    missingCount += 1
                }
            }
            if (missingCount == 1 && missingIdx >= 0 && block.payload.size >= 2) {
                var lenXor = ((block.payload[0].toInt() and 0xff) shl 8) or (block.payload[1].toInt() and 0xff)
                val recovered = block.payload.copyOfRange(2, block.payload.size)
                for (p in present) {
                    lenXor = lenXor xor (p.size and 0xffff)
                    for (j in p.indices) if (j < recovered.size) recovered[j] = (recovered[j].toInt() xor p[j].toInt()).toByte()
                }
                if (lenXor in 0..recovered.size) {
                    frame.data[missingIdx] = recovered.copyOf(lenXor)
                }
            }
        }
        if (frame.data.size == frame.shardCount) {
            var total = 0
            for (i in 0 until frame.shardCount) total += frame.data[i]?.size ?: return
            val assembled = ByteArray(total)
            var offset = 0
            for (i in 0 until frame.shardCount) {
                val part = frame.data[i]!!
                System.arraycopy(part, 0, assembled, offset, part.size)
                offset += part.size
            }
            pending.remove(frameId)
            completedFrames.add(frameId)
            if (completedFrames.size > 128) completedFrames.remove(completedFrames.first())
            if (frame.isAudio) onAudio(assembled, frame.timestampUs)
            else onVideo(assembled, frame.timestampUs, frame.isKey)
        } else if (highestSeq > 4) {
            val missing = (maxOf(0, highestSeq - 16) until highestSeq).filter { !seenSeqs.contains(it) }
            if (missing.size >= 2) onNack(missing.take(16))
        }
    }

    companion object {
        private const val UDP_MAGIC = 0x4C435533
        private const val HEADER_SIZE = 28
        private const val TAG_BYTES = 16
        private const val FLAG_KEY_FRAME = 1
        private const val FLAG_AUDIO = 2
        private const val FLAG_FEC_PARITY = 4
        private const val FLAG_PROBE = 8
    }
}
