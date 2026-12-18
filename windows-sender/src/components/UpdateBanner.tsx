import type { UpdateCheckResult, UpdateProgress } from "../types";

interface Props {
  result: UpdateCheckResult | null;
  progress: UpdateProgress | null;
  installing: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({ result, progress, installing, onInstall, onDismiss }: Props) {
  if (!result?.updateAvailable) return null;
  const percent = progress?.percent;
  const installLabel = installing
    ? percent !== null && percent !== undefined
      ? `${percent}%`
      : "Downloading…"
    : "Download & Install";
  return (
    <div className="update-banner" role="status">
      <div style={{ flex: 1, minWidth: 0 }}>
        <div>
          <strong>Update available:</strong> {progress ? progress.status : result.message}
        </div>
        {!progress && result.releaseNotes && (
          <div className="muted" style={{ marginTop: 4 }}>{result.releaseNotes}</div>
        )}
        {progress && (
          <div className="audio-meter" style={{ marginTop: 6, height: 6 }}>
            <div className="audio-meter-fill" style={{ width: `${progress.percent ?? 100}%` }} />
          </div>
        )}
      </div>
      <div className="update-banner-actions">
        <button className="button button-primary small-button" onClick={onInstall} disabled={installing || !result.downloadUrl}>
          {installLabel}
        </button>
        <button className="text-button" aria-label="Dismiss update notice" onClick={onDismiss} disabled={installing}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
