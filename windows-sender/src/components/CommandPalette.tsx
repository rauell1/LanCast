import { useEffect, useMemo, useRef, useState } from "react";
import { filterPaletteCommands, type PaletteCommand } from "../commandPaletteUtils";

export interface ExecutableCommand extends PaletteCommand {
  run: () => void;
}

interface Props {
  open: boolean;
  commands: ExecutableCommand[];
  onClose: () => void;
}

/**
 * Keyboard-first Command Palette (Ctrl+K / Cmd+K) for instant access to all
 * LanCast actions, presets, diagnostics, and view switches.
 */
export function CommandPalette({ open, ...rest }: Props) {
  // Mounted only while open, so every opening starts with an empty query and the first item selected.
  return open ? <PaletteDialog {...rest} /> : null;
}

function PaletteDialog({ commands, onClose }: Omit<Props, "open">) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(
    () => filterPaletteCommands(commands, query) as ExecutableCommand[],
    [commands, query],
  );

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const execute = (cmd: ExecutableCommand | undefined) => {
    if (!cmd || cmd.disabled) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      className="palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="LanCast command palette"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette-modal panel">
        <div className="palette-search-row">
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Type a command or preset (e.g. Cinema, Scan, Pause, Web Receiver)…"
            aria-label="Filter LanCast commands"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((idx) => (filtered.length ? (idx + 1) % filtered.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((idx) => (filtered.length ? (idx - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                execute(filtered[activeIndex]);
              }
            }}
          />
          <button className="button button-quiet small-button" onClick={onClose} aria-label="Close command palette">
            Esc
          </button>
        </div>

        <div className="palette-list" role="listbox" aria-label="Matching commands">
          {filtered.length === 0 ? (
            <div className="palette-empty">No matching commands for “{query}”.</div>
          ) : (
            filtered.map((cmd, index) => (
              <button
                key={cmd.id}
                role="option"
                aria-selected={index === activeIndex}
                disabled={cmd.disabled}
                className={`palette-item ${index === activeIndex ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => execute(cmd)}
              >
                <div className="palette-item-main">
                  <strong>{cmd.label}</strong>
                  <span className="muted-meta">
                    {cmd.category}
                    {cmd.detail ? ` · ${cmd.detail}` : ""}
                  </span>
                </div>
                {cmd.shortcut && <kbd className="kbd-hint mono-num">{cmd.shortcut}</kbd>}
              </button>
            ))
          )}
        </div>

        <div className="palette-footer">
          <span>↑↓ Navigate · Enter to run · Esc to close</span>
          <span className="mono-num">Ctrl+Shift+P Pause · M Mute · K Keyframe</span>
        </div>
      </div>
    </div>
  );
}
