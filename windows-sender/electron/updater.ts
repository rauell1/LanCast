import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UpdateCheckResult, UpdateProgress } from "../src/types";

const REPO = "rauell1/LanCast";
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;

/**
 * True only when `url`, after the URL parser resolves `..`, `%2e` and the like, is https on
 * `origin` with a path under `pathPrefix`. A raw `startsWith` check is not enough:
 * `.../releases/download/../../../other/repo/...` passes it but fetches another repository.
 */
export function isTrustedUrl(url: string, origin: string, pathPrefix: string): boolean {
  if (typeof url !== "string" || url.includes(String.fromCharCode(92)) || ["%2e", "%2f", "%5c"].some((encoded) => url.toLowerCase().includes(encoded))) return false;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return false; }
  return parsed.protocol === "https:" && parsed.origin === origin && !parsed.username && !parsed.password && parsed.pathname.startsWith(pathPrefix);
}

const DOWNLOAD_PREFIX = `/${REPO}/releases/download/`;
const isTrustedDownloadUrl = (url: string) => isTrustedUrl(url, "https://github.com", DOWNLOAD_PREFIX);
const CHECKSUMS_FILE = "SHA256SUMS.txt";
const MAX_CHECKSUMS_BYTES = 64 * 1024;

/**
 * For a trusted asset URL `.../releases/download/<tag>/<file>`, the file name and the
 * SHA256SUMS.txt of the same release. Null for anything else, such as a nested path.
 */
export function releaseChecksumSource(downloadUrl: string): { fileName: string; checksumUrl: string } | null {
  if (!isTrustedDownloadUrl(downloadUrl)) return null;
  const { pathname } = new URL(downloadUrl);
  const parts = pathname.slice(DOWNLOAD_PREFIX.length).split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [tag, file] = parts;
  let fileName: string;
  try { fileName = decodeURIComponent(file); } catch { return null; }
  if (fileName === CHECKSUMS_FILE) return null;
  return { fileName, checksumUrl: `https://github.com${DOWNLOAD_PREFIX}${tag}/${CHECKSUMS_FILE}` };
}

/** Parses `sha256sum` output (`<hex>  ./name` or `<hex> *name`) into lower-case hashes by file name. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](?:\.\/)?(.+)$/.exec(line.trim());
    if (match) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

async function fetchExpectedSha256(checksumUrl: string, fileName: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(checksumUrl, {
    headers: { "User-Agent": "LanCast-Sender" },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not fetch ${CHECKSUMS_FILE} for this release (HTTP ${response.status}), so the update was not run.`);
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_CHECKSUMS_BYTES) throw new Error(`${CHECKSUMS_FILE} is larger than expected, so the update was not run.`);
  const expected = parseChecksums(Buffer.from(body).toString("utf8")).get(fileName);
  if (!expected) throw new Error(`${CHECKSUMS_FILE} has no entry for ${fileName}, so the update was not run.`);
  return expected;
}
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
      isTrustedDownloadUrl(asset.browser_download_url),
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
    const data = (await response.json()) as { tag_name?: unknown; html_url?: unknown; assets?: unknown; body?: unknown };
    const latest = typeof data.tag_name === "string" ? data.tag_name.replace(/^v/i, "") : null;
    const htmlUrl = typeof data.html_url === "string" && data.html_url.startsWith(`https://github.com/${REPO}/`)
      ? data.html_url
      : RELEASES_PAGE;
    const releaseNotes = typeof data.body === "string"
      ? data.body
          .replace(/[#*_`]/g, "")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 4)
          .join(" · ")
          .slice(0, 280) || null
      : null;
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
      releaseNotes,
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
  onProgress: (progress: UpdateProgress) => void = () => undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!isTrustedDownloadUrl(downloadUrl)) {
    throw new Error("Update download URL is not from the official LanCast GitHub Releases.");
  }
  const source = releaseChecksumSource(downloadUrl);
  if (!source) throw new Error("Update download URL is not a LanCast release file.");
  const safeName = (assetName || "LanCast-Update.exe").replace(/[^A-Za-z0-9._-]/g, "_");
  const targetDir = path.join(os.tmpdir(), "lancast-updates");
  fs.mkdirSync(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, safeName);
  const partPath = `${targetPath}.part`;

  onProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0, status: "Fetching the release checksums…" });
  const expectedSha256 = await fetchExpectedSha256(source.checksumUrl, source.fileName, fetchImpl);
  onProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0, status: `Connecting to download ${safeName}…` });
  const response = await fetchImpl(downloadUrl, {
    headers: { "User-Agent": "LanCast-Sender" },
    redirect: "follow",
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}).`);
  const totalBytes = Number(response.headers.get("content-length") || 0);
  if (totalBytes > MAX_INSTALLER_BYTES) throw new Error("Update file exceeds safe size limit.");

  let downloadedBytes = 0;
  let lastEmit = 0;
  const hash = createHash("sha256");
  const out = fs.createWriteStream(partPath);
  try {
    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        downloadedBytes += value.byteLength;
        if (downloadedBytes > MAX_INSTALLER_BYTES) throw new Error("Update file exceeded safe size limit.");
        hash.update(value);
        if (!out.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => out.once("drain", resolve));
        }
        const now = Date.now();
        if (now - lastEmit >= 120) {
          lastEmit = now;
          const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : null;
          const mb = (downloadedBytes / (1024 * 1024)).toFixed(1);
          const totalMb = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : " MB";
          onProgress({
            percent,
            downloadedBytes,
            totalBytes,
            status: percent !== null ? `Downloading ${safeName}… ${percent}% (${mb}${totalMb})` : `Downloading ${safeName}… ${mb} MB`,
          });
        }
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      downloadedBytes = buf.byteLength;
      if (downloadedBytes === 0 || downloadedBytes > MAX_INSTALLER_BYTES) throw new Error("Downloaded update file size is outside safe bounds.");
      hash.update(buf);
      out.write(buf);
    }
    await new Promise<void>((resolve, reject) => {
      out.end();
      out.on("finish", resolve);
      out.on("error", reject);
    });
    if (downloadedBytes === 0) throw new Error("Downloaded update file was empty.");
    if (hash.digest("hex") !== expectedSha256) {
      throw new Error(`The downloaded ${safeName} does not match ${CHECKSUMS_FILE} from the release, so it was deleted and not run.`);
    }
    fs.renameSync(partPath, targetPath);
    onProgress({ percent: 100, downloadedBytes, totalBytes: totalBytes || downloadedBytes, status: `Launching ${safeName}…` });
    return targetPath;
  } catch (error) {
    try { out.destroy(); } catch { /* Ignore */ }
    try { fs.rmSync(partPath, { force: true }); } catch { /* Ignore */ }
    throw error;
  }
}
