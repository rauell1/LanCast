import { afterEach, describe, expect, it } from "vitest";
import { generateAccessToken, LanWebReceiverServer } from "../electron/lanWebReceiverServer";

let server: LanWebReceiverServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

async function start() {
  const clipboard: string[] = [];
  server = new LanWebReceiverServer({
    onHidPacket: () => undefined,
    onControl: () => undefined,
    onClipboard: (text) => clipboard.push(text),
    getStatusSnapshot: () => ({ paired: false }),
  });
  const state = await server.start(0);
  const base = `http://127.0.0.1:${state.port}`;
  return { state, base, clipboard };
}

describe("LAN web receiver server", () => {
  it("uses long random tokens", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateAccessToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("does not serve the page, or the token inside it, without the token", async () => {
    const { state, base } = await start();
    for (const path of ["/", "/remote"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(state.accessToken);
    }
    const ok = await fetch(`${base}/remote?token=${encodeURIComponent(state.accessToken)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    expect(ok.headers.get("x-frame-options")).toBe("DENY");
  });

  it("rejects clipboard writes with a wrong or missing token", async () => {
    const { state, base, clipboard } = await start();
    const send = (token?: string) => fetch(`${base}/api/clipboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { "X-LanCast-Token": token } : {}) },
      body: JSON.stringify({ text: "hello" }),
    });
    expect((await send()).status).toBe(401);
    expect((await send("wrong")).status).toBe(401);
    expect(clipboard).toEqual([]);
    expect((await send(state.accessToken)).status).toBe(200);
    expect(clipboard).toEqual(["hello"]);
  });

  it("locks out an address after repeated wrong tokens, even if it then guesses right", async () => {
    const { state, base } = await start();
    for (let i = 0; i < 10; i++) expect((await fetch(`${base}/api/status?token=guess${i}`)).status).toBe(401);
    const locked = await fetch(`${base}/api/status?token=${encodeURIComponent(state.accessToken)}`);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("issues a new token every time it starts", async () => {
    const first = (await start()).state.accessToken;
    await server!.stop();
    const second = (await server!.start(0)).accessToken;
    expect(second).not.toBe(first);
  });
});
