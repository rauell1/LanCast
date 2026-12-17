interface Props {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
}

export function DrmTroubleshooter({ open, onClose, onOpenSettings }: Props) {
  if (!open) return null;
  return (
    <section className="drm-drawer panel" role="region" aria-label="Black video and DRM troubleshooting">
      <div className="drm-header">
        <div>
          <span className="section-kicker">Troubleshooting · Protected playback</span>
          <h3>Seeing a black video?</h3>
        </div>
        <button className="button button-quiet small-button" onClick={onClose} aria-label="Close troubleshooting help">
          Close
        </button>
      </div>
      <p className="drm-body">
        Some streaming services protect video with DRM or HDCP. Windows may provide a black frame even when the rest of the desktop is visible. LanCast cannot bypass content protection.
      </p>
      <div className="drm-footer-row">
        <span className="muted-copy">
          For unprotected browser content, try toggling “Use graphics acceleration when available” in Chrome/Edge settings. For HDMI-connected displays, use Windows projection.
        </span>
        <button className="button button-secondary small-button" onClick={onOpenSettings}>
          Open display settings
        </button>
      </div>
    </section>
  );
}

