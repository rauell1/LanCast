import { describe, expect, it } from "vitest";
import { isLocalAddress } from "../electron/castSession";

describe("LAN address guard", () => {
  it("permits private, link-local, loopback, and USB-forward addresses", () => {
    for (const address of ["192.168.1.20", "10.1.2.3", "172.20.4.5", "169.254.2.7", "127.0.0.1", "::1", "fd00::1", "fe80::2"]) {
      expect(isLocalAddress(address), address).toBe(true);
    }
  });

  it("rejects public addresses and hostnames so the PIN is not sent off-LAN", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "example.com", "localhost"]) {
      expect(isLocalAddress(address), address).toBe(false);
    }
  });
});
