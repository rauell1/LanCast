import { describe, expect, it } from "vitest";
import { findLanCastReceiverPackage } from "../electron/adbBridge";

describe("ADB-installed receiver package detection", () => {
  it("prefers the stable package when both release and debug builds are installed", () => {
    expect(findLanCastReceiverPackage("package:com.lancast.tv.debug\npackage:com.lancast.tv\n"))
      .toBe("com.lancast.tv");
  });

  it("also launches debug APKs and reports when no receiver is installed", () => {
    expect(findLanCastReceiverPackage("package:com.lancast.tv.debug\r\n"))
      .toBe("com.lancast.tv.debug");
    expect(findLanCastReceiverPackage("package:com.other.app\n")).toBeNull();
  });
});
