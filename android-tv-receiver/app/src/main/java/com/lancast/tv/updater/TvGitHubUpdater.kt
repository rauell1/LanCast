package com.lancast.tv.updater

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.lancast.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

data class AvailableTvUpdate(val version: String, val releaseNotes: String)

class TvGitHubUpdater {
    /** Lightweight background check for startup; returns version + trimmed release notes if an update is published. */
    suspend fun checkAvailableUpdate(): AvailableTvUpdate? = withContext(Dispatchers.IO) {
        try {
            val repository = BuildConfig.GITHUB_REPOSITORY
            val release = requestJson("https://api.github.com/repos/$repository/releases/latest")
            val latestVersion = release.optString("tag_name").removePrefix("v").trim()
            if (latestVersion.isBlank()) return@withContext null
            val cmp = compareVersions(latestVersion, BuildConfig.VERSION_NAME)
            if (cmp > 0 || (cmp == 0 && BuildConfig.DEBUG)) {
                val rawBody = release.optString("body", "")
                    .replace(Regex("[#*_`]"), "")
                    .lines()
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .take(3)
                    .joinToString(" · ")
                    .take(220)
                AvailableTvUpdate(latestVersion, rawBody)
            } else null
        } catch (_: Exception) {
            null
        }
    }

    /** Lightweight background check for startup; returns the newer version string if an update is published. */
    suspend fun checkAvailableVersion(): String? = checkAvailableUpdate()?.version

    suspend fun checkAndInstall(activity: Activity, onProgress: (String) -> Unit = {}): String {
        return try {
            onProgress("Checking GitHub Releases…")
            val apk = withContext(Dispatchers.IO) { downloadLatestApk(activity, onProgress) }
            if (apk == null) return "LanCast TV is already at the latest published version."
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
                val settingsIntent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                try {
                    activity.startActivity(settingsIntent)
                    "Allow installs from LanCast, then select Check for TV app update again."
                } catch (_: Exception) {
                    "Open TV Settings → Apps → Special app access → Install unknown apps, allow LanCast, then check again."
                }
            } else {
                val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                activity.startActivity(installIntent)
                "Opening the Android package installer…"
            }
        } catch (e: Exception) {
            "Update check failed: ${e.message ?: "network or release error"}"
        }
    }

    private fun downloadLatestApk(activity: Activity, onProgress: (String) -> Unit): File? {
        val repository = BuildConfig.GITHUB_REPOSITORY
        val release = requestJson("https://api.github.com/repos/$repository/releases/latest")
        val latestVersion = release.optString("tag_name").removePrefix("v")
        val cmp = compareVersions(latestVersion, BuildConfig.VERSION_NAME)
        if (cmp < 0 || (cmp == 0 && !BuildConfig.DEBUG)) return null
        val assets = release.optJSONArray("assets") ?: throw IllegalStateException("The latest release has no APK assets")
        val supported = Build.SUPPORTED_ABIS.toList()
        val preferredNames = mutableListOf<String>()
        if (supported.any { it == "arm64-v8a" }) preferredNames += "LanCast-TV-arm64-v8a.apk"
        if (supported.any { it == "armeabi-v7a" }) preferredNames += "LanCast-TV-armeabi-v7a.apk"
        preferredNames += "LanCast-TV-universal.apk"
        val asset = preferredNames.asSequence().mapNotNull { expected ->
            (0 until assets.length()).asSequence().mapNotNull { index -> assets.optJSONObject(index) }
                .firstOrNull { it.optString("name") == expected }
        }.firstOrNull() ?: throw IllegalStateException("No compatible APK was attached to the latest release")
        val url = asset.optString("browser_download_url")
        if (!url.startsWith("https://github.com/")) throw IllegalStateException("Release asset URL is not trusted")
        val updatesDir = File(activity.cacheDir, "updates").apply { mkdirs() }
        val target = File(updatesDir, "LanCast-TV-update.apk")
        onProgress("Downloading ${asset.optString("name")}…")
        downloadFile(url, target, onProgress)
        onProgress("Download complete; preparing the Android installer…")
        return target
    }

    private fun requestJson(url: String): JSONObject {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 8_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Accept", "application/vnd.github+json")
            connection.setRequestProperty("User-Agent", "LanCast-TV/${BuildConfig.VERSION_NAME}")
            if (connection.responseCode !in 200..299) throw IllegalStateException("GitHub returned HTTP ${connection.responseCode}")
            return JSONObject(connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
        } finally { connection.disconnect() }
    }

    private fun downloadFile(url: String, target: File, onProgress: (String) -> Unit) {
        val connection = URL(url).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 8_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("User-Agent", "LanCast-TV/${BuildConfig.VERSION_NAME}")
            if (connection.responseCode !in 200..299) throw IllegalStateException("APK download failed with HTTP ${connection.responseCode}")
            val declaredSize = connection.contentLength.toLong()
            if (declaredSize > MAX_APK_SIZE) throw IllegalStateException("APK is larger than the safe download limit")
            connection.inputStream.use { input ->
                target.outputStream().use { output ->
                    val buffer = ByteArray(32 * 1024)
                    var total = 0L
                    var lastReported = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        total += read
                        if (total > MAX_APK_SIZE) throw IllegalStateException("APK exceeded the safe download limit")
                        output.write(buffer, 0, read)
                        if (total - lastReported >= PROGRESS_INTERVAL_BYTES) {
                            val downloadedMb = total / (1024.0 * 1024.0)
                            val status = if (declaredSize > 0L) {
                                val percent = (total * 100L / declaredSize).coerceIn(0L, 100L)
                                "Downloading update… $percent% (${"%.1f".format(downloadedMb)} MB)"
                            } else "Downloading update… ${"%.1f".format(downloadedMb)} MB"
                            onProgress(status)
                            lastReported = total
                        }
                    }
                }
            }
        } catch (e: Exception) {
            target.delete()
            throw e
        } finally { connection.disconnect() }
    }

    private fun compareVersions(left: String, right: String): Int {
        val leftParts = Regex("\\d+").findAll(left).mapNotNull { it.value.toIntOrNull() }.toList()
        val rightParts = Regex("\\d+").findAll(right).mapNotNull { it.value.toIntOrNull() }.toList()
        if (leftParts.isEmpty()) return 1
        for (index in 0 until maxOf(leftParts.size, rightParts.size)) {
            val a = leftParts.getOrElse(index) { 0 }
            val b = rightParts.getOrElse(index) { 0 }
            if (a != b) return a.compareTo(b)
        }
        return 0
    }

    companion object {
        private const val MAX_APK_SIZE = 120L * 1024L * 1024L
        private const val PROGRESS_INTERVAL_BYTES = 512L * 1024L
    }
}
