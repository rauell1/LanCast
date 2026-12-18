package com.lancast.tv.discovery

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import com.lancast.tv.server.CastReceiverServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface

class NsdBroadcaster(
    context: Context,
    private val receiverId: String,
    private val deviceNameProvider: () -> String = { "LanCast ${Build.MODEL.take(32)}" },
    private val onStatus: (String) -> Unit
) {
    private val appContext = context.applicationContext
    private val nsdManager = appContext.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var beaconJob: Job? = null
    private var registrationListener: NsdManager.RegistrationListener? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    @Volatile private var running = false

    @Synchronized
    fun start() {
        if (running) return
        running = true
        val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        try {
            multicastLock = wifi.createMulticastLock("LanCastDiscovery").apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { }

        val info = NsdServiceInfo().apply {
            serviceName = deviceNameProvider().take(48).ifBlank { "LanCast-${Build.MODEL.take(32)}" }
            serviceType = SERVICE_TYPE
            port = CastReceiverServer.PORT
            try {
                setAttribute("id", receiverId)
                setAttribute("proto", "2")
            } catch (_: Exception) { }
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) { onStatus("LAN discovery active") }
            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                onStatus("mDNS registration unavailable; manual IP still works")
            }
            // Unregistering only happens on shutdown, when there is no one left to tell.
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) = Unit
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) = Unit
        }
        registrationListener = listener
        try { nsdManager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener) }
        catch (_: Exception) { onStatus("mDNS registration unavailable; manual IP still works") }

        beaconJob = scope.launch {
            while (isActive && running) {
                try { sendBeacon() } catch (_: Exception) { }
                delay(1_000)
            }
        }
    }

    @Synchronized
    fun stop() {
        if (!running) return
        running = false
        beaconJob?.cancel()
        beaconJob = null
        registrationListener?.let { try { nsdManager.unregisterService(it) } catch (_: Exception) { } }
        registrationListener = null
        try { if (multicastLock?.isHeld == true) multicastLock?.release() } catch (_: RuntimeException) { }
        multicastLock = null
    }

    @Synchronized
    fun restart() {
        stop()
        start()
    }

    private fun sendBeacon() {
        val link = LocalNetworkInfo.findLocalIpv4(appContext) ?: return
        val payload = JSONObject()
            .put("service", "lancast")
            .put("version", 1)
            .put("protocol", 2)
            .put("id", receiverId)
            .put("name", deviceNameProvider().take(48))
            .put("ip", link.address.hostAddress)
            .put("port", CastReceiverServer.PORT)
            .toString()
            .toByteArray(Charsets.UTF_8)
        DatagramSocket().use { socket ->
            socket.broadcast = true
            val targets = linkedSetOf<InetAddress>(InetAddress.getByName("255.255.255.255"))
            link.broadcast?.let { targets.add(it) }
            for (target in targets) {
                try { socket.send(DatagramPacket(payload, payload.size, target, BEACON_PORT)) } catch (_: Exception) { }
            }
        }
    }

    companion object {
        const val BEACON_PORT = 8988
        const val SERVICE_TYPE = "_lancast._tcp."
    }
}
