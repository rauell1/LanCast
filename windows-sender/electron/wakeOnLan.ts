import dgram from "node:dgram";
import { buildWolMagicPacket, isPrivateLanIpv4 } from "../shared/qrPairing";

const WOL_PORT = 9;

/**
 * Broadcasts a 102-byte IEEE 802.3 Wake-on-LAN magic packet over UDP port 9
 * to wake a sleeping Android TV or set-top box before establishing a cast session.
 */
export function sendWakeOnLan(macAddress: string, broadcastHost = "255.255.255.255"): Promise<void> {
  if (broadcastHost !== "255.255.255.255" && !isPrivateLanIpv4(broadcastHost)) {
    return Promise.reject(new Error("Wake-on-LAN target must be a local broadcast or private LAN address."));
  }
  const packet = Buffer.from(buildWolMagicPacket(macAddress));
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    socket.once("error", (err) => {
      try { socket.close(); } catch { /* Ignore */ }
      reject(err);
    });
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        socket.send(packet, 0, packet.length, WOL_PORT, broadcastHost, (err) => {
          try { socket.close(); } catch { /* Ignore */ }
          if (err) reject(err);
          else resolve();
        });
      } catch (err) {
        try { socket.close(); } catch { /* Ignore */ }
        reject(err);
      }
    });
  });
}
