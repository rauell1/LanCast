package com.lancast.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.lancast.tv.security.TrustedSender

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

    Row(
        modifier = Modifier.fillMaxSize().background(Color(0xFF09090B)).padding(horizontal = 54.dp, vertical = 34.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1.05f)) {
            Text("LANCAST", color = Color(0xFF9CA5FF), fontSize = 18.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
            Spacer(Modifier.height(14.dp))
            Text("Ready to cast", color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Text("Open LanCast on your laptop and choose this TV.", color = Color(0xFFB6B7C2), fontSize = 18.sp)
            Spacer(Modifier.height(6.dp))
            Text("Pairing uses SPAKE2 and every stream is encrypted with AES-256-GCM.", color = Color(0xFF858897), fontSize = 14.sp)
            Spacer(Modifier.height(22.dp))
            Card(
                colors = CardDefaults.cardColors(containerColor = Color(0xFF171923)),
                shape = RoundedCornerShape(18.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(20.dp)) {
                    if (editingName) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                            Text(deviceName, color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            OutlinedButton(onClick = { editingName = true }) { Text("Rename") }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    Text("Wi-Fi network", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    Text(networkName, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(10.dp))
                    Text("Wi-Fi address", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    val displayAddress = if (ipAddress.any { it == '.' }) "$ipAddress:8989" else ipAddress
                    Text(displayAddress, color = Color.White, fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(12.dp))
                    Text("Pairing PIN", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    Text(pairingPin.chunked(1).joinToString("  "), color = Color(0xFFBFC6FF), fontSize = 34.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
                    Spacer(Modifier.height(10.dp))
                    Text(status, color = Color(0xFFB6B7C2), fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Spacer(Modifier.width(44.dp))
        Column(
            modifier = Modifier.weight(0.85f),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.Start
        ) {
            Text("Connect over your local network", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(10.dp))
            Text("Keep the TV and laptop on the same Wi-Fi. If discovery is blocked, enter the address shown on the left and the four-digit PIN. A PC you allow to remember this TV can reconnect later without the PIN.", color = Color(0xFFB6B7C2), fontSize = 16.sp, lineHeight = 24.sp)
            Spacer(Modifier.height(16.dp))
            Text(
                if (trustedSenders.isEmpty()) "Trusted PCs: none yet" else "Trusted PCs (${trustedSenders.size})",
                color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Medium
            )
            if (trustedSenders.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                    trustedSenders.take(4).forEach { sender ->
                        Row(
                            modifier = Modifier.fillMaxWidth()
                                .background(Color(0xFF171923), RoundedCornerShape(10.dp))
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Text(sender.name, color = Color(0xFFE4E5EC), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            OutlinedButton(onClick = { onForgetOne(sender.senderId) }) { Text("Forget") }
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = onCheckUpdate) {
                    Text(if (availableUpdateVersion != null) "Install v$availableUpdateVersion update" else "Check for TV app update")
                }
                if (trustedSenders.size > 1) OutlinedButton(onClick = onForgetTrusted) { Text("Forget all") }
            }
            if (updateStatus.isNotBlank()) {
                Spacer(Modifier.height(10.dp))
                Text(updateStatus, color = Color(0xFFBFC6FF), fontSize = 14.sp, lineHeight = 20.sp)
            }
            if (availableUpdateNotes.isNotBlank()) {
                Spacer(Modifier.height(6.dp))
                Text("What's new: $availableUpdateNotes", color = Color(0xFF9EA2B5), fontSize = 13.sp, lineHeight = 18.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.height(16.dp))
            Text("Protected streaming services may block screen capture. LanCast does not bypass DRM or HDCP.", color = Color(0xFF858897), fontSize = 13.sp, lineHeight = 19.sp)
        }
    }
}
