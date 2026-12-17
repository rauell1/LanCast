package com.lancast.tv.server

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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * A keyframe that loses a long run of datagrams (as Wi-Fi does under a burst) must still
 * complete: the receiver has to ask for every missing datagram, not only the most recent ones.
 */
class UdpMediaReceiverTest {
    private val key = ByteArray(32) { (it * 7 + 3).toByte() }
    private val noncePrefix = byteArrayOf(1, 2, 3, 4)
    private val udpPrefix = ByteArray(4) { (noncePrefix[it].toInt() xor 0x55).toByte() }

    /** Seals one data shard exactly as the sender does (28-byte header as AAD, AES-256-GCM). */
    private fun seal(seq: Int, frameId: Int, index: Int, count: Int, flags: Int, payload: ByteArray): ByteArray {
        val header = ByteBuffer.allocate(28)
            .putInt(0x4C435533).putInt(seq).putInt(frameId)
            .putShort(index.toShort()).putShort(count.toShort())
            .putShort(index.toShort()).put(1.toByte()).put(flags.toByte())
            .putLong(1_000_000L).array()
        val nonce = ByteArray(12)
        System.arraycopy(udpPrefix, 0, nonce, 0, 4)
        ByteBuffer.wrap(nonce, 4, 8).putLong(seq.toLong())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        cipher.updateAAD(header)
        return header + cipher.doFinal(payload)
    }

    @Test
    fun burstLossInAKeyframeIsRecoveredByNack() {
        val frame = ByteArray(200 * 1160).also { Random(42).nextBytes(it) }
        val shards = (0 until 200).map { i -> frame.copyOfRange(i * 1160, (i + 1) * 1160) }
        val sealed = shards.mapIndexed { i, part -> seal(i + 1, 1, i, shards.size, 1, part) }
        val delivered = CountDownLatch(1)
        val received = CopyOnWriteArrayList<ByteArray>()
        val nacked = CopyOnWriteArrayList<Int>()
        val sender = DatagramSocket()
        lateinit var receiver: UdpMediaReceiver
        receiver = UdpMediaReceiver(
            key = key,
            noncePrefix = noncePrefix,
            onVideo = { data, _, isKey -> if (isKey) { received.add(data); delivered.countDown() } },
            onAudio = { _, _ -> },
            onNack = { seqs ->
                nacked.addAll(seqs)
                // Answer like the PC does: resend the cached datagrams.
                seqs.forEach { seq -> sender.send(DatagramPacket(sealed[seq - 1], sealed[seq - 1].size, InetAddress.getLoopbackAddress(), receiver.boundPort)) }
            }
        )
        val port = receiver.start(0)
        try {
            // Lose 60 consecutive datagrams in the middle, far more than the last 16.
            sealed.forEachIndexed { i, datagram ->
                if (i !in 40 until 100) sender.send(DatagramPacket(datagram, datagram.size, InetAddress.getLoopbackAddress(), port))
            }
            assertTrue("keyframe never completed", delivered.await(3, TimeUnit.SECONDS))
            assertArrayEquals(frame, received.single())
            assertTrue("every lost datagram should be requested", nacked.toSet().containsAll((41..100).toList()))
            assertEquals(0, nacked.count { it !in 41..100 })
        } finally {
            receiver.stop()
            sender.close()
        }
    }
}
