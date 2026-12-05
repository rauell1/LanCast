import { describe, expect, it } from "vitest";
import { parseUdpBeacon, readTxtValue } from "../electron/discovery";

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

  it("reads the stable receiver id used for trusted pairing", () => {
    const payload = JSON.stringify({ service: "lancast", version: 1, protocol: 2, id: "3f2a9c1e-77aa-4d1b-9e0c-1234567890ab", name: "TV", port: 8989 });
    expect(parseUdpBeacon(payload, "192.168.1.45")?.receiverId).toBe("3f2a9c1e-77aa-4d1b-9e0c-1234567890ab");
    const forged = JSON.stringify({ service: "lancast", version: 1, id: "bad id with spaces", port: 8989 });
    expect(parseUdpBeacon(forged, "192.168.1.45")?.receiverId).toBeUndefined();
  });
});

describe("mDNS TXT records", () => {
  it("extracts the receiver id from Buffer or string entries", () => {
    expect(readTxtValue([Buffer.from("proto=2"), Buffer.from("id=abcdef12-3456")], "id")).toBe("abcdef12-3456");
    expect(readTxtValue("id=receiver-xyz-1", "id")).toBe("receiver-xyz-1");
    expect(readTxtValue([Buffer.from("id=no spaces allowed")], "id")).toBeUndefined();
    expect(readTxtValue(undefined, "id")).toBeUndefined();
  });
});
