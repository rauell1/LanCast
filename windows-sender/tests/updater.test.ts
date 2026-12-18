import { describe, expect, it } from "vitest";
import { checkGitHubRelease, isNewerVersion, parseSemver, isTrustedUrl, downloadReleaseAsset } from "../electron/updater";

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

  it("only trusts LanCast release downloads after URL normalisation", () => {
    const trusted = (url: string) => isTrustedUrl(url, "https://github.com", "/rauell1/LanCast/releases/download/");
    expect(trusted("https://github.com/rauell1/LanCast/releases/download/v2.0.5/LanCast-Windows-Setup-2.0.5.exe")).toBe(true);
    // Each of these starts with the trusted prefix as a raw string, but points somewhere else.
    expect(trusted("https://github.com/rauell1/LanCast/releases/download/../../../attacker/repo/releases/download/v1/evil.exe")).toBe(false);
    expect(trusted("https://github.com/rauell1/LanCast/releases/download/%2e%2e/%2e%2e/%2e%2e/attacker/x.exe")).toBe(false);
    expect(trusted("https://github.com/rauell1/LanCast/releases/download/..%2f..%2f../attacker/x.exe")).toBe(false);
    expect(trusted(String.raw`https://github.com/rauell1/LanCast/releases/download/..\..\..\attacker/x.exe`)).toBe(false);
    expect(trusted("https://github.com@evil.example/rauell1/LanCast/releases/download/v1/x.exe")).toBe(false);
    expect(trusted("http://github.com/rauell1/LanCast/releases/download/v1/x.exe")).toBe(false);
    expect(trusted("https://github.com.evil.example/rauell1/LanCast/releases/download/v1/x.exe")).toBe(false);
    expect(trusted("not a url")).toBe(false);
  });

  it("refuses to download from a look-alike URL", async () => {
    let fetched = false;
    const fakeFetch = (async () => { fetched = true; return new Response("x"); }) as unknown as typeof fetch;
    await expect(downloadReleaseAsset("https://github.com/rauell1/LanCast/releases/download/../../../attacker/r/releases/download/v1/evil.exe", "evil.exe", () => undefined, fakeFetch))
      .rejects.toThrow(/official LanCast GitHub Releases/);
    expect(fetched).toBe(false);
  });
});
