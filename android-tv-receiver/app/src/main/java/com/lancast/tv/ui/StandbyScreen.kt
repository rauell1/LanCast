package com.lancast.tv.ui

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lancast.tv.security.TrustedSender
import com.lancast.tv.server.WakeCecController

@Composable
fun StandbyScreen(
    deviceName: String,
    ipAddress: String,
    networkName: String,
    pairingPin: String,
    status: String,
    updateStatus: String,
    availableUpdateVersion: String? = null,
    availableUpdateNotes: String = "",
    trustedSenders: List<TrustedSender>,
    onRenameDevice: (String) -> Unit,
    onCheckUpdate: () -> Unit,
    onForgetOne: (String) -> Unit,
    onForgetTrusted: () -> Unit
) {
    var editingName by remember { mutableStateOf(false) }
    var draftName by remember(deviceName) { mutableStateOf(deviceName) }

    val pulseTransition = rememberInfiniteTransition(label = "readyRing")
    val ringScale by pulseTransition.animateFloat(
        initialValue = 0.72f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 2200, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "ringScale"
    )

    val ambientBackdrop = remember {
        Brush.radialGradient(
            colors = listOf(Color(0xFF171C36), Color(0xFF0B0D16), Color(0xFF07080D)),
            center = Offset(420f, 180f),
            radius = 1200f
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(ambientBackdrop)
            .padding(horizontal = 56.dp, vertical = 38.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxSize(),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1.08f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Canvas(modifier = Modifier.size(18.dp)) {
                        drawCircle(
                            color = Color(0xFF72E5B1).copy(alpha = 0.35f),
                            radius = (size.minDimension / 2f) * ringScale,
                            style = Stroke(width = 2.5f)
                        )
                        drawCircle(
                            color = Color(0xFF72E5B1),
                            radius = size.minDimension * 0.24f
                        )
                    }
                    Text(
                        "LANCAST · PROTOCOL V3",
                        color = Color(0xFF9CA5FF),
                        fontSize = 15.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 2.5.sp
                    )
                }
                Spacer(Modifier.height(12.dp))
                Text(
                    "Ready to cast",
                    color = Color.White,
                    fontSize = 40.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = (-0.8).sp
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    "Open LanCast on your PC and choose this TV or scan the QR code.",
                    color = Color(0xFFC0C3D4),
                    fontSize = 17.sp
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "UDP + XOR-FEC · AES-256-GCM · HDR10 10-bit · Surround Audio",
                    color = Color(0xFF9499B2),
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium
                )
                Spacer(Modifier.height(20.dp))
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color(0xEE141724)),
                    border = BorderStroke(1.dp, Color(0xFF2B3048)),
                    shape = RoundedCornerShape(18.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(Modifier.padding(22.dp)) {
                        if (editingName) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                OutlinedTextField(
                                    value = draftName,
                                    onValueChange = { draftName = it.take(40) },
                                    singleLine = true,
                                    label = { Text("TV display name") },
                                    modifier = Modifier.weight(1f)
                                )
                                Button(onClick = {
                                    onRenameDevice(draftName)
                                    editingName = false
                                }) { Text("Save") }
                                OutlinedButton(onClick = {
                                    draftName = deviceName
                                    editingName = false
                                }) { Text("Cancel") }
                            }
                        } else {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(
                                    deviceName,
                                    color = Color.White,
                                    fontSize = 21.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedButton(onClick = { editingName = true }) { Text("Rename") }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(24.dp)
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Wi-Fi network", color = Color(0xFF9DA2B8), fontSize = 13.sp)
                                Text(
                                    networkName,
                                    color = Color.White,
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Wi-Fi address", color = Color(0xFF9DA2B8), fontSize = 13.sp)
                                val displayAddress = if (ipAddress.any { it == '.' }) "$ipAddress:8989" else ipAddress
                                Text(
                                    displayAddress,
                                    color = Color.White,
                                    style = TextStyle(
                                        fontSize = 19.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        fontFeatureSettings = "tnum"
                                    ),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        Spacer(Modifier.height(16.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Pairing PIN", color = Color(0xFF9DA2B8), fontSize = 13.sp)
                                Text(
                                    pairingPin.chunked(1).joinToString("  "),
                                    color = Color(0xFFC5CCFF),
                                    style = TextStyle(
                                        fontSize = 36.sp,
                                        fontWeight = FontWeight.Bold,
                                        letterSpacing = 2.sp,
                                        fontFeatureSettings = "tnum"
                                    )
                                )
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    "Or scan QR from LanCast Sender",
                                    color = Color(0xFF9499B2),
                                    fontSize = 13.sp
                                )
                            }
                            if (ipAddress.any { it == '.' }) {
                                val qrUri = remember(ipAddress, pairingPin, deviceName) {
                                    WakeCecController.buildPairingUri(ipAddress, pairingPin, deviceName)
                                }
                                val matrix = remember(qrUri) {
                                    WakeCecController.generateQrMatrix(qrUri)
                                }
                                Box(
                                    modifier = Modifier
                                        .background(Color.White, RoundedCornerShape(12.dp))
                                        .padding(8.dp)
                                ) {
                                    Canvas(modifier = Modifier.size(104.dp)) {
                                        val cell = size.width / matrix.size
                                        for (r in matrix.indices) {
                                            for (c in matrix[r].indices) {
                                                if (matrix[r][c]) {
                                                    drawRect(
                                                        color = Color(0xFF0A0B10),
                                                        topLeft = Offset(c * cell, r * cell),
                                                        size = Size(cell + 0.5f, cell + 0.5f)
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Text(
                            status,
                            color = Color(0xFFC0C3D4),
                            fontSize = 14.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
            Spacer(Modifier.width(44.dp))
            Column(
                modifier = Modifier.weight(0.84f),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.Start
            ) {
                Text(
                    "Connect over your local network",
                    color = Color.White,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Spacer(Modifier.height(10.dp))
                Text(
                    "Keep the TV and PC on the same Wi-Fi. If discovery is blocked, enter the address and four-digit PIN shown on the left. Trusted PCs reconnect without a PIN.",
                    color = Color(0xFFC0C3D4),
                    fontSize = 16.sp,
                    lineHeight = 24.sp
                )
                Spacer(Modifier.height(16.dp))
                Text(
                    if (trustedSenders.isEmpty()) "Trusted PCs: none yet" else "Trusted PCs (${trustedSenders.size})",
                    color = Color.White,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold
                )
                if (trustedSenders.isNotEmpty()) {
                    Spacer(Modifier.height(8.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        trustedSenders.take(4).forEach { sender ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(Color(0xFF151826), RoundedCornerShape(10.dp))
                                    .padding(horizontal = 14.dp, vertical = 7.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    sender.name,
                                    color = Color(0xFFECEEF7),
                                    fontSize = 14.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedButton(onClick = { onForgetOne(sender.senderId) }) { Text("Forget") }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Button(onClick = onCheckUpdate) {
                        Text(if (availableUpdateVersion != null) "Install v$availableUpdateVersion update" else "Check for TV app update")
                    }
                    if (trustedSenders.size > 1) OutlinedButton(onClick = onForgetTrusted) { Text("Forget all") }
                }
                if (updateStatus.isNotBlank()) {
                    Spacer(Modifier.height(10.dp))
                    Text(updateStatus, color = Color(0xFFC5CCFF), fontSize = 14.sp, lineHeight = 20.sp)
                }
                if (availableUpdateNotes.isNotBlank()) {
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "What's new: $availableUpdateNotes",
                        color = Color(0xFFA7ACC2),
                        fontSize = 13.sp,
                        lineHeight = 18.sp,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(Modifier.height(16.dp))
                Text(
                    "Protected streaming services may block screen capture. LanCast does not bypass DRM or HDCP.",
                    color = Color(0xFF9499B2),
                    fontSize = 13.sp,
                    lineHeight = 19.sp
                )
            }
        }
    }
}
