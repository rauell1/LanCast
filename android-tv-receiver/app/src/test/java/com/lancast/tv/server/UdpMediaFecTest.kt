package com.lancast.tv.server

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.nio.ByteBuffer
import java.util.Random
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Forward error correction, authentication and routing in the UDP media plane, using datagrams
 * built the same way as the sender's `packetizeFrameWithFec` (windows-sender/shared/udpFec.ts).
 */
class UdpMediaFecTest {
    private val key = ByteArray(32) { (it * 11 + 5).toByte() }
    private val noncePrefix = byteArrayOf(9, 8, 7, 6)
    private val udpPrefix = ByteArray(4) { (noncePrefix[it].toInt() xor 0x55).toByte() }
    private val sender = DatagramSocket()
    private val video = CopyOnWriteArrayList<Pair<ByteArray, Boolean>>()
    private val audio = CopyOnWriteArrayList<ByteArray>()
    private val receiver = UdpMediaReceiver(
        key = key,
        noncePrefix = noncePrefix,
        onVideo = { data, _, isKey -> video.add(data to isKey) },
        onAudio = { data, _ -> audio.add(data) },
        onNack = { /* Deliberately unanswered: these tests check repair without retransmission. */ }
    )
    private val port = receiver.start(0)

    @After fun tearDown() {
        receiver.stop()
        sender.close()
    }

    private data class Shard(val seq: Int, val frameId: Int, val index: Int, val count: Int, val blockId: Int, val blockSize: Int, val flags: Int, val payload: ByteArray)

    /** Kotlin port of the sender's packetizer: MTU shards, then one XOR parity shard per block. */
    private fun packetize(frameId: Int, startSeq: Int, payload: ByteArray, flags: Int, mtu: Int, group: Int): List<Shard> {
        val count = maxOf(1, (payload.size + mtu - 1) / mtu)
        var seq = startSeq
        val data = (0 until count).map { i ->
            val blockId = i / group
            val blockSize = minOf(group, count - blockId * group)
            Shard(seq++, frameId, i, count, blockId, blockSize, flags, payload.copyOfRange(i * mtu, minOf(payload.size, (i + 1) * mtu)))
        }
        val out = ArrayList<Shard>()
        for (b in 0 until (count + group - 1) / group) {
            val block = data.subList(b * group, minOf(count, (b + 1) * group))
            out.addAll(block)
            if (block.size >= 2) {
                val maxLen = block.maxOf { it.payload.size }
                val parity = ByteArray(2 + maxLen)
                var lenXor = 0
                for (s in block) {
                    lenXor = lenXor xor (s.payload.size and 0xffff)
                    for (j in s.payload.indices) parity[2 + j] = (parity[2 + j].toInt() xor s.payload[j].toInt()).toByte()
                }
                parity[0] = (lenXor shr 8).toByte()
                parity[1] = lenXor.toByte()
                out.add(Shard(seq++, frameId, b * group, count, b, block.size, flags or FLAG_FEC_PARITY, parity))
            }
        }
        return out
    }

    private fun seal(shard: Shard): ByteArray {
        val header = ByteBuffer.allocate(28)
            .putInt(0x4C435533).putInt(shard.seq).putInt(shard.frameId)
            .putShort(shard.index.toShort()).putShort(shard.count.toShort())
            .putShort(shard.blockId.toShort()).put(shard.blockSize.toByte()).put(shard.flags.toByte())
            .putLong(2_000_000L).array()
        val nonce = ByteArray(12)
        System.arraycopy(udpPrefix, 0, nonce, 0, 4)
        ByteBuffer.wrap(nonce, 4, 8).putLong(shard.seq.toLong())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(header)
        return header + cipher.doFinal(shard.payload)
    }

    private fun send(datagram: ByteArray) {
        sender.send(DatagramPacket(datagram, datagram.size, InetAddress.getLoopbackAddress(), port))
    }

    private fun waitUntil(timeoutMs: Long = 2_000L, condition: () -> Boolean): Boolean {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (System.nanoTime() < deadline) {
            if (condition()) return true
            Thread.sleep(5)
        }
        return condition()
    }

    private fun frame(size: Int, seed: Long) = ByteArray(size).also { Random(seed).nextBytes(it) }

    @Test
    fun oneLostShardPerBlockIsRebuiltFromParityWithoutRetransmission() {
        // 10 shards of 100 bytes and a short 37-byte tail, in blocks of 4: every block loses one shard.
        val payload = frame(1_037, 1)
        val shards = packetize(frameId = 1, startSeq = 1, payload = payload, flags = FLAG_KEY_FRAME, mtu = 100, group = 4)
        val lost = setOf(1, 6, 10) // one data shard in each of the three blocks, including the short tail
        shards.filterNot { it.flags and FLAG_FEC_PARITY == 0 && it.index in lost }.forEach { send(seal(it)) }

        assertTrue("frame was not rebuilt from parity", waitUntil { video.isNotEmpty() })
        assertArrayEquals(payload, video.single().first)
        assertTrue(video.single().second)
    }

    @Test
    fun twoLostShardsInOneBlockCannotBeGuessed() {
        val payload = frame(800, 2)
        val shards = packetize(frameId = 2, startSeq = 1, payload = payload, flags = 0, mtu = 100, group = 4)
        shards.filterNot { it.flags and FLAG_FEC_PARITY == 0 && it.index in setOf(0, 1) }.forEach { send(seal(it)) }

        Thread.sleep(300)
        assertTrue("a frame must never be delivered with guessed data", video.isEmpty())
    }

    @Test
    fun aTamperedDatagramIsRejectedAndTheGenuineOneStillWorks() {
        val payload = frame(64, 3)
        val shard = packetize(frameId = 3, startSeq = 1, payload = payload, flags = FLAG_KEY_FRAME, mtu = 100, group = 4).single()
        val genuine = seal(shard)
        val tampered = genuine.copyOf().also { it[it.size - 20] = (it[it.size - 20].toInt() xor 0x01).toByte() }
        val forgedHeader = genuine.copyOf().also { it[27] = (it[27].toInt() xor 0x01).toByte() } // timestamp is authenticated too

        send(tampered)
        send(forgedHeader)
        Thread.sleep(200)
        assertTrue("tampered datagrams must not produce frames", video.isEmpty())

        send(genuine)
        assertTrue(waitUntil { video.isNotEmpty() })
        assertArrayEquals(payload, video.single().first)
    }

    @Test
    fun duplicateDatagramsDeliverAFrameOnlyOnce() {
        val payload = frame(450, 4)
        val sealed = packetize(frameId = 4, startSeq = 1, payload = payload, flags = 0, mtu = 100, group = 4).map { seal(it) }
        repeat(3) { sealed.forEach { send(it) } }

        assertTrue(waitUntil { video.isNotEmpty() })
        Thread.sleep(200)
        assertEquals(1, video.size)
    }

    @Test
    fun audioFramesGoToTheAudioPath() {
        val payload = frame(240, 5)
        packetize(frameId = 5, startSeq = 1, payload = payload, flags = FLAG_AUDIO, mtu = 1_000, group = 4).forEach { send(seal(it)) }

        assertTrue(waitUntil { audio.isNotEmpty() })
        assertArrayEquals(payload, audio.single())
        assertTrue(video.isEmpty())
    }

    private companion object {
        const val FLAG_KEY_FRAME = 1
        const val FLAG_AUDIO = 2
        const val FLAG_FEC_PARITY = 4
    }
}
