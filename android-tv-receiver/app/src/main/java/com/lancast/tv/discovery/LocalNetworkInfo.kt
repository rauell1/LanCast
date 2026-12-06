package com.lancast.tv.discovery

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface

/**
 * Reliable LAN IPv4 and broadcast address discovery across Android 5.1 through Android 15.
 * Uses ConnectivityManager LinkProperties first because Android 11+ SELinux policies
 * frequently restrict NetworkInterface.getNetworkInterfaces().
 */
object LocalNetworkInfo {
    data class Ipv4Link(val address: Inet4Address, val broadcast: Inet4Address?)

    fun findLocalIpv4(context: Context): Ipv4Link? {
        fromConnectivityManager(context)?.let { return it }
        fromWifiManager(context)?.let { return it }
        fromNetworkInterfaces()?.let { return it }
        return null
    }

    fun networkSummary(context: Context): String {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && cm != null) {
            val caps = cm.getNetworkCapabilities(cm.activeNetwork)
            if (caps != null) {
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "Ethernet (LAN)"
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "Wi-Fi (LAN)"
            }
        }
        return "Local network"
    }

    private fun fromConnectivityManager(context: Context): Ipv4Link? {
        val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
        val candidates = mutableListOf<android.net.Network>()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            cm.activeNetwork?.let { candidates.add(it) }
        }
        @Suppress("DEPRECATION")
        try {
            cm.allNetworks.forEach { net -> if (net !in candidates) candidates.add(net) }
        } catch (_: Exception) { }

        for (network in candidates) {
            val caps = try { cm.getNetworkCapabilities(network) } catch (_: Exception) { null }
            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue
            val linkProps = try { cm.getLinkProperties(network) } catch (_: Exception) { null } ?: continue
            for (linkAddr in linkProps.linkAddresses) {
                val addr = linkAddr.address
                if (addr is Inet4Address && !addr.isLoopbackAddress && isPrivateOrLinkLocal(addr)) {
                    val broadcast = directedBroadcast(addr, linkAddr.prefixLength)
                    return Ipv4Link(addr, broadcast)
                }
            }
        }
        return null
    }

    @Suppress("DEPRECATION")
    private fun fromWifiManager(context: Context): Ipv4Link? {
        return try {
            val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
            val rawIp = wifi.connectionInfo?.ipAddress ?: 0
            if (rawIp == 0) return null
            val bytes = byteArrayOf(
                (rawIp and 0xff).toByte(),
                ((rawIp ushr 8) and 0xff).toByte(),
                ((rawIp ushr 16) and 0xff).toByte(),
                ((rawIp ushr 24) and 0xff).toByte()
            )
            val addr = InetAddress.getByAddress(bytes) as? Inet4Address ?: return null
            if (addr.isLoopbackAddress || !isPrivateOrLinkLocal(addr)) return null
            Ipv4Link(addr, directedBroadcast(addr, 24))
        } catch (_: Exception) { null }
    }

    private fun fromNetworkInterfaces(): Ipv4Link? {
        return try {
            val interfaces = NetworkInterface.getNetworkInterfaces()?.toList() ?: return null
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (ifaceAddr in iface.interfaceAddresses) {
                    val addr = ifaceAddr.address
                    if (addr is Inet4Address && !addr.isLoopbackAddress && isPrivateOrLinkLocal(addr)) {
                        val bcast = (ifaceAddr.broadcast as? Inet4Address)
                            ?: directedBroadcast(addr, ifaceAddr.networkPrefixLength.toInt())
                        return Ipv4Link(addr, bcast)
                    }
                }
            }
            null
        } catch (_: Exception) { null }
    }

    private fun isPrivateOrLinkLocal(addr: Inet4Address): Boolean {
        if (addr.isSiteLocalAddress || addr.isLinkLocalAddress) return true
        val b = addr.address
        val first = b[0].toInt() and 0xff
        val second = b[1].toInt() and 0xff
        // Include CGNAT 100.64.0.0/10 just in case a mesh router uses it locally.
        return first == 100 && second in 64..127
    }

    fun directedBroadcast(addr: Inet4Address, prefixLength: Int): Inet4Address? {
        if (prefixLength !in 1..30) return null
        return try {
            val ip = addr.address
            val ipInt = ((ip[0].toInt() and 0xff) shl 24) or
                ((ip[1].toInt() and 0xff) shl 16) or
                ((ip[2].toInt() and 0xff) shl 8) or
                (ip[3].toInt() and 0xff)
            val mask = (-1) shl (32 - prefixLength)
            val bcastInt = ipInt or mask.inv()
            val bytes = byteArrayOf(
                ((bcastInt ushr 24) and 0xff).toByte(),
                ((bcastInt ushr 16) and 0xff).toByte(),
                ((bcastInt ushr 8) and 0xff).toByte(),
                (bcastInt and 0xff).toByte()
            )
            InetAddress.getByAddress(bytes) as? Inet4Address
        } catch (_: Exception) { null }
    }
}
