import { describe, expect, it, vi } from "vitest";
import { buildPaletteCommands, type PaletteContext } from "../src/app/paletteCommands";
import { initialSettings, initialStatus } from "../src/app/settingsStorage";

function context(overrides: Partial<PaletteContext> = {}): PaletteContext {
  const noop = () => undefined;
  return {
    appMode: "sender", setAppMode: noop, casting: false, paused: false, captureReady: true, selectedSourceId: "screen:1",
    settings: initialSettings, settingsRef: { current: initialSettings }, status: initialStatus, lanServer: null, telemetry: [],
    testingNetwork: false, showDrmHelp: false, setShowDrmHelp: noop, showLanTools: false, setShowLanTools: noop,
    onSettingsChange: noop, beginCasting: noop, stopCasting: noop, togglePause: noop, toggleCastMute: noop, requestKeyframe: noop,
    scanLanNow: noop, runNetworkTest: noop, exportPerfLog: noop, copyDiagnostics: noop, handleToggleLanServer: noop,
    ...overrides,
  };
}
const find = (ctx: PaletteContext, id: string) => buildPaletteCommands(ctx).find((c) => c.id === id)!;

describe("buildPaletteCommands", () => {
  it("has unique ids", () => {
    const ids = buildPaletteCommands(context()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only allows casting once a TV is paired", () => {
    expect(find(context(), "toggle-cast")).toMatchObject({ label: "Start casting", disabled: true, detail: "Connect a TV first" });
    expect(find(context({ status: { ...initialStatus, paired: true, connected: true } }), "toggle-cast").disabled).toBe(false);
    expect(find(context({ casting: true }), "toggle-cast").label).toBe("Stop casting");
  });

  it("runs the handlers it was given", () => {
    const copyDiagnostics = vi.fn();
    find(context({ copyDiagnostics }), "copy-diagnostics").run();
    expect(copyDiagnostics).toHaveBeenCalledOnce();
  });
});
