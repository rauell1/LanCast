package com.lancast.tv.ui

import android.view.KeyEvent as AndroidKeyEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView

/** What the TV remote can ask the casting PC to do. */
enum class RemoteCommand { TOGGLE_PAUSE, PAUSE, RESUME, QUALITY_UP, QUALITY_DOWN }

@Composable
fun CastSurfaceScreen(
    width: Int,
    height: Int,
    fps: Double,
    bitrateMbps: Double,
    latencyMs: Double?,
    status: String,
    codecLabel: String,
    muted: Boolean,
    paused: Boolean,
    onSurfaceChanged: (Surface?) -> Unit,
    onMute: () -> Unit,
    onRemote: (RemoteCommand) -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val showOverlay = remember { mutableStateOf(true) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { try { focus.requestFocus() } catch (_: IllegalStateException) { } }
    val latencyLabel = latencyMs?.let { "~${it.toInt()} ms one-way" } ?: "latency n/a"
    val ratio = if (width > 0 && height > 0) width.toFloat() / height.toFloat() else 16f / 9f
    Box(
        modifier = modifier.fillMaxSize().background(Color.Black)
            .focusRequester(focus)
            .onKeyEvent { event ->
                val native = event.nativeKeyEvent
                val command: (() -> Unit)? = when (native.keyCode) {
                    AndroidKeyEvent.KEYCODE_DPAD_CENTER, AndroidKeyEvent.KEYCODE_ENTER,
                    AndroidKeyEvent.KEYCODE_INFO, AndroidKeyEvent.KEYCODE_MENU -> { { showOverlay.value = !showOverlay.value } }
                    AndroidKeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, AndroidKeyEvent.KEYCODE_SPACE -> { { onRemote(RemoteCommand.TOGGLE_PAUSE) } }
                    AndroidKeyEvent.KEYCODE_MEDIA_PAUSE -> { { onRemote(RemoteCommand.PAUSE) } }
                    AndroidKeyEvent.KEYCODE_MEDIA_PLAY -> { { onRemote(RemoteCommand.RESUME) } }
                    AndroidKeyEvent.KEYCODE_DPAD_UP, AndroidKeyEvent.KEYCODE_CHANNEL_UP -> { { onRemote(RemoteCommand.QUALITY_UP) } }
                    AndroidKeyEvent.KEYCODE_DPAD_DOWN, AndroidKeyEvent.KEYCODE_CHANNEL_DOWN -> { { onRemote(RemoteCommand.QUALITY_DOWN) } }
                    AndroidKeyEvent.KEYCODE_VOLUME_MUTE, AndroidKeyEvent.KEYCODE_MUTE -> { { onMute() } }
                    else -> null
                }
                when {
                    command == null -> false
                    native.action == AndroidKeyEvent.ACTION_UP -> { command(); true }
                    else -> true // Consume the matching key-down so focus does not move.
                }
            }
            .focusable(),
        contentAlignment = Alignment.Center
    ) {
        AndroidView(
            modifier = Modifier.fillMaxHeight().aspectRatio(ratio, matchHeightConstraintsFirst = true),
            factory = {
                SurfaceView(context).apply {
                    holder.addCallback(object : SurfaceHolder.Callback {
                        override fun surfaceCreated(holder: SurfaceHolder) { onSurfaceChanged(holder.surface) }
                        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) { onSurfaceChanged(holder.surface) }
                        override fun surfaceDestroyed(holder: SurfaceHolder) { onSurfaceChanged(null) }
                    })
                    setOnClickListener { showOverlay.value = !showOverlay.value }
                }
            }
        )
        if (paused) {
            Text(
                "Paused · press play to resume",
                color = Color.White,
                fontSize = 20.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 28.dp)
                    .background(Color(0xCC09090B), RoundedCornerShape(12.dp)).padding(horizontal = 20.dp, vertical = 10.dp)
            )
        }
        if (showOverlay.value) {
            Column(
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    .background(Color(0xCC09090B)).padding(horizontal = 24.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("LanCast is playing · encrypted", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Text(status, color = Color(0xFFB6B7C2), fontSize = 13.sp)
                    }
                    Text("$codecLabel  ·  ${fps.toInt()} FPS  ·  ${"%.1f".format(bitrateMbps)} Mbps  ·  $latencyLabel", color = Color(0xFFBFC6FF), fontSize = 14.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = onMute, modifier = Modifier.widthIn(min = 120.dp)) { Text(if (muted) "Unmute" else "Mute") }
                    Button(onClick = { onRemote(RemoteCommand.TOGGLE_PAUSE) }, modifier = Modifier.widthIn(min = 120.dp)) { Text(if (paused) "Resume" else "Pause") }
                    Button(onClick = onDisconnect, modifier = Modifier.widthIn(min = 150.dp)) { Text("Disconnect") }
                    Text("Up/Down: quality  ·  Play/Pause: pause  ·  OK: hide this bar", color = Color(0xFF8E91A0), fontSize = 13.sp)
                }
            }
        }
    }
}
