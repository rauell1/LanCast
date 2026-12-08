import { describe, expect, it } from "vitest";
import { checkGitHubRelease, isNewerVersion, parseSemver } from "../electron/updater";

describe("GitHub release updater", () => {
  it("parses and compares semantic versions", () => {
    expect(parseSemver("v1.2.0")).toEqual([1, 2, 0]);
    expect(parseSemver("1.2.3-beta.1")).toEqual([1, 2, 3]);
    expect(isNewerVersion("1.2.0", "1.1.0")).toBe(true);
    expect(isNewerVersion("1.2.0", "1.2.0")).toBe(false);
    expect(isNewerVersion("1.1.9", "1.2.0")).toBe(false);
  });

  it("detects when a newer GitHub release is available", async () => {
    const fakeFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v1.3.0",
        html_url: "https://github.com/rauell1/LanCast/releases/tag/v1.3.0",
        body: "## What's Changed\n- Smooth 60 FPS video pacing\n- Lossless audio",
        assets: [
          {
            name: "LanCast-Windows-Setup-1.3.0.exe",
            browser_download_url: "https://github.com/rauell1/LanCast/releases/download/v1.3.0/LanCast-Windows-Setup-1.3.0.exe",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const result = await checkGitHubRelease("1.2.0", fakeFetch);
    expect(result.updateAvailable).toBe(true);
    expect(result.latestVersion).toBe("1.3.0");
    expect(result.releaseUrl).toBe("https://github.com/rauell1/LanCast/releases/tag/v1.3.0");
    expect(result.assetName).toBe("LanCast-Windows-Setup-1.3.0.exe");
    expect(result.downloadUrl).toBe("https://github.com/rauell1/LanCast/releases/download/v1.3.0/LanCast-Windows-Setup-1.3.0.exe");
    expect(result.releaseNotes).toContain("Smooth 60 FPS video pacing");
  });
});
