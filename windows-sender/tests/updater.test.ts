import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import {
  checkGitHubRelease,
  downloadReleaseAsset,
  isNewerVersion,
  isTrustedUrl,
  parseChecksums,
  parseSemver,
  releaseChecksumSource,
} from "../electron/updater";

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

  const setupUrl = "https://github.com/rauell1/LanCast/releases/download/v9.9.9/LanCast-Windows-Setup-9.9.9.exe";
  const sumsUrl = "https://github.com/rauell1/LanCast/releases/download/v9.9.9/SHA256SUMS.txt";
  const installer = Buffer.from("pretend installer bytes");
  const sha = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
  const fakeRelease = (sums: string | null, file: Buffer = installer) => {
    const requested: string[] = [];
    const fetchImpl = (async (url: string) => {
      requested.push(url);
      if (url === sumsUrl) return sums === null ? new Response("missing", { status: 404 }) : new Response(sums);
      if (url === setupUrl) return new Response(file);
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    return { fetchImpl, requested };
  };

  it("finds the checksum file of the same release", () => {
    expect(releaseChecksumSource(setupUrl)).toEqual({ fileName: "LanCast-Windows-Setup-9.9.9.exe", checksumUrl: sumsUrl });
    expect(releaseChecksumSource("https://github.com/rauell1/LanCast/releases/download/v1/a/b.exe")).toBeNull();
    expect(releaseChecksumSource(sumsUrl)).toBeNull();
    expect(releaseChecksumSource("https://example.com/rauell1/LanCast/releases/download/v1/x.exe")).toBeNull();
  });

  it("parses sha256sum output", () => {
    const a = "a".repeat(64);
    const B = "B".repeat(64);
    const sums = parseChecksums(`${a}  ./LanCast-Windows-Setup-9.9.9.exe\r\n${B} *Other.apk\nnot a checksum line\n`);
    expect(sums.get("LanCast-Windows-Setup-9.9.9.exe")).toBe(a);
    expect(sums.get("Other.apk")).toBe("b".repeat(64));
    expect(sums.size).toBe(2);
  });

  it("keeps an update that matches SHA256SUMS.txt", async () => {
    const { fetchImpl, requested } = fakeRelease(`${sha(installer)}  ./LanCast-Windows-Setup-9.9.9.exe\n`);
    const file = await downloadReleaseAsset(setupUrl, "LanCast-Windows-Setup-9.9.9.exe", () => undefined, fetchImpl);
    expect(fs.readFileSync(file)).toEqual(installer);
    expect(requested).toEqual([sumsUrl, setupUrl]);
    fs.rmSync(file, { force: true });
  });

  it("deletes and refuses an update that does not match", async () => {
    const { fetchImpl } = fakeRelease(`${sha(Buffer.from("something else"))}  ./LanCast-Windows-Setup-9.9.9.exe\n`);
    await expect(downloadReleaseAsset(setupUrl, "Mismatch-Test.exe", () => undefined, fetchImpl)).rejects.toThrow(/does not match SHA256SUMS/);
    const dir = await import("node:os").then((os) => os.tmpdir());
    expect(fs.existsSync(`${dir}/lancast-updates/Mismatch-Test.exe`)).toBe(false);
    expect(fs.existsSync(`${dir}/lancast-updates/Mismatch-Test.exe.part`)).toBe(false);
  });

  it("refuses to download when the checksum file is missing or has no entry", async () => {
    const missing = fakeRelease(null);
    await expect(downloadReleaseAsset(setupUrl, "x.exe", () => undefined, missing.fetchImpl)).rejects.toThrow(/Could not fetch SHA256SUMS/);
    expect(missing.requested).toEqual([sumsUrl]);
    const noEntry = fakeRelease(`${"c".repeat(64)}  ./LanCast-TV-universal.apk\n`);
    await expect(downloadReleaseAsset(setupUrl, "x.exe", () => undefined, noEntry.fetchImpl)).rejects.toThrow(/no entry for LanCast-Windows-Setup-9.9.9.exe/);
    expect(noEntry.requested).toEqual([sumsUrl]);
  });
});
