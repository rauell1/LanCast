package com.lancast.tv.security

import android.content.Context
import org.json.JSONObject
import java.util.UUID

/**
 * Trust tokens in app-private SharedPreferences. The app sets allowBackup="false", so tokens are
 * never copied off the TV by Android backup.
 */
class PreferencesTrustedSenderStore(context: Context) : TrustedSenderStore {
    private val prefs = context.applicationContext.getSharedPreferences("lancast_trusted_senders", Context.MODE_PRIVATE)

    @Synchronized override fun token(senderId: String): ByteArray? {
        val raw = prefs.getString(senderId, null) ?: return null
        return try {
            val hex = JSONObject(raw).optString("token")
            if (hex.length == TrustedSenderStore.TOKEN_BYTES * 2) Hex.decode(hex) else null
        } catch (_: Exception) { null }
    }

    @Synchronized override fun remember(senderId: String, name: String, token: ByteArray) {
        require(TrustedSenderStore.ID_PATTERN.matches(senderId) && token.size == TrustedSenderStore.TOKEN_BYTES) { "Invalid trust entry" }
        val editor = prefs.edit()
        val existing = list().filter { it.senderId != senderId }.sortedBy { it.pairedAtMs }
        existing.take((existing.size - TrustedSenderStore.MAX_TRUSTED + 1).coerceAtLeast(0)).forEach { editor.remove(it.senderId) }
        val value = JSONObject().put("name", name.take(80)).put("token", Hex.encode(token)).put("pairedAt", System.currentTimeMillis())
        editor.putString(senderId, value.toString()).apply()
    }

    @Synchronized override fun forget(senderId: String) { prefs.edit().remove(senderId).apply() }

    @Synchronized override fun forgetAll() { prefs.edit().clear().apply() }

    @Synchronized override fun list(): List<TrustedSender> = prefs.all.mapNotNull { (id, raw) ->
        try {
            val json = JSONObject(raw as String)
            TrustedSender(id, json.optString("name", "Windows PC"), json.optLong("pairedAt"))
        } catch (_: Exception) { null }
    }.sortedBy { it.name }

    companion object {
        /** A stable, random id for this TV, shared in discovery so PCs can recognise it. */
        fun receiverId(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences("lancast_identity", Context.MODE_PRIVATE)
            prefs.getString("receiver_id", null)?.takeIf { TrustedSenderStore.ID_PATTERN.matches(it) }?.let { return it }
            val created = UUID.randomUUID().toString()
            prefs.edit().putString("receiver_id", created).apply()
            return created
        }

        fun receiverName(context: Context): String {
            val prefs = context.applicationContext.getSharedPreferences("lancast_identity", Context.MODE_PRIVATE)
            val saved = prefs.getString("receiver_name", null)?.trim()
            if (!saved.isNullOrBlank()) return saved.take(40)
            return "LanCast TV · ${android.os.Build.MODEL.take(32)}"
        }

        fun setReceiverName(context: Context, name: String): String {
            val cleaned = name.trim().replace(Regex("[\\r\\n\\u0000]"), "").take(40)
            val prefs = context.applicationContext.getSharedPreferences("lancast_identity", Context.MODE_PRIVATE)
            if (cleaned.isBlank()) prefs.edit().remove("receiver_name").apply()
            else prefs.edit().putString("receiver_name", cleaned).apply()
            return receiverName(context)
        }
    }
}
