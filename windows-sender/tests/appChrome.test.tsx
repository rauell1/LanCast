import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { audioRoutingLabel, connectionLabel, connectionTone, transportLabel } from "../src/app/statusLabels";
import { LiveStatusPanel } from "../src/components/LiveStatusPanel";
import { TopBar } from "../src/components/TopBar";
import { UpdateBanner } from "../src/components/UpdateBanner";
import { WorkspaceHeader } from "../src/components/WorkspaceHeader";
import type { CastStatus, StreamSettings, UpdateCheckResult } from "../src/types";
import { initialSettings, initialStatus } from "../src/app/settingsStorage";

const noop = () => undefined;
const idle = { paired: false, connected: false, reconnecting: false };

describe("status labels", () => {
  it("describes each connection state", () => {
    expect(connectionLabel(idle)).toBe("Not connected");
    expect(connectionLabel({ ...idle, connected: true })).toBe("Pairing");
    expect(connectionLabel({ ...idle, reconnecting: true })).toBe("Reconnecting");
    expect(connectionLabel({ ...idle, connected: true, paired: true }, "Living room")).toBe("Connected · Living room");
    expect(connectionLabel({ ...idle, paired: true }, null)).toBe("Connected");
    expect(connectionTone({ ...idle, paired: true })).toBe("is-connected");
    expect(connectionTone({ ...idle, reconnecting: true })).toBe("is-waiting");
    expect(connectionTone(idle)).toBe("");
  });

  it("shows the transport in use once paired, and the requested one before", () => {
    expect(transportLabel({ paired: true, activeTransport: "tcp" }, "udp-fec")).toBe("TCP (Encrypted)");
    expect(transportLabel({ paired: true, activeTransport: "udp-fec", fecRecovered: 3 }, "tcp")).toBe("UDP + XOR-FEC · 3 recovered");
    expect(transportLabel({ paired: true, activeTransport: "udp-fec", fecRecovered: 0 }, "tcp")).toBe("UDP + XOR-FEC");
    expect(transportLabel({ paired: false }, "tcp")).toBe("TCP");
    expect(transportLabel({ paired: false }, undefined)).toBe("UDP + XOR-FEC (Auto)");
  });

  it("names the audio routing", () => {
    expect(audioRoutingLabel("app-only")).toBe("App only");
    expect(audioRoutingLabel("off")).toBe("Muted");
    expect(audioRoutingLabel(undefined)).toBe("System");
  });
});

describe("TopBar", () => {
  const base = {
    appMode: "sender" as const,
    showLanTools: false,
    showDrmHelp: false,
    status: idle,
    moreMenuOpen: false,
    checkingUpdate: false,
    onShowSender: noop,
    onShowReceiver: noop,
    onToggleLanTools: noop,
    onToggleDrmHelp: noop,
    onDisconnect: noop,
    onMoreMenuOpenChange: noop,
    onOpenPalette: noop,
    onCheckUpdates: noop,
    onOpenDisplaySettings: noop,
    onOpenTroubleshooting: noop,
  };

  it("hides Disconnect and the menu when idle", () => {
    const html = renderToStaticMarkup(<TopBar {...base} />);
    expect(html).toContain("Not connected");
    expect(html).not.toContain("Disconnect");
    expect(html).not.toContain('role="menu"');
    expect(html).toContain('aria-current="page"');
  });

  it("shows the TV name, Disconnect and the open menu", () => {
    const html = renderToStaticMarkup(
      <TopBar {...base} status={{ ...idle, connected: true, paired: true }} pairedDeviceName="Den TV" moreMenuOpen checkingUpdate />,
    );
    expect(html).toContain("Connected · Den TV");
    expect(html).toContain("Disconnect");
    expect(html).toContain('role="menu"');
    expect(html).toContain("Checking for updates");
  });

  it("does not mark Sender as current while a drawer is open", () => {
    const html = renderToStaticMarkup(<TopBar {...base} showLanTools />);
    expect(html).not.toContain('aria-current="page"');
  });
});

describe("UpdateBanner", () => {
  const result = { updateAvailable: true, message: "2.1.0 is out", releaseNotes: "Faster", downloadUrl: "https://example.test/x" } as UpdateCheckResult;

  it("renders nothing without an update", () => {
    expect(renderToStaticMarkup(<UpdateBanner result={null} progress={null} installing={false} onInstall={noop} onDismiss={noop} />)).toBe("");
  });

  it("shows notes before downloading and the percentage during it", () => {
    const before = renderToStaticMarkup(<UpdateBanner result={result} progress={null} installing={false} onInstall={noop} onDismiss={noop} />);
    expect(before).toContain("2.1.0 is out");
    expect(before).toContain("Faster");
    expect(before).toContain("Download &amp; Install");
    const during = renderToStaticMarkup(
      <UpdateBanner result={result} progress={{ status: "Downloading", percent: 40 } as never} installing onInstall={noop} onDismiss={noop} />,
    );
    expect(during).toContain("40%");
    expect(during).not.toContain("Faster");
  });
});

describe("WorkspaceHeader", () => {
  it("walks through the three steps", () => {
    const props = { pairedDeviceName: null, onOpenPalette: noop };
    expect(renderToStaticMarkup(<WorkspaceHeader {...props} paired={false} sourceSelected={false} casting={false} paused={false} />)).toContain("1. Connect TV");
    const live = renderToStaticMarkup(<WorkspaceHeader {...props} paired sourceSelected casting paused={false} />);
    expect(live).toContain("1. TV Connected");
    expect(live).toContain("2. Source Ready");
    expect(live).toContain("3. Casting Live");
  });
});

describe("LiveStatusPanel", () => {
  const status: CastStatus = { ...initialStatus, message: "Ready", latencyMs: 4.25 };
  const settings: StreamSettings = { ...initialSettings };
  const base = {
    status,
    settings,
    casting: false,
    paused: false,
    elapsedSeconds: 0,
    activeCodec: null,
    activeAudioCodec: null,
    activePipeline: null,
    liveBitrate: null,
    hidEvents: [],
    telemetry: [],
    testingNetwork: false,
    networkAdvice: null,
    onTestHidEvent: noop,
    onRunNetworkTest: noop,
    onApplyNetworkAdvice: noop,
    onExportLog: noop,
    onCopyDiagnostics: noop,
    onResetStats: noop,
    onTogglePause: noop,
  };

  it("shows session status and hides live rows when not casting", () => {
    const html = renderToStaticMarkup(<LiveStatusPanel {...base} />);
    expect(html).toContain("SESSION STATUS");
    expect(html).toContain("4.3 ms");
    expect(html).not.toContain("Video codec");
    expect(html).not.toContain("Test my network");
  });

  it("shows codecs, bitrate and warnings while casting", () => {
    const html = renderToStaticMarkup(
      <LiveStatusPanel
        {...base}
        status={{ ...status, paired: true, connected: true, reconnecting: true, backPressure: true }}
        casting
        paused
        activeCodec="H.264"
        activeAudioCodec="Opus"
        liveBitrate={12.34}
        networkAdvice={{ label: "Use Wi-Fi preset", summary: "Your link is busy", patch: {} }}
      />,
    );
    expect(html).toContain("PAUSED");
    expect(html).toContain("H.264");
    expect(html).toContain("Opus");
    expect(html).toContain("12.3 Mbps");
    expect(html).toContain("Test my network");
    expect(html).toContain("Use Wi-Fi preset");
    expect(html).toContain("Stream is paused");
    expect(html).toContain("The connection dropped");
    expect(html).toContain("Network is congested");
  });
});
