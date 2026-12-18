import { describe, expect, it } from "vitest";
import { parseSmokeTarget } from "../electron/smokeTest";

describe("parseSmokeTarget", () => {
  it("accepts a loopback host, port and four-digit PIN", () => {
    expect(parseSmokeTarget("127.0.0.1:8989:1234")).toEqual({ host: "127.0.0.1", port: 8989, pin: "1234" });
    expect(parseSmokeTarget("localhost:5000:0000")).toEqual({ host: "127.0.0.1", port: 5000, pin: "0000" });
  });

  it("is off when the variable is missing or malformed", () => {
    expect(parseSmokeTarget(undefined)).toBeNull();
    expect(parseSmokeTarget("")).toBeNull();
    expect(parseSmokeTarget("127.0.0.1:8989")).toBeNull();
    expect(parseSmokeTarget("127.0.0.1:8989:12345")).toBeNull();
    expect(parseSmokeTarget("127.0.0.1:0:1234")).toBeNull();
    expect(parseSmokeTarget("127.0.0.1:70000:1234")).toBeNull();
  });

  it("refuses any host that is not this machine", () => {
    expect(parseSmokeTarget("192.168.1.20:8989:1234")).toBeNull();
    expect(parseSmokeTarget("tv.example.com:8989:1234")).toBeNull();
    expect(parseSmokeTarget("127.0.0.2:8989:1234")).toBeNull();
  });
});
