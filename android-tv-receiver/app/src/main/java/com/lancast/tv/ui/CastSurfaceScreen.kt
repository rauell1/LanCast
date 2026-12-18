package com.lancast.tv.ui

import android.view.KeyEvent as AndroidKeyEvent
import com.lancast.tv.decoder.VideoHealth
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay

/** What the TV remote can ask the casting PC to do. */
enum class RemoteCommand { TOGGLE_PAUSE, PAUSE, RESUME, QUALITY_UP, QUALITY_DOWN, MUTE_TOGGLE }

enum class DisplayScaleMode(val label: String) {
    FIT("Fit"),
    FILL("Fill"),
    OVERSCAN_SAFE("95% Safe");

    fun next(): DisplayScaleMode = when (this) {
        FIT -> FILL
        FILL -> OVERSCAN_SAFE
        OVERSCAN_SAFE -> FIT
    }
}

private const val OVERLAY_AUTO_HIDE_MS = 4_500L

@Composable
fun CastSurfaceScreen(
    width: Int,
    height: Int,
    fps: Double,
    bitrateMbps: Double,
    latencyMs: Double?,
    decodeMs: Double,
    droppedFrames: Long,
    decodedFrames: Long = 0L,
    p95JitterMs: Double = 0.0,
    videoQueueDepth: Int = 0,
    audioBufferMs: Int = 0,
    audioUnderruns: Int = 0,
    measuredAvOffsetMs: Double? = null,
    frameIntervalsMs: List<Float> = emptyList(),
    status: String,
    codecLabel: String,
    audioLabel: String,
    muted: Boolean,
    paused: Boolean,
    syncOffsetMs: Int,
    videoHealth: VideoHealth = VideoHealth.OK,
    onSurfaceChanged: (Surface?) -> Unit,
    onMute: () -> Unit,
    onAdjustSync: (Int) -> Unit,
    onExportLog: () -> Unit = {},
    onRemote: (RemoteCommand) -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val showOverlay = remember { mutableStateOf(true) }
    val showStatsGraph = remember { mutableStateOf(false) }
    val scaleMode = remember { mutableStateOf(DisplayScaleMode.FIT) }
    val interactionTick = remember { mutableLongStateOf(0L) }
    val pausedSeconds = remember { mutableLongStateOf(0L) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { try { focus.requestFocus() } catch (_: IllegalStateException) { } }
    LaunchedEffect(paused) {
        pausedSeconds.longValue = 0L
        while (paused) {
            delay(1_000L)
            pausedSeconds.longValue += 1L
        }
    }
    LaunchedEffect(showOverlay.value, interactionTick.longValue, paused, decodedFrames > 0L) {
        if (showOverlay.value && !paused && decodedFrames > 0L) {
            delay(OVERLAY_AUTO_HIDE_MS)
            showOverlay.value = false
        }
    }
    fun bumpOverlay() {
        interactionTick.longValue = System.nanoTime()
    }

    val latencyLabel = latencyMs?.let { "~${it.toInt()} ms one-way" } ?: "latency n/a"
    val ratio = if (width > 0 && height > 0) width.toFloat() / height.toFloat() else 16f / 9f

    BoxWithConstraints(
        modifier = modifier.fillMaxSize().background(Color.Black)
            .focusRequester(focus)
            .onKeyEvent { event ->
                val native = event.nativeKeyEvent
                val command: (() -> Unit)? = when (native.keyCode) {
                    AndroidKeyEvent.KEYCODE_DPAD_CENTER, AndroidKeyEvent.KEYCODE_ENTER,
                    AndroidKeyEvent.KEYCODE_INFO, AndroidKeyEvent.KEYCODE_MENU -> {
                        {
                            showOverlay.value = !showOverlay.value
                            if (showOverlay.value) bumpOverlay()
                        }
                    }
                    AndroidKeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, AndroidKeyEvent.KEYCODE_SPACE -> {
                        {
                            bumpOverlay()
                            onRemote(RemoteCommand.TOGGLE_PAUSE)
                        }
                    }
                    AndroidKeyEvent.KEYCODE_MEDIA_PAUSE -> { { bumpOverlay(); onRemote(RemoteCommand.PAUSE) } }
                    AndroidKeyEvent.KEYCODE_MEDIA_PLAY -> { { bumpOverlay(); onRemote(RemoteCommand.RESUME) } }
                    AndroidKeyEvent.KEYCODE_DPAD_UP, AndroidKeyEvent.KEYCODE_CHANNEL_UP -> {
                        {
                            showOverlay.value = true
                            bumpOverlay()
                            onRemote(RemoteCommand.QUALITY_UP)
                        }
                    }
                    AndroidKeyEvent.KEYCODE_DPAD_DOWN, AndroidKeyEvent.KEYCODE_CHANNEL_DOWN -> {
                        {
                            showOverlay.value = true
                            bumpOverlay()
                            onRemote(RemoteCommand.QUALITY_DOWN)
                        }
                    }
                    AndroidKeyEvent.KEYCODE_DPAD_LEFT, AndroidKeyEvent.KEYCODE_DPAD_RIGHT -> {
                        {
                            showOverlay.value = true
                            bumpOverlay()
                            scaleMode.value = scaleMode.value.next()
                        }
                    }
                    AndroidKeyEvent.KEYCODE_VOLUME_MUTE, AndroidKeyEvent.KEYCODE_MUTE -> {
                        {
                            showOverlay.value = true
                            bumpOverlay()
                            onMute()
                            onRemote(RemoteCommand.MUTE_TOGGLE)
                        }
                    }
                    else -> null
                }
                when {
                    command == null -> {
                        if (showOverlay.value && native.action == AndroidKeyEvent.ACTION_UP) bumpOverlay()
                        false
                    }
                    native.action == AndroidKeyEvent.ACTION_UP -> { command(); true }
                    else -> true // Consume the matching key-down so focus does not move.
                }
            }
            .focusable(),
        contentAlignment = Alignment.Center
    ) {
        val screenRatio = if (maxHeight.value > 0f) maxWidth.value / maxHeight.value else 16f / 9f
        val scaleFactor = if (scaleMode.value == DisplayScaleMode.OVERSCAN_SAFE) 0.95f else 1f
        val surfaceModifier = if (scaleMode.value == DisplayScaleMode.FILL) {
            Modifier.fillMaxSize()
        } else {
            val targetW = if (ratio > screenRatio) maxWidth * scaleFactor else maxHeight * ratio * scaleFactor
            val targetH = if (ratio > screenRatio) (maxWidth / ratio) * scaleFactor else maxHeight * scaleFactor
            Modifier.size(width = targetW, height = targetH)
        }
        AndroidView(
            modifier = surfaceModifier,
            factory = {
                SurfaceView(context).apply {
                    keepScreenOn = true
                    holder.addCallback(object : SurfaceHolder.Callback {
                        override fun surfaceCreated(holder: SurfaceHolder) { onSurfaceChanged(holder.surface) }
                        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) { onSurfaceChanged(holder.surface) }
                        override fun surfaceDestroyed(holder: SurfaceHolder) { onSurfaceChanged(null) }
                    })
                    setOnClickListener {
                        showOverlay.value = !showOverlay.value
                        if (showOverlay.value) bumpOverlay()
                    }
                }
            }
        )
        if (paused) {
            // OLED burn-in protection: dim and gently shift the Privacy Shield after 90 seconds of pause.
            val burnInMode = pausedSeconds.longValue >= 90L
            val driftStep = ((pausedSeconds.longValue / 20L) % 4L).toInt()
            val offsetX = if (!burnInMode) 0.dp else when (driftStep) { 0 -> (-42).dp; 1 -> 42.dp; 2 -> 28.dp; else -> (-28).dp }
            val offsetY = if (!burnInMode) 0.dp else when (driftStep) { 0 -> (-24).dp; 1 -> (-18).dp; 2 -> 24.dp; else -> 18.dp }
            val alpha = if (burnInMode) 0.45f else 1f
            Box(
                modifier = Modifier.fillMaxSize().background(Color(0xF805060A)),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    modifier = Modifier.offset(x = offsetX, y = offsetY),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text("PRIVACY SHIELD ACTIVE", color = Color(0xFF9CA5FF).copy(alpha = alpha), fontSize = 15.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
                    Text("Stream paused", color = Color.White.copy(alpha = alpha), fontSize = 34.sp, fontWeight = FontWeight.SemiBold)
                    Text("Screen hidden · press Play on the remote or Ctrl+Shift+P on your PC to resume", color = Color(0xFFC0C3D4).copy(alpha = alpha), fontSize = 16.sp)
                }
            }
        }
        if (!paused && (videoHealth == VideoHealth.NO_VIDEO_ARRIVING || videoHealth == VideoHealth.NOT_DECODING)) {
            VideoProblemCard(videoHealth, codecLabel, modifier = Modifier.align(Alignment.Center))
        }
        if (showOverlay.value) {
            // TV-safe overscan margins with polished dark-glass HUD panel
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(horizontal = 40.dp, vertical = 22.dp)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xDF0D101A), RoundedCornerShape(16.dp))
                        .border(1.dp, Color(0xFF2D334D), RoundedCornerShape(16.dp))
                        .padding(horizontal = 22.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("LanCast · Encrypted LAN Stream", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                if (decodedFrames == 0L && width > 0) "$status · Waiting for first video frame…" else status,
                                color = Color(0xFFC0C3D4),
                                fontSize = 13.sp
                            )
                        }
                        val avLabel = measuredAvOffsetMs?.let { "${if (it >= 0) "+" else ""}${"%.0f".format(it)} ms" } ?: "n/a"
                        Text(
                            "${width}×${height} · $codecLabel · $audioLabel · ${fps.toInt()} FPS · ${"%.1f".format(bitrateMbps)} Mbps · $latencyLabel · dec ${"%.1f".format(decodeMs)} ms · jit ${"%.1f".format(p95JitterMs)} ms · AV $avLabel · drop $droppedFrames",
                            color = Color(0xFFC5CCFF),
                            style = TextStyle(fontSize = 12.sp, fontFeatureSettings = "tnum")
                        )
                    }
                    if (showStatsGraph.value && frameIntervalsMs.size >= 2) {
                        Canvas(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(38.dp)
                                .background(Color(0x88151826), RoundedCornerShape(8.dp))
                        ) {
                            val maxMs = 50f
                            val refY = size.height * (1f - (16.67f / maxMs))
                            drawLine(Color(0x6672E5B1), Offset(0f, refY), Offset(size.width, refY), strokeWidth = 1.5f)
                            val path = Path()
                            frameIntervalsMs.forEachIndexed { idx, ms ->
                                val x = (idx.toFloat() / (frameIntervalsMs.size - 1)) * size.width
                                val clamped = (ms / maxMs).coerceIn(0f, 1f)
                                val y = size.height * (1f - clamped)
                                if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
                            }
                            drawPath(path, Color(0xFF8993FF), style = Stroke(width = 2.5f))
                        }
                    }
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Button(onClick = { bumpOverlay(); onMute() }, modifier = Modifier.widthIn(min = 98.dp)) {
                            Text(if (muted) "Unmute" else "Mute")
                        }
                        Button(onClick = { bumpOverlay(); onRemote(RemoteCommand.TOGGLE_PAUSE) }, modifier = Modifier.widthIn(min = 98.dp)) {
                            Text(if (paused) "Resume" else "Pause")
                        }
                        OutlinedButton(onClick = { bumpOverlay(); scaleMode.value = scaleMode.value.next() }) {
                            Text("Scale: ${scaleMode.value.label}")
                        }
                        OutlinedButton(onClick = { bumpOverlay(); onAdjustSync(-50) }) { Text("Sync -50ms") }
                        OutlinedButton(onClick = { bumpOverlay(); onAdjustSync(50) }) { Text("Sync +50ms") }
                        OutlinedButton(onClick = { bumpOverlay(); showStatsGraph.value = !showStatsGraph.value }) {
                            Text(if (showStatsGraph.value) "Hide graph" else "Stats graph")
                        }
                        OutlinedButton(onClick = { bumpOverlay(); onExportLog() }) { Text("Export log") }
                        Text(
                            "A/V: ${if (syncOffsetMs >= 0) "+$syncOffsetMs" else "$syncOffsetMs"} ms · vBuf $videoQueueDepth · aBuf ${audioBufferMs}ms · xrun $audioUnderruns",
                            color = Color(0xFFC0C3D4),
                            style = TextStyle(fontSize = 12.sp, fontFeatureSettings = "tnum")
                        )
                        Button(onClick = onDisconnect, modifier = Modifier.widthIn(min = 120.dp)) { Text("Disconnect") }
                    }
                    Text(
                        "Up/Down: quality · Left/Right: scale · Play/Pause: pause · OK: hide/show HUD (auto-hides in 4.5s)",
                        color = Color(0xFF9499B2),
                        fontSize = 12.sp
                    )
                }
            }
        }
    }
}

/** Explains a black screen in plain words: the two cases the viewer can act on. */
@Composable
private fun VideoProblemCard(health: VideoHealth, codecLabel: String, modifier: Modifier = Modifier) {
    val (title, advice) = when (health) {
        VideoHealth.NO_VIDEO_ARRIVING -> "Connected, but no video is arriving from the PC" to
            "Check that LanCast on the PC is casting and is version 2.0.5 or newer. If it is, choose TCP under Media transport on the PC."
        else -> "Video is arriving, but this TV can't show it" to
            "This TV is not decoding the $codecLabel stream. On the PC, choose H.264 as the video codec, or a lower resolution or bitrate."
    }
    Column(
        modifier = modifier
            .padding(horizontal = 80.dp)
            .background(Color(0xEE0D101A), RoundedCornerShape(16.dp))
            .border(1.dp, Color(0xFF5B4A2D), RoundedCornerShape(16.dp))
            .padding(horizontal = 28.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Text(title, color = Color(0xFFFFD58A), fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
        Text(advice, color = Color(0xFFC0C3D4), fontSize = 16.sp)
    }
}
