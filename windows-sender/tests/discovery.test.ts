import { describe, expect, it } from "vitest";
import { parseUdpBeacon } from "../electron/discovery";

describe("UDP receiver beacon parser", () => {
  it("accepts a valid LanCast receiver and bounds the advertised name", () => {
    const payload = JSON.stringify({ service: "lancast", version: 1, name: "Living room TV", ip: "192.168.1.45", port: 8989 });
    expect(parseUdpBeacon(payload, "192.168.1.45", 123)).toEqual({
      id: "192.168.1.45:8989", name: "Living room TV", ip: "192.168.1.45", port: 8989, source: "UDP", lastSeen: 123,
    });
  });

  it("rejects unrelated and malformed beacons", () => {
    expect(parseUdpBeacon("not json", "192.168.1.1")).toBeNull();
    expect(parseUdpBeacon(JSON.stringify({ service: "other", port: 8989 }), "192.168.1.1")).toBeNull();
    expect(parseUdpBeacon(JSON.stringify({ service: "lancast", version: 2, ip: "192.168.1.2", port: 8989 }), "192.168.1.1")).toBeNull();
    expect(parseUdpBeacon(JSON.stringify({ service: "lancast", version: 1, ip: "999.0.0.1", port: 8989 }), "999.0.0.1")).toBeNull();
    expect(parseUdpBeacon(JSON.stringify({ service: "lancast", version: 1, ip: "192.168.1.2", port: 65536 }), "192.168.1.1")).toBeNull();
    const forgedIp = JSON.stringify({ service: "lancast", version: 1, ip: "8.8.8.8", port: 8989 });
    expect(parseUdpBeacon(forgedIp, "192.168.1.9")?.ip).toBe("192.168.1.9");
  });
});
