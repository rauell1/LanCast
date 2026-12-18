import { useEffect, useRef } from "react";
import { connectionLabel, connectionTone } from "../app/statusLabels";
import type { CastStatus } from "../types";

interface Props {
  appMode: "sender" | "receiver";
  showLanTools: boolean;
  showDrmHelp: boolean;
  status: Pick<CastStatus, "paired" | "connected" | "reconnecting">;
  pairedDeviceName?: string | null;
  moreMenuOpen: boolean;
  checkingUpdate: boolean;
  onShowSender: () => void;
  onShowReceiver: () => void;
  onToggleLanTools: () => void;
  onToggleDrmHelp: () => void;
  onDisconnect: () => void;
  onMoreMenuOpenChange: (open: boolean) => void;
  onOpenPalette: () => void;
  onCheckUpdates: () => void;
  onOpenDisplaySettings: () => void;
  onOpenTroubleshooting: () => void;
}

export function TopBar(props: Props) {
  const { appMode, showLanTools, showDrmHelp, status, moreMenuOpen, onMoreMenuOpenChange } = props;
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const senderActive = appMode === "sender" && !showDrmHelp && !showLanTools;

  // Close the More menu on a click outside it or on Escape.
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        onMoreMenuOpenChange(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onMoreMenuOpenChange(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [moreMenuOpen, onMoreMenuOpenChange]);

  const menuAction = (action: () => void) => () => {
    onMoreMenuOpenChange(false);
    action();
  };

  return (
    <header className="topbar">
      <div className="brand-lockup">
        <div className="brand-mark">
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <rect x="2" y="2" width="32" height="32" rx="10" />
            <path d="M15 10v16l12-8z" />
          </svg>
        </div>
        <span className="brand-name">LanCast</span>
      </div>

      <nav className="nav-links" aria-label="Primary navigation">
        <button
          className={`nav-link ${senderActive ? "active" : ""}`}
          aria-current={senderActive ? "page" : undefined}
          onClick={props.onShowSender}
        >
          Sender
        </button>
        <button
          className={`nav-link ${appMode === "receiver" ? "active" : ""}`}
          aria-current={appMode === "receiver" ? "page" : undefined}
          onClick={props.onShowReceiver}
        >
          Web Receiver
        </button>
        <button className={`nav-link ${showLanTools ? "active" : ""}`} aria-expanded={showLanTools} onClick={props.onToggleLanTools}>
          LAN Tools
        </button>
        <button className={`nav-link ${showDrmHelp ? "active" : ""}`} aria-expanded={showDrmHelp} onClick={props.onToggleDrmHelp}>
          Help &amp; DRM
        </button>
      </nav>

      <div className="topbar-right">
        <span className={`topbar-status ${connectionTone(status)}`}>
          <span className="status-dot" aria-hidden="true" />
          <span className="topbar-status-text">{connectionLabel(status, props.pairedDeviceName)}</span>
        </span>
        {(status.connected || status.reconnecting) && (
          <button className="button button-quiet small-button" onClick={props.onDisconnect}>
            Disconnect
          </button>
        )}
        <div className="more-menu-wrap" ref={moreMenuRef}>
          <button
            className="button button-quiet small-button"
            onClick={() => onMoreMenuOpenChange(!moreMenuOpen)}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
          >
            More ▾
          </button>
          {moreMenuOpen && (
            <div className="menu-popover" role="menu" aria-label="Utilities">
              <button role="menuitem" onClick={menuAction(props.onOpenPalette)}>
                <span>Command palette</span>
                <kbd className="kbd-hint mono-num">Ctrl+K</kbd>
              </button>
              <button role="menuitem" disabled={props.checkingUpdate} onClick={menuAction(props.onCheckUpdates)}>
                <span>{props.checkingUpdate ? "Checking for updates…" : "Check for updates"}</span>
              </button>
              <button role="menuitem" onClick={menuAction(props.onOpenDisplaySettings)}>
                <span>HDMI &amp; display settings</span>
              </button>
              <button role="menuitem" onClick={menuAction(props.onOpenTroubleshooting)}>
                <span>Troubleshooting guide</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
