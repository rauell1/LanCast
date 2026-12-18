import { randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import os from "node:os";
import { encodeHidEvent, type HidInputEvent } from "../shared/hidInput";
import type { ControlAction } from "../shared/protocol";
import { CONTROL_ACTIONS } from "../shared/protocol";

export interface LanWebReceiverState {
  running: boolean;
  port: number;
  hostIp: string;
  receiverUrl: string;
  phoneRemoteUrl: string;
  accessToken: string;
  connectedClients: number;
}

export interface LanWebReceiverCallbacks {
  onHidPacket: (payload: Uint8Array) => void;
  onControl: (action: ControlAction) => void;
  onClipboard?: (text: string) => void;
  getStatusSnapshot: () => Record<string, unknown>;
}

const MAX_BODY_BYTES = 16 * 1024;
/** Wrong-token attempts allowed per client address before it is locked out for [LOCKOUT_MS]. */
const MAX_AUTH_FAILURES = 10;
const LOCKOUT_MS = 60_000;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
} as const;

function detectLanIp(): string {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === "IPv4" && !addr.internal && !addr.address.startsWith("169.254.")) {
        return addr.address;
      }
    }
  }
  return "127.0.0.1";
}

function isLocalClientAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false;
  const ip = remoteAddress.replace(/^::ffff:/, "");
  if (ip === "127.0.0.1" || ip === "::1") return true;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** 128-bit random token. It is only ever shown in the PC app (link and QR code). */
export function generateAccessToken(): string {
  return randomBytes(16).toString("base64url");
}

function tokensMatch(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        const parsed = raw ? (JSON.parse(raw) as unknown) : {};
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("Invalid JSON body"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new Error("Malformed JSON"));
      }
    });
    req.on("error", reject);
  });
}

function renderReceiverHtml(token: string, mode: "receiver" | "remote"): string {
  const title = mode === "remote" ? "LanCast Phone Remote & Trackpad" : "LanCast Zero-Install LAN Web Receiver";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>${title}</title>
<style>
  :root { color-scheme: dark; --bg:#080b12; --panel:#101522; --border:rgba(255,255,255,.11); --accent:#6d7cff; --ok:#4ade80; --text:#eef2ff; --muted:#8f9ab8; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); min-height:100vh; display:flex; flex-direction:column; }
  header { display:flex; align-items:center; justify-content:space-between; padding:12px 16px; border-bottom:1px solid var(--border); background:var(--panel); }
  main { flex:1; max-width:860px; width:100%; margin:0 auto; padding:16px; display:grid; gap:14px; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:12px; padding:14px; }
  .pad { height:240px; border-radius:10px; background:radial-gradient(circle at 50% 45%, rgba(109,124,255,.16), rgba(8,11,18,.95)); border:1px dashed rgba(109,124,255,.45); display:grid; place-items:center; touch-action:none; user-select:none; color:var(--muted); font-size:13px; }
  .row { display:flex; flex-wrap:wrap; gap:8px; }
  button { background:#182034; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:10px 14px; font-weight:600; cursor:pointer; }
  button.primary { background:var(--accent); border-color:transparent; color:#fff; }
  input { flex:1; min-width:180px; background:#0b0f19; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:10px 12px; }
  .meta { font-size:12px; color:var(--muted); }
</style>
</head>
<body>
  <header>
    <strong>${title}</strong>
    <span class="meta" id="live-status">Connecting to LAN sender…</span>
  </header>
  <main>
    <section class="card">
      <div class="row">
        <button class="primary" onclick="sendCtrl('pause')">Pause / Shield</button>
        <button onclick="sendCtrl('resume')">Resume</button>
        <button onclick="sendCtrl('mute-toggle')">Mute</button>
        <button onclick="sendCtrl('quality-down')">-2 Mbps</button>
        <button onclick="sendCtrl('quality-up')">+2 Mbps</button>
        <button onclick="sendCtrl('keyframe')">Keyframe</button>
      </div>
    </section>
    <section class="card">
      <div class="meta" style="margin-bottom:8px">Trackpad preview: LanCast on the PC shows these events, but they do not move the cursor yet.</div>
      <div class="pad" id="trackpad">Drag here (preview)</div>
      <div class="row" style="margin-top:10px">
        <button onclick="sendClick(1)">Left Click</button>
        <button onclick="sendClick(2)">Right Click</button>
        <button onclick="sendScroll(1)">Scroll Up</button>
        <button onclick="sendScroll(-1)">Scroll Down</button>
      </div>
    </section>
    <section class="card">
      <div class="meta" style="margin-bottom:8px">Send text to PC clipboard</div>
      <div class="row">
        <input id="clip" placeholder="Paste link or text to push over LAN…" />
        <button class="primary" onclick="pushClipboard()">Send to PC</button>
      </div>
    </section>
  </main>
<script>
  const TOKEN = ${JSON.stringify(token)};
  const post = (url, body) => fetch(url, { method:'POST', headers:{ 'Content-Type':'application/json', 'X-LanCast-Token': TOKEN }, body: JSON.stringify(body) });
  function sendCtrl(action){ post('/api/control', { action }); }
  function sendClick(buttonsMask){ post('/api/hid', { kind:'mouse', dx:0, dy:0, buttonsMask, wheelY:0 }); }
  function sendScroll(wheelY){ post('/api/hid', { kind:'mouse', dx:0, dy:0, buttonsMask:0, wheelY }); }
  function pushClipboard(){ const el = document.getElementById('clip'); if (!el.value.trim()) return; post('/api/clipboard', { text: el.value.trim() }); el.value = ''; }
  const pad = document.getElementById('trackpad');
  let last = null;
  pad.addEventListener('pointerdown', (e) => { last = { x: e.clientX, y: e.clientY }; pad.setPointerCapture?.(e.pointerId); });
  pad.addEventListener('pointermove', (e) => { if (!last) return; const dx = Math.max(-127, Math.min(127, Math.round(e.clientX - last.x))); const dy = Math.max(-127, Math.min(127, Math.round(e.clientY - last.y))); last = { x: e.clientX, y: e.clientY }; if (dx || dy) post('/api/hid', { kind:'mouse', dx, dy, buttonsMask:0, wheelY:0 }); });
  pad.addEventListener('pointerup', () => { last = null; });
  const es = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));
  es.onmessage = (ev) => { try { const d = JSON.parse(ev.data); document.getElementById('live-status').textContent = d.paired ? (d.receiverName + ' · ' + (d.latencyMs ?? '—') + ' ms') : (d.message || 'Ready on LAN'); } catch {} };
</script>
</body>
</html>`;
}

/**
 * Local LAN HTTP + SSE server serving the Zero-Install Web Receiver and Phone Remote
 * on private LAN interfaces (default port 8991) with token-gated HID/control endpoints.
 */
export class LanWebReceiverServer {
  private server: Server | null = null;
  private readonly sseClients = new Set<ServerResponse>();
  private port = 8991;
  private hostIp = detectLanIp();
  private accessToken = generateAccessToken();
  private readonly authFailures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(private readonly callbacks: LanWebReceiverCallbacks) {}

  getState(): LanWebReceiverState {
    const running = this.server !== null;
    const base = `http://${this.hostIp}:${this.port}`;
    return {
      running,
      port: this.port,
      hostIp: this.hostIp,
      receiverUrl: `${base}/?token=${this.accessToken}`,
      phoneRemoteUrl: `${base}/remote?token=${this.accessToken}`,
      accessToken: this.accessToken,
      connectedClients: this.sseClients.size,
    };
  }

  async start(preferredPort = 8991): Promise<LanWebReceiverState> {
    if (this.server) return this.getState();
    this.hostIp = detectLanIp();
    this.accessToken = generateAccessToken();
    this.authFailures.clear();

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(preferredPort, "0.0.0.0", () => {
        srv.removeListener("error", reject);
        const addr = srv.address();
        if (addr && typeof addr === "object") this.port = addr.port;
        resolve();
      });
    });

    this.server = srv;
    return this.getState();
  }

  async stop(): Promise<LanWebReceiverState> {
    for (const res of this.sseClients) {
      try { res.end(); } catch { /* Ignore */ }
    }
    this.sseClients.clear();
    if (!this.server) return this.getState();
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    return this.getState();
  }

  broadcastStatus(snapshot: Record<string, unknown>): void {
    if (this.sseClients.size === 0) return;
    const line = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const client of this.sseClients) {
      try { client.write(line); } catch { this.sseClients.delete(client); }
    }
  }

  private isAuthorized(req: IncomingMessage, url: URL): boolean {
    return tokensMatch(req.headers["x-lancast-token"], this.accessToken) || tokensMatch(url.searchParams.get("token"), this.accessToken);
  }

  /** Checks the token, and locks out an address after repeated wrong tokens. Sends the error itself. */
  private authorize(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    const client = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const now = Date.now();
    const record = this.authFailures.get(client);
    if (record && record.lockedUntil > now) {
      res.writeHead(429, { "Content-Type": "text/plain", "Retry-After": String(Math.ceil((record.lockedUntil - now) / 1000)), ...SECURITY_HEADERS });
      res.end("Too many wrong tokens. Try again in a minute.");
      return false;
    }
    if (this.isAuthorized(req, url)) {
      this.authFailures.delete(client);
      return true;
    }
    // An expired lockout starts the count again; otherwise failures add up.
    const count = (record && record.lockedUntil === 0 ? record.count : 0) + 1;
    this.authFailures.set(client, { count, lockedUntil: count >= MAX_AUTH_FAILURES ? now + LOCKOUT_MS : 0 });
    res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Open this page from the link or QR code in LanCast on your PC.");
    return false;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isLocalClientAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("LanCast only allows private LAN connections.");
      return;
    }

    const url = new URL(req.url ?? "/", `http://localhost:${this.port}`);
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/remote")) {
      // The page embeds the token, so it must never be served without it.
      if (!this.authorize(req, res, url)) return;
      const mode = url.pathname === "/remote" ? "remote" : "receiver";
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS });
      res.end(renderReceiverHtml(this.accessToken, mode));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      if (!this.authorize(req, res, url)) return;
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(this.callbacks.getStatusSnapshot()));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/events") {
      if (!this.authorize(req, res, url)) return;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      this.sseClients.add(res);
      res.write(`data: ${JSON.stringify(this.callbacks.getStatusSnapshot())}\n\n`);
      req.on("close", () => { this.sseClients.delete(res); });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/control") {
      if (!this.authorize(req, res, url)) return;
      try {
        const body = await readJsonBody(req);
        const action = typeof body.action === "string" ? body.action : "";
        if (!(CONTROL_ACTIONS as readonly string[]).includes(action)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid control action" }));
          return;
        }
        this.callbacks.onControl(action as ControlAction);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/hid") {
      if (!this.authorize(req, res, url)) return;
      try {
        const body = await readJsonBody(req);
        const event = parseHidBody(body);
        if (!event) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid HID event" }));
          return;
        }
        this.callbacks.onHidPacket(encodeHidEvent(event));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/clipboard") {
      if (!this.authorize(req, res, url)) return;
      try {
        const body = await readJsonBody(req);
        const text = typeof body.text === "string" ? body.text.slice(0, 16_384) : "";
        if (text && this.callbacks.onClipboard) this.callbacks.onClipboard(text);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: (err as Error).message }));
      }
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not found");
  }
}

function parseHidBody(body: Record<string, unknown>): HidInputEvent | null {
  if (body.kind === "mouse") {
    return {
      kind: "mouse",
      dx: Math.max(-32767, Math.min(32767, Math.round(Number(body.dx ?? body.deltaX) || 0))),
      dy: Math.max(-32767, Math.min(32767, Math.round(Number(body.dy ?? body.deltaY) || 0))),
      buttonsMask: Math.max(0, Math.min(255, Math.round(Number(body.buttonsMask ?? body.buttons) || 0))),
      wheelY: Math.max(-32767, Math.min(32767, Math.round(Number(body.wheelY ?? body.wheelDelta) || 0))),
    };
  }
  if (body.kind === "key" || body.kind === "keyboard") {
    const code = typeof body.code === "string" && body.code.trim() ? body.code.trim().slice(0, 32) : "";
    if (!code) return null;
    return {
      kind: "key",
      pressed: Boolean(body.pressed),
      code,
      modifiers: Math.max(0, Math.min(15, Math.round(Number(body.modifiers) || 0))),
    };
  }
  if (body.kind === "gamepad") {
    return {
      kind: "gamepad",
      padIndex: Math.max(0, Math.min(3, Math.round(Number(body.padIndex ?? body.controllerIndex) || 0))),
      buttonsMask: Math.max(0, Math.min(0xffff, Math.round(Number(body.buttonsMask ?? body.buttons) || 0))),
      lx: Math.max(-1, Math.min(1, Number(body.lx) || 0)),
      ly: Math.max(-1, Math.min(1, Number(body.ly) || 0)),
      rx: Math.max(-1, Math.min(1, Number(body.rx) || 0)),
      ry: Math.max(-1, Math.min(1, Number(body.ry) || 0)),
      lt: Math.max(0, Math.min(1, Number(body.lt) || 0)),
      rt: Math.max(0, Math.min(1, Number(body.rt) || 0)),
    };
  }
  return null;
}
