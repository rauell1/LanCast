interface Props {
  paired: boolean;
  pairedDeviceName?: string | null;
  sourceSelected: boolean;
  casting: boolean;
  paused: boolean;
  onOpenPalette: () => void;
}

export function WorkspaceHeader({ paired, pairedDeviceName, sourceSelected, casting, paused, onOpenPalette }: Props) {
  return (
    <section className="workspace-header">
      <div className="workspace-title-group">
        <h1>Cast directly on your local network</h1>
        <span className="workspace-subtitle">
          Encrypted UDP + XOR-FEC · Hi-Fi Audio ·{" "}
          <button className="inline-cmd-trigger" onClick={onOpenPalette}>
            Quick Actions (Ctrl+K)
          </button>
        </span>
      </div>
      <div className="workspace-steps" aria-label="Casting workflow">
        <span className={`step-item ${paired ? "is-done" : "is-active"}`}>
          1. {paired ? pairedDeviceName ?? "TV Connected" : "Connect TV"}
        </span>
        <span className="step-sep" aria-hidden="true">·</span>
        <span className={`step-item ${casting ? "is-done" : paired ? "is-active" : ""}`}>
          2. {sourceSelected ? "Source Ready" : "Pick Source"}
        </span>
        <span className="step-sep" aria-hidden="true">·</span>
        <span className={`step-item ${casting ? "is-active" : ""}`}>
          3. {casting ? (paused ? "Paused" : "Casting Live") : "Start Casting"}
        </span>
      </div>
    </section>
  );
}
