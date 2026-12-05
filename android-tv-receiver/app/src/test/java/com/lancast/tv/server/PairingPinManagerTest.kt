package com.lancast.tv.server

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingPinManagerTest {
    @Test fun pinIsFourDigitsAndCanBeRotated() {
        val manager = PairingPinManager()
        assertTrue(manager.currentPin.matches(Regex("\\d{4}")))
        assertTrue(manager.verify(manager.currentPin))
        val next = manager.rotate()
        assertEquals(4, next.length)
        assertTrue(manager.verify(next))
    }

    @Test fun malformedAndWrongPinsAreRejected() {
        val manager = PairingPinManager()
        assertFalse(manager.verify("12"))
        assertFalse(manager.verify("abcd"))
        assertFalse(manager.verify("99999"))
    }

    @Test fun repeatedFailuresTriggerTemporaryLockout() {
        val manager = PairingPinManager()
        val wrong = if (manager.currentPin == "0000") "1111" else "0000"
        repeat(5) { assertFalse(manager.verify(wrong)) }
        assertTrue(manager.remainingLockoutMs() > 0L)
    }

    @Test fun failedSpakeConfirmationsAlsoLockPairing() {
        val manager = PairingPinManager()
        assertFalse(manager.isLocked())
        repeat(5) { manager.recordFailure() }
        assertTrue(manager.isLocked())
        assertFalse(manager.verify(manager.currentPin))
    }
}
