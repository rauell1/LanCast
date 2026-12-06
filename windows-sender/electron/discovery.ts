import { createSocket, Socket } from "node:dgram";
import net from "node:net";
import os from "node:os";
import mdns from "multicast-dns";
import { concatBytes, encodePacket, MESSAGE, parsePackets } from "../shared/protocol";
import type { ReceiverDevice } from "../src/types";

type DeviceListener = (devices: ReceiverDevice[]) => void;

const RECEIVER_PORT = 8989;
const PROBE_TIMEOUT_MS = 900;
const PROBE_CONCURRENCY = 64;
const SCAN_SENDER_ID = "lancast-scan-00000001";
const COMMON_UPSTREAM_SUBNETS = ["192.168.1", "192.168.0", "10.0.0", "192.168.2", "192.168.100"];
const VIRTUAL_ADAPTER = /vEthernet|WSL|Hyper-V|Docker|VMware|VirtualBox|Loopback|Tailscale|ZeroTier|WireGuard|NordLynx/i;

export class ReceiverDiscovery {
  private udp: Socket | null = null;
  private mdnsClient: ReturnType<typeof mdns> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private autoScanTimer: NodeJS.Timeout | null = null;
  private scanning = false;
  private readonly devices = new Map<string, ReceiverDevice>();
  private listener: DeviceListener | null = null;

  start(listener: DeviceListener): void {
    this.stop();
    this.listener = listener;
    try {
      this.udp = createSocket({ type: "udp4", reuseAddr: true });
      this.udp.on("message", (message, remote) => {
        const device = parseUdpBeacon(message.toString("utf8"), remote.address);
        if (device) this.remember(device);
      });
      this.udp.on("error", () => this.udp?.close());
      this.udp.bind(8988, "0.0.0.0", () => { this.udp?.setBroadcast(true); });
    } catch { this.udp = null; }

    try {
      const client = mdns();
      this.mdnsClient = client;
      client.on("response", (packet: any) => this.readMdnsResponse(packet));
      client.on("error", () => { /* UDP beacon/LAN scan/manual IP remain available. */ });
      client.query([{ name: "_lancast._tcp.local", type: "PTR" }]);
      this.timer = setInterval(() => {
        this.expireOldDevices();
        try { client.query([{ name: "_lancast._tcp.local", type: "PTR" }]); } catch { /* Socket may be closing. */ }
      }, 2_500);
    } catch { this.mdnsClient = null; }

    // If neither mDNS nor UDP broadcast found a TV within 1.5s, actively scan the local LAN subnet (works 100% offline).
    this.autoScanTimer = setTimeout(() => {
      this.autoScanTimer = null;
      if (this.devices.size === 0) void this.scanLan();
    }, 1_500);
  }

  /** Actively probes known hosts, local /24 subnet(s), and common upstream router subnets (double-NAT/mesh) on port 8989. */
  async scanLan(knownHosts: string[] = []): Promise<number> {
    if (this.scanning) return this.devices.size;
    this.scanning = true;
    try {
      const probeList = async (ips: string[]) => {
        let index = 0;
        const worker = async () => {
          while (index < ips.length) {
            const ip = ips[index++];
            const found = await probeReceiver(ip, RECEIVER_PORT);
            if (found) this.remember(found);
          }
        };
        const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, ips.length) }, () => worker());
        await Promise.all(workers);
      };

      // 1. Fast-path: probe any previously known TV IPs (and their /24 subnet first).
      const cleanKnown = [...new Set(knownHosts.map((h) => h.trim().replace(/:\d+$/, "")).filter(isIpv4))];
      if (cleanKnown.length > 0) await probeList(cleanKnown);

      // 2. Probe the laptop's own local /24 subnet(s).
      const { subnets: localSubnets, ownIps } = listLocalSubnets();
      const probedSubnets = new Set<string>();
      const localTargets: string[] = [];
      for (const prefix of localSubnets) {
        probedSubnets.add(prefix);
        for (let host = 1; host <= 254; host++) {
          const ip = `${prefix}.${host}`;
          if (!ownIps.has(ip) && !cleanKnown.includes(ip)) localTargets.push(ip);
        }
      }
      if (localTargets.length > 0) await probeList(localTargets);

      // 3. Double-NAT / mesh fallback: if no TV was found yet, scan common upstream home router subnets (e.g. 192.168.1.x when PC is on 10.0.0.x).
      if (this.devices.size === 0) {
        const extraSubnets = new Set<string>();
        for (const known of cleanKnown) {
          const prefix = known.split(".").slice(0, 3).join(".");
          if (!probedSubnets.has(prefix)) extraSubnets.add(prefix);
        }
        for (const common of COMMON_UPSTREAM_SUBNETS) {
          if (!probedSubnets.has(common)) extraSubnets.add(common);
        }
        for (const prefix of extraSubnets) {
          if (this.devices.size > 0) break;
          const targets: string[] = [];
          for (let host = 1; host <= 254; host++) {
            const ip = `${prefix}.${host}`;
            if (!ownIps.has(ip) && !cleanKnown.includes(ip)) targets.push(ip);
          }
          await probeList(targets);
        }
      }
      return this.devices.size;
    } finally {
      this.scanning = false;
    }
  }

  stop(): void {
    if (this.autoScanTimer) clearTimeout(this.autoScanTimer);
    this.autoScanTimer = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try { this.udp?.close(); } catch { /* Already closed. */ }
    this.udp = null;
    try { this.mdnsClient?.destroy(); } catch { /* Already destroyed. */ }
    this.mdnsClient = null;
    this.devices.clear();
    this.listener?.([]);
    this.listener = null;
  }

  private readMdnsResponse(packet: any): void {
    const records = [...(packet.answers ?? []), ...(packet.additionals ?? []), ...(packet.authorities ?? [])] as any[];
    const ptrs = records.filter((record) => record.type === "PTR" && String(record.name).toLowerCase() === "_lancast._tcp.local");
    for (const ptr of ptrs) {
      const instance = String(ptr.data ?? "");
      const srv = records.find((record) => record.type === "SRV" && String(record.name).toLowerCase() === instance.toLowerCase());
      if (!srv || !srv.data || !Number.isInteger(srv.data.port) || srv.data.port < 1 || srv.data.port > 65535) continue;
      const target = String(srv.data.target ?? "").toLowerCase();
      const addressRecord = records.find((record) => record.type === "A" && String(record.name).toLowerCase() === target);
      const ip = addressRecord?.data;
      if (typeof ip !== "string" || !isIpv4(ip)) continue;
      const label = instance.split(".")[0] ?? "";
      const name = label.split(String.fromCharCode(92) + "032").join(" ").replace(/[^a-z0-9 _-]/gi, "").slice(0, 80) || "LanCast TV";
      const port = Number(srv.data.port);
      const txt = records.find((record) => record.type === "TXT" && String(record.name).toLowerCase() === instance.toLowerCase());
      const receiverId = readTxtValue(txt?.data, "id");
      this.remember({ id: `${ip}:${port}`, name, ip, port, source: "mDNS", lastSeen: Date.now(), ...(receiverId ? { receiverId } : {}) });
    }
  }

  private remember(device: ReceiverDevice): void {
    const previous = this.devices.get(device.id);
    if (!device.receiverId && previous?.receiverId) device = { ...device, receiverId: previous.receiverId };
    this.devices.set(device.id, device);
    this.publish();
  }

  private expireOldDevices(): void {
    const now = Date.now();
    for (const [id, device] of this.devices) {
      const ttl = device.source === "LAN" ? 45_000 : 8_000;
      if (now - device.lastSeen > ttl) this.devices.delete(id);
    }
    this.publish();
  }

  private publish(): void {
    this.listener?.([...this.devices.values()].sort((a, b) => a.name.localeCompare(b.name)));
  }
}

function listLocalSubnets(): { subnets: string[]; ownIps: Set<string> } {
  const physicalSubnets: string[] = [];
  const otherSubnets: string[] = [];
  const seen = new Set<string>();
  const ownIps = new Set<string>();
  const interfaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(interfaces)) {
    const isVirtual = VIRTUAL_ADAPTER.test(name);
    for (const info of entries ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      const parts = info.address.split(".").map(Number);
      const [first, second] = parts;
      const isPrivate = first === 10 || (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127);
      if (!isPrivate) continue;
      ownIps.add(info.address);
      const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
      if (seen.has(prefix)) continue;
      seen.add(prefix);
      if (isVirtual) otherSubnets.push(prefix);
      else physicalSubnets.push(prefix);
    }
  }
  return { subnets: [...physicalSubnets, ...otherSubnets].slice(0, 3), ownIps };
}

function probeReceiver(ip: string, port: number): Promise<ReceiverDevice | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    let buffer: Uint8Array = new Uint8Array(0);
    const finish = (device: ReceiverDevice | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(device);
    };
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    socket.once("error", () => finish(null));
    socket.once("close", () => finish(null));
    socket.once("connect", () => {
      const hello = new TextEncoder().encode(JSON.stringify({ protocol: 2, senderId: SCAN_SENDER_ID, senderName: "LanCast Scan" }));
      socket.write(Buffer.from(encodePacket({ type: MESSAGE.HELLO, flags: 0, timestampUs: 0, payload: hello })));
    });
    socket.on("data", (chunk) => {
      try {
        buffer = concatBytes(buffer, new Uint8Array(chunk));
        const parsed = parsePackets(buffer);
        buffer = parsed.remainder;
        for (const packet of parsed.packets) {
          if (packet.type === MESSAGE.PAIR_INFO) {
            const info = JSON.parse(new TextDecoder().decode(packet.payload)) as Record<string, unknown>;
            const receiverId = typeof info.receiverId === "string" && RECEIVER_ID.test(info.receiverId) ? info.receiverId : undefined;
            const name = typeof info.receiverName === "string" && info.receiverName.trim() ? info.receiverName.trim().slice(0, 80) : `LanCast TV (${ip})`;
            finish({
              id: `${ip}:${port}`,
              name,
              ip,
              port,
              source: "LAN",
              lastSeen: Date.now(),
              ...(receiverId ? { receiverId } : {}),
            });
            return;
          }
        }
      } catch {
        finish(null);
      }
    });
    socket.connect(port, ip);
  });
}

export function parseUdpBeacon(message: string, remoteAddress: string, now = Date.now()): ReceiverDevice | null {
  try {
    const value = JSON.parse(message) as Record<string, unknown>;
    if (value.service !== "lancast" || value.version !== 1) return null;
    const ip = isIpv4(remoteAddress) ? remoteAddress : typeof value.ip === "string" ? value.ip : remoteAddress;
    const port = Number(value.port);
    if (!isIpv4(ip) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
    const receiverId = typeof value.id === "string" && RECEIVER_ID.test(value.id) ? value.id : undefined;
    return {
      id: `${ip}:${port}`,
      name: typeof value.name === "string" ? value.name.slice(0, 80) : "LanCast TV",
      ip,
      port,
      source: "UDP",
      lastSeen: now,
      ...(receiverId ? { receiverId } : {}),
    };
  } catch { return null; }
}

const RECEIVER_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Reads key=value from an mDNS TXT record (an array of Buffers or strings). */
export function readTxtValue(data: unknown, key: string): string | undefined {
  const entries = Array.isArray(data) ? data : data === undefined ? [] : [data];
  for (const entry of entries) {
    const text = Buffer.isBuffer(entry) ? entry.toString("utf8") : typeof entry === "string" ? entry : "";
    const separator = text.indexOf("=");
    if (separator > 0 && text.slice(0, separator).toLowerCase() === key) {
      const value = text.slice(separator + 1);
      return RECEIVER_ID.test(value) ? value : undefined;
    }
  }
  return undefined;
}

function isIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
}
