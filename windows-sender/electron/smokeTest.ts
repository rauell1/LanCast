/**
 * Packaged-app smoke test support.
 *
 * When `LANCAST_SMOKE_TEST=127.0.0.1:<port>:<pin>` is set, the app pairs with that receiver
 * and casts the built-in test pattern without any clicks, using a throwaway profile folder.
 * `scripts/smoke-packaged.ts` runs a fake TV and checks that real video frames arrive.
 * Only loopback hosts are accepted, so the variable cannot point the app at another machine.
 */
export interface SmokeTarget {
  host: string;
  port: number;
  pin: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function parseSmokeTarget(value: string | undefined): SmokeTarget | null {
  if (!value) return null;
  const match = /^(.+):(\d{1,5}):(\d{4})$/.exec(value.trim());
  if (!match) return null;
  const [, host, portText, pin] = match;
  const port = Number(portText);
  if (!LOOPBACK_HOSTS.has(host) || port < 1 || port > 65_535) return null;
  return { host: host === "localhost" ? "127.0.0.1" : host, port, pin };
}
