import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UpdateCheckResult } from "../src/types";

const REPO = "rauell1/LanCast";
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const TRUSTED_DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_INSTALLER_BYTES = 250 * 1024 * 1024;

export function parseSemver(version: string): [number, number, number] | null {
  const match = version.trim().replace(/^v/i, "").match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const next = parseSemver(candidate);
  const now = parseSemver(current);
  if (!next || !now) return false;
  for (let i = 0; i < 3; i++) {
    if (next[i] !== now[i]) return next[i] > now[i];
  }
  return false;
}

interface ReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
}

function pickWindowsAsset(assets: unknown): { name: string; url: string } | null {
  if (!Array.isArray(assets)) return null;
  const list = assets as ReleaseAsset[];
  const preferred = process.env.PORTABLE_EXECUTABLE_DIR
    ? (name: string) => /LanCast-Windows-Portable-.*\.exe$/i.test(name)
    : (name: string) => /LanCast-Windows-Setup-.*\.exe$/i.test(name);
  const fallback = (name: string) => /LanCast-Windows-.*\.exe$/i.test(name);

  for (const matcher of [preferred, fallback]) {
    const match = list.find((asset) =>
      typeof asset.name === "string" &&
      matcher(asset.name) &&
      typeof asset.browser_download_url === "string" &&
      asset.browser_download_url.startsWith(TRUSTED_DOWNLOAD_PREFIX),
    );
    if (match) return { name: match.name as string, url: match.browser_download_url as string };
  }
  return null;
}

export async function checkGitHubRelease(currentVersion: string, fetchImpl: typeof fetch = fetch): Promise<UpdateCheckResult> {
  try {
    const response = await fetchImpl(LATEST_RELEASE_API, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `LanCast-Sender/${currentVersion}`,
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: RELEASES_PAGE,
        downloadUrl: null,
        assetName: null,
        message: `Could not check GitHub Releases (HTTP ${response.status}).`,
      };
    }
    const data = (await response.json()) as { tag_name?: unknown; html_url?: unknown; assets?: unknown };
    const latest = typeof data.tag_name === "string" ? data.tag_name.replace(/^v/i, "") : null;
    const htmlUrl = typeof data.html_url === "string" && data.html_url.startsWith(`https://github.com/${REPO}/`)
      ? data.html_url
      : RELEASES_PAGE;
    const asset = pickWindowsAsset(data.assets);
    if (!latest) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: htmlUrl,
        downloadUrl: null,
        assetName: null,
        message: "No published releases found yet.",
      };
    }
    const updateAvailable = isNewerVersion(latest, currentVersion);
    return {
      currentVersion,
      latestVersion: latest,
      updateAvailable,
      releaseUrl: htmlUrl,
      downloadUrl: asset?.url ?? null,
      assetName: asset?.name ?? null,
      message: updateAvailable
        ? `LanCast ${latest} is available (you have ${currentVersion}).`
        : `LanCast ${currentVersion} is up to date.`,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: RELEASES_PAGE,
      downloadUrl: null,
      assetName: null,
      message: `Update check failed: ${detail}`,
    };
  }
}

export async function downloadReleaseAsset(
  downloadUrl: string,
  assetName: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!downloadUrl.startsWith(TRUSTED_DOWNLOAD_PREFIX)) {
    throw new Error("Update download URL is not from the official LanCast GitHub Releases.");
  }
  const safeName = (assetName || "LanCast-Update.exe").replace(/[^A-Za-z0-9._-]/g, "_");
  const targetDir = path.join(os.tmpdir(), "lancast-updates");
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, safeName);

  const response = await fetchImpl(downloadUrl, {
    headers: { "User-Agent": "LanCast-Sender" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_INSTALLER_BYTES) {
    throw new Error("Downloaded update file size is outside safe bounds.");
  }
  fs.writeFileSync(targetPath, Buffer.from(arrayBuffer));
  return targetPath;
}
