interface Props { onOpenSettings: () => void }

export function DrmTroubleshooter({ onOpenSettings }: Props) {
  return (
    <section className="drm-card">
      <div className="drm-icon">!</div>
      <div className="drm-content">
        <div className="drm-title-row"><div><span className="eyebrow">TROUBLESHOOTING</span><h3>Seeing a black video?</h3></div><span className="drm-badge">Protected playback</span></div>
        <p>Some streaming services protect video with DRM or HDCP. Windows may provide a black frame even when the rest of the desktop is visible. LanCast cannot bypass those protections.</p>
        <div className="drm-actions"><span>For unprotected content, check your graphics/capture settings. For HDMI-connected displays, use Windows projection.</span><button onClick={onOpenSettings}>Open display settings</button></div>
        <small>For non-protected browser content, Chrome/Edge: Settings → System and performance → “Use graphics acceleration when available” → toggle and relaunch. This can help some driver/capture issues; it does not bypass DRM and may not help protected playback.</small>
      </div>
    </section>
  );
}
