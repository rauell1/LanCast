package com.lancast.tv.server

import java.security.SecureRandom

class PairingPinManager {
    private val lock = Any()
    private val random = SecureRandom()
    private var pinValue: String = createPin()
    private var createdAtMs = System.currentTimeMillis()
    private var failures = 0
    private var blockedUntilMs = 0L

    val currentPin: String
        get() = synchronized(lock) { refreshIfExpired(); pinValue }

    fun rotate(): String = synchronized(lock) {
        pinValue = createPin()
        createdAtMs = System.currentTimeMillis()
        failures = 0
        blockedUntilMs = 0L
        pinValue
    }

    fun verify(candidate: String): Boolean = synchronized(lock) {
        refreshIfExpired()
        val now = System.currentTimeMillis()
        if (now < blockedUntilMs) return@synchronized false
        if (candidate.length == 4 && candidate.all { it in '0'..'9' } && candidate == pinValue) {
            failures = 0
            return@synchronized true
        }
        failures += 1
        if (failures >= MAX_FAILURES) {
            blockedUntilMs = now + LOCKOUT_MS
            failures = 0
        }
        false
    }

    fun remainingLockoutMs(): Long = synchronized(lock) {
        (blockedUntilMs - System.currentTimeMillis()).coerceAtLeast(0L)
    }

    private fun refreshIfExpired() {
        val now = System.currentTimeMillis()
        if (now - createdAtMs >= PIN_LIFETIME_MS) {
            pinValue = createPin()
            createdAtMs = now
            failures = 0
            blockedUntilMs = 0L
        }
    }

    private fun createPin(): String = random.nextInt(10_000).toString().padStart(4, '0')

    companion object {
        private const val MAX_FAILURES = 5
        private const val LOCKOUT_MS = 30_000L
        private const val PIN_LIFETIME_MS = 15 * 60_000L
    }
}
