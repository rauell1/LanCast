import type { CastStatus, StreamSettings } from "../types";

type LinkState = Pick<CastStatus, "paired" | "connected" | "reconnecting">;

/** Text for the connection pill in the top bar. */
export function connectionLabel(status: LinkState, tvName?: string | null): string {
  if (status.paired) return tvName ? `Connected · ${tvName}` : "Connected";
  if (status.reconnecting) return "Reconnecting";
  if (status.connected) return "Pairing";
  return "Not connected";
}

/** CSS modifier for the connection pill: green when paired, amber while connecting. */
export function connectionTone(status: LinkState): string {
  if (status.paired) return "is-connected";
  if (status.connected || status.reconnecting) return "is-waiting";
  return "";
}

/** Transport row: what is in use once paired, otherwise what the settings ask for. */
export function transportLabel(
  status: Pick<CastStatus, "paired" | "activeTransport" | "fecRecovered">,
  requested: StreamSettings["transport"],
): string {
  if (status.paired) {
    if (status.activeTransport === "tcp") return "TCP (Encrypted)";
    return `UDP + XOR-FEC${status.fecRecovered ? ` · ${status.fecRecovered} recovered` : ""}`;
  }
  return requested === "tcp" ? "TCP" : "UDP + XOR-FEC (Auto)";
}

export function audioRoutingLabel(routing: StreamSettings["audioRouting"]): string {
  if (routing === "app-only") return "App only";
  if (routing === "off") return "Muted";
  return "System";
}
