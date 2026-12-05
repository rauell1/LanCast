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

class NsdBroadcaster(context: Context, private val receiverId: String, private val onStatus: (String) -> Unit) {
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
            serviceName = "LanCast-${Build.MODEL.take(32)}"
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
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) { }
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { }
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

    private fun sendBeacon() {
        val address = localIpv4() ?: return
        val payload = JSONObject()
            .put("service", "lancast")
            .put("version", 1)
            .put("protocol", 2)
            .put("id", receiverId)
            .put("name", "LanCast ${Build.MODEL.take(32)}")
            .put("ip", address.hostAddress)
            .put("port", CastReceiverServer.PORT)
            .toString()
            .toByteArray(Charsets.UTF_8)
        DatagramSocket().use { socket ->
            socket.broadcast = true
            socket.send(DatagramPacket(payload, payload.size, InetAddress.getByName("255.255.255.255"), BEACON_PORT))
        }
    }

    private fun localIpv4(): Inet4Address? {
        return try {
            NetworkInterface.getNetworkInterfaces()?.toList()
                ?.asSequence()
                ?.filter { it.isUp && !it.isLoopback }
                ?.flatMap { it.inetAddresses.toList().asSequence() }
                ?.filterIsInstance<Inet4Address>()
                ?.firstOrNull { it.isSiteLocalAddress && !it.isLoopbackAddress }
        } catch (_: Exception) { null }
    }

    companion object {
        const val BEACON_PORT = 8988
        const val SERVICE_TYPE = "_lancast._tcp."
    }
}
