package com.lancast.tv.security

import java.security.SecureRandom

/** A Windows PC that paired with the PIN once and received a trust token. */
data class TrustedSender(val senderId: String, val name: String, val pairedAtMs: Long)

/** Remembers trust tokens so a known PC can reconnect without the PIN. */
interface TrustedSenderStore {
    fun token(senderId: String): ByteArray?
    fun remember(senderId: String, name: String, token: ByteArray)
    fun forget(senderId: String)
    fun forgetAll()
    fun list(): List<TrustedSender>

    fun has(senderId: String): Boolean = token(senderId) != null

    /** Issues and stores a fresh 256-bit token for [senderId]. */
    fun issue(senderId: String, name: String): ByteArray {
        val token = ByteArray(TOKEN_BYTES).also { random.nextBytes(it) }
        remember(senderId, name, token)
        return token
    }

    companion object {
        const val TOKEN_BYTES = 32
        const val MAX_TRUSTED = 32
        val ID_PATTERN = Regex("^[A-Za-z0-9-]{8,64}$")
        private val random = SecureRandom()
    }
}

/** In-memory store, used by tests and as a fallback. */
class InMemoryTrustedSenderStore : TrustedSenderStore {
    private val entries = LinkedHashMap<String, Pair<TrustedSender, ByteArray>>()

    @Synchronized override fun token(senderId: String): ByteArray? = entries[senderId]?.second?.copyOf()

    @Synchronized override fun remember(senderId: String, name: String, token: ByteArray) {
        require(TrustedSenderStore.ID_PATTERN.matches(senderId) && token.size == TrustedSenderStore.TOKEN_BYTES) { "Invalid trust entry" }
        entries.remove(senderId)
        entries[senderId] = TrustedSender(senderId, name.take(80), System.currentTimeMillis()) to token.copyOf()
        while (entries.size > TrustedSenderStore.MAX_TRUSTED) entries.remove(entries.keys.first())
    }

    @Synchronized override fun forget(senderId: String) { entries.remove(senderId) }
    @Synchronized override fun forgetAll() = entries.clear()
    @Synchronized override fun list(): List<TrustedSender> = entries.values.map { it.first }.sortedBy { it.name }
}
