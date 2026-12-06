import type { UpdateCheckResult } from "../src/types";

const REPO = "rauell1/LanCast";
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;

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
        message: `Could not check GitHub Releases (HTTP ${response.status}).`,
      };
    }
    const data = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    const latest = typeof data.tag_name === "string" ? data.tag_name.replace(/^v/i, "") : null;
    const htmlUrl = typeof data.html_url === "string" && data.html_url.startsWith(`https://github.com/${REPO}/`)
      ? data.html_url
      : RELEASES_PAGE;
    if (!latest) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: htmlUrl,
        message: "No published releases found yet.",
      };
    }
    const updateAvailable = isNewerVersion(latest, currentVersion);
    return {
      currentVersion,
      latestVersion: latest,
      updateAvailable,
      releaseUrl: htmlUrl,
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
      message: `Update check failed: ${detail}`,
    };
  }
}
