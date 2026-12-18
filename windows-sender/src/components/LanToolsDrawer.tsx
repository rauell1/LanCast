import { useMemo, useState } from "react";
import { generateQrMatrix } from "../../shared/qrPairing";
import type { ClipboardHistoryEntry, LanWebReceiverState } from "../types";

interface Props {
  open: boolean;
  paired: boolean;
  pairedTvName?: string | null;
  lanServer: LanWebReceiverState | null;
  clipboardHistory: ClipboardHistoryEntry[];
  onClose: () => void;
  onToggleLanServer: (enabled: boolean) => void;
  onSendClipboard: (text: string) => Promise<void>;
  onOpenWebReceiver: () => void;
}

/**
 * Collapsible LAN Tools studio drawer uniting:
 * 1) Zero-Install LAN Web Receiver & Phone Remote QR Server (:8991)
 * 2) End-to-End Encrypted LAN Clipboard Sync (CLIPBOARD_SYNC)
 */
export function LanToolsDrawer({
  open,
  paired,
  pairedTvName,
  lanServer,
  clipboardHistory,
  onClose,
  onToggleLanServer,
  onSendClipboard,
  onOpenWebReceiver,
}: Props) {
  const [clipDraft, setClipDraft] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);

  const phoneRemoteUrl = lanServer?.phoneRemoteUrl;
  const phoneQr = useMemo(() => (phoneRemoteUrl ? generateQrMatrix(phoneRemoteUrl) : []), [phoneRemoteUrl]);

  if (!open) return null;

  const copyPhoneUrl = async () => {
    if (!lanServer?.phoneRemoteUrl) return;
    try {
      await navigator.clipboard.writeText(lanServer.phoneRemoteUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setCopiedUrl(false);
    }
  };

  const submitClipboard = async () => {
    const clean = clipDraft.trim();
    if (!clean) return;
    await onSendClipboard(clean);
    setClipDraft("");
  };

  return (
    <section className="panel lan-tools-drawer" aria-label="LAN Tools: Phone Remote and Clipboard Sync">
      <div className="panel-heading" style={{ marginBottom: 14 }}>
        <div>
          <span className="section-kicker">Protocol v3 · Local Network Utilities</span>
          <h2>Phone Remote &amp; LAN Clipboard</h2>
        </div>
        <button className="button button-quiet small-button" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="lan-tools-grid">
        <div className="lan-tool-card">
          <div className="subheading">
            <strong>Phone Remote &amp; LAN Web Server</strong>
            <span className="muted-meta mono-num">
              {lanServer?.running ? `Port ${lanServer.port} · ${lanServer.connectedClients} client${lanServer.connectedClients === 1 ? "" : "s"}` : "Stopped"}
            </span>
          </div>
          <p className="muted-meta">
            Scan with any phone on the same Wi-Fi to turn it into a wireless touchpad, media remote, or clipboard bridge.
          </p>
          <div className="phone-remote-row">
            {lanServer?.running && phoneQr.length > 0 && (
              <div className="qr-frame-sm" aria-label="Phone remote QR code">
                <svg viewBox={`0 0 ${phoneQr.length} ${phoneQr.length}`} width="96" height="96" shapeRendering="crispEdges">
                  <rect width={phoneQr.length} height={phoneQr.length} fill="#ffffff" />
                  {phoneQr.map((row, r) =>
                    row.map((cell, c) =>
                      cell ? <rect key={`${r}-${c}`} x={c} y={r} width="1" height="1" fill="#0a0b10" /> : null,
                    ),
                  )}
                </svg>
              </div>
            )}
            <div className="phone-remote-meta">
              <div className="mono-num lan-url-box">
                {lanServer?.running ? lanServer.phoneRemoteUrl : "Server paused"}
              </div>
              <div className="button-row" style={{ marginTop: 8 }}>
                <button
                  className={`button small-button ${lanServer?.running ? "button-secondary" : "button-primary"}`}
                  onClick={() => onToggleLanServer(!(lanServer?.running ?? false))}
                >
                  {lanServer?.running ? "Stop LAN Server" : "Start LAN Server"}
                </button>
                {lanServer?.running && (
                  <button className="button button-quiet small-button" onClick={() => void copyPhoneUrl()}>
                    {copiedUrl ? "Copied URL" : "Copy URL"}
                  </button>
                )}
                <button className="button button-quiet small-button" onClick={onOpenWebReceiver}>
                  Open Web Receiver
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="lan-tool-card">
          <div className="subheading">
            <strong>Encrypted LAN Clipboard</strong>
            <span className="muted-meta">{paired ? `Target: ${pairedTvName ?? "TV"}` : "Connect a TV to sync"}</span>
          </div>
          <p className="muted-meta">
            Push links, login URLs, or text directly to your Android TV clipboard over AES-256-GCM.
          </p>
          <div className="clip-input-row">
            <input
              value={clipDraft}
              onChange={(e) => setClipDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitClipboard();
              }}
              placeholder="Paste a URL or note to send to TV…"
              aria-label="Text to sync to TV clipboard"
            />
            <button
              className="button button-primary small-button"
              onClick={() => void submitClipboard()}
              disabled={!clipDraft.trim()}
            >
              Send to TV
            </button>
          </div>
          {clipboardHistory.length > 0 && (
            <div className="lan-history-list">
              {clipboardHistory.slice(0, 3).map((entry) => (
                <div key={entry.id} className="lan-history-item">
                  <span className="muted-meta">{entry.direction === "sent" ? "→ TV" : "← Phone"}</span>
                  <span className="lan-history-text">{entry.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>

      </div>
    </section>
  );
}
