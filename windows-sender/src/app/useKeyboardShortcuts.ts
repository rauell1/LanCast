import { useEffect } from "react";

export interface ShortcutActions {
  /** True while a capture is running: the casting shortcuts only act then. */
  isCasting: () => boolean;
  togglePalette: () => void;
  openPalette: () => void;
  togglePause: () => void;
  toggleMute: () => void;
  requestKeyframe: () => void;
}

function isEditable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable));
}

/** Decides which action a key press triggers, or null. Separate from the hook so it can be tested. */
export function shortcutFor(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "target">,
  casting: boolean,
): keyof Omit<ShortcutActions, "isCasting"> | null {
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  if (mod && key === "k") return "togglePalette";
  if (mod && event.shiftKey && key === "p") return casting ? "togglePause" : null;
  if (isEditable(event.target) || mod || event.altKey) return null;
  if (event.key === "?") return "openPalette";
  if (key === "m" && casting) return "toggleMute";
  if (key === "k" && casting) return "requestKeyframe";
  return null;
}

/** Ctrl+K palette, Ctrl+Shift+P pause, M mute, K keyframe, ? help. */
export function useKeyboardShortcuts(actions: ShortcutActions) {
  const { isCasting, togglePalette, openPalette, togglePause, toggleMute, requestKeyframe } = actions;
  useEffect(() => {
    const handlers = { togglePalette, openPalette, togglePause, toggleMute, requestKeyframe };
    const onGlobalKey = (event: KeyboardEvent) => {
      const action = shortcutFor(event, isCasting());
      if (!action) return;
      event.preventDefault();
      handlers[action]();
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [isCasting, togglePalette, openPalette, togglePause, toggleMute, requestKeyframe]);
}
