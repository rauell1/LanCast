import { createSocket, Socket } from "node:dgram";
import mdns from "multicast-dns";
import type { ReceiverDevice } from "../src/types";

type DeviceListener = (devices: ReceiverDevice[]) => void;

export class ReceiverDiscovery {
  private udp: Socket | null = null;
  private mdnsClient: ReturnType<typeof mdns> | null = null;
  private timer: NodeJS.Timeout | null = null;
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
      client.on("error", () => { /* UDP beacon/manual IP remain available. */ });
      client.query([{ name: "_lancast._tcp.local", type: "PTR" }]);
      this.timer = setInterval(() => {
        this.expireOldDevices();
        try { client.query([{ name: "_lancast._tcp.local", type: "PTR" }]); } catch { /* Socket may be closing. */ }
      }, 2_500);
    } catch { this.mdnsClient = null; }
  }

  stop(): void {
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
    const cutoff = Date.now() - 8_000;
    for (const [id, device] of this.devices) if (device.lastSeen < cutoff) this.devices.delete(id);
    this.publish();
  }

  private publish(): void {
    this.listener?.([...this.devices.values()].sort((a, b) => a.name.localeCompare(b.name)));
  }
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
