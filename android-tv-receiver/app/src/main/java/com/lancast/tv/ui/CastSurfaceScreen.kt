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
import androidx.compose.material3.Button
import androidx.compose.material3.Surface as ComposeSurface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView

@Composable
fun CastSurfaceScreen(
    width: Int,
    height: Int,
    fps: Double,
    bitrateMbps: Double,
    latencyMs: Double?,
    status: String,
    muted: Boolean,
    onSurfaceChanged: (Surface?) -> Unit,
    onMute: () -> Unit,
    onDisconnect: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val showOverlay = remember { mutableStateOf(true) }
    val latencyLabel = latencyMs?.let { "~${it.toInt()} ms one-way" } ?: "— one-way"
    val ratio = if (width > 0 && height > 0) width.toFloat() / height.toFloat() else 16f / 9f
    Box(
        modifier = modifier.fillMaxSize().background(Color.Black)
            .onKeyEvent { event ->
                if (event.nativeKeyEvent.action == AndroidKeyEvent.ACTION_UP &&
                    (event.nativeKeyEvent.keyCode == AndroidKeyEvent.KEYCODE_DPAD_CENTER || event.nativeKeyEvent.keyCode == AndroidKeyEvent.KEYCODE_ENTER)) {
                    showOverlay.value = !showOverlay.value
                    true
                } else false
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
        if (showOverlay.value) {
            Column(
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    .background(Color(0xCC09090B)).padding(horizontal = 24.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("LanCast is playing", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                        Text(status, color = Color(0xFFB6B7C2), fontSize = 13.sp)
                    }
                    Text("${fps.toInt()} FPS  ·  ${"%.1f".format(bitrateMbps)} Mbps  ·  $latencyLabel", color = Color(0xFFBFC6FF), fontSize = 14.sp)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Button(onClick = onMute, modifier = Modifier.widthIn(min = 120.dp)) { Text(if (muted) "Unmute" else "Mute") }
                    Button(onClick = onDisconnect, modifier = Modifier.widthIn(min = 150.dp)) { Text("Disconnect") }
                }
            }
        }
    }
}
