import { useCallback, useEffect, useState } from "react";
import type { UpdateCheckResult, UpdateProgress } from "../types";
import { messageOf } from "./errors";

/** Update check, download progress and install, plus a silent check on launch. */
export function useUpdates(setNotice: (message: string) => void) {
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);

  useEffect(() => {
    const stopUpdateProgress = window.lancast.system.onUpdateProgress((progress) => setUpdateProgress(progress));
    // Silently check GitHub Releases on startup so updates surface automatically.
    void window.lancast.system
      .checkForUpdates()
      .then((result) => {
        if (result.updateAvailable) setUpdateResult(result);
      })
      .catch(() => undefined);
    return stopUpdateProgress;
  }, []);

  const checkUpdates = useCallback(async () => {
    setCheckingUpdate(true);
    try {
      const result = await window.lancast.system.checkForUpdates();
      setUpdateResult(result);
      if (!result.updateAvailable) setNotice(result.message);
    } catch (error) {
      setNotice(`Update check failed: ${messageOf(error)}`);
    } finally {
      setCheckingUpdate(false);
    }
  }, [setNotice]);

  const installUpdate = useCallback(async () => {
    if (!updateResult?.downloadUrl) {
      setNotice("No direct Windows installer asset was found on this release yet. Try again in a moment.");
      return;
    }
    setInstallingUpdate(true);
    setUpdateProgress({ percent: 0, downloadedBytes: 0, totalBytes: 0, status: "Starting direct download…" });
    try {
      setNotice(await window.lancast.system.installUpdate(updateResult.downloadUrl, updateResult.assetName));
    } catch (error) {
      setNotice(`Direct update failed: ${messageOf(error)}`);
      setUpdateProgress(null);
    } finally {
      setInstallingUpdate(false);
    }
  }, [updateResult, setNotice]);

  const dismissUpdate = useCallback(() => {
    setUpdateResult(null);
    setUpdateProgress(null);
  }, []);

  return { updateResult, updateProgress, checkingUpdate, installingUpdate, checkUpdates, installUpdate, dismissUpdate };
}
