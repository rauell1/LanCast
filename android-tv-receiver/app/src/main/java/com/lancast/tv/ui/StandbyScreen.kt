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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun StandbyScreen(
    deviceName: String,
    ipAddress: String,
    networkName: String,
    pairingPin: String,
    status: String,
    updateStatus: String,
    trustedSenders: List<String>,
    onCheckUpdate: () -> Unit,
    onForgetTrusted: () -> Unit
) {
    Row(
        modifier = Modifier.fillMaxSize().background(Color(0xFF09090B)).padding(horizontal = 54.dp, vertical = 34.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1.05f)) {
            Text("LANCAST", color = Color(0xFF9CA5FF), fontSize = 18.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
            Spacer(Modifier.height(14.dp))
            Text("Ready to cast", color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(8.dp))
            Text("Open LanCast on your Windows laptop and choose this TV.", color = Color(0xFFB6B7C2), fontSize = 18.sp)
            Spacer(Modifier.height(6.dp))
            Text("Pairing uses SPAKE2 and every stream is encrypted with AES-256-GCM.", color = Color(0xFF858897), fontSize = 14.sp)
            Spacer(Modifier.height(26.dp))
            Card(
                colors = CardDefaults.cardColors(containerColor = Color(0xFF171923)),
                shape = RoundedCornerShape(18.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(Modifier.padding(20.dp)) {
                    Text(deviceName, color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Medium)
                    Spacer(Modifier.height(12.dp))
                    Text("Wi-Fi network", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    Text(networkName, color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(10.dp))
                    Text("Wi-Fi address", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    Text("$ipAddress:8989", color = Color.White, fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(14.dp))
                    Text("Pairing PIN", color = Color(0xFF8E91A0), fontSize = 14.sp)
                    Text(pairingPin.chunked(1).joinToString("  "), color = Color(0xFFBFC6FF), fontSize = 34.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
                    Spacer(Modifier.height(12.dp))
                    Text(status, color = Color(0xFFB6B7C2), fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Spacer(Modifier.width(44.dp))
        Column(
            modifier = Modifier.weight(0.8f),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.Start
        ) {
            Text("Connect over your local network", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(10.dp))
            Text("Keep the TV and laptop on the same Wi-Fi. If discovery is blocked, enter the address shown on the left and the four-digit PIN. A PC you allow to remember this TV can reconnect later without the PIN.", color = Color(0xFFB6B7C2), fontSize = 17.sp, lineHeight = 25.sp)
            Spacer(Modifier.height(18.dp))
            Text(
                if (trustedSenders.isEmpty()) "Trusted PCs: none yet" else "Trusted PCs: ${trustedSenders.joinToString(", ")}",
                color = Color.White, fontSize = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis
            )
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = onCheckUpdate) { Text("Check for TV app update") }
                if (trustedSenders.isNotEmpty()) Button(onClick = onForgetTrusted) { Text("Forget trusted PCs") }
            }
            if (updateStatus.isNotBlank()) {
                Spacer(Modifier.height(10.dp))
                Text(updateStatus, color = Color(0xFFBFC6FF), fontSize = 14.sp, lineHeight = 20.sp)
            }
            Spacer(Modifier.height(18.dp))
            Text("Protected streaming services may block screen capture. LanCast does not bypass DRM or HDCP.", color = Color(0xFF858897), fontSize = 13.sp, lineHeight = 19.sp)
        }
    }
}
