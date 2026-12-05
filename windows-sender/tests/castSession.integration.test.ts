import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { CastSession } from "../electron/castSession";
import { concatBytes, encodePacket, MESSAGE, parsePackets, type Packet } from "../shared/protocol";

let session: CastSession | null = null;
let server: ReturnType<typeof createServer> | null = null;

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for the local protocol exchange");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function installFakeReceiver(socket: Socket, received: Packet[]): void {
  let buffer = new Uint8Array(0);
  socket.on("error", () => undefined);
  socket.on("data", (data) => {
    buffer = concatBytes(buffer, new Uint8Array(data));
    const result = parsePackets(buffer);
    buffer = result.remainder;
    for (const packet of result.packets) {
      received.push(packet);
      if (packet.type === MESSAGE.HELLO) {
        socket.write(Buffer.from(encodePacket({ type: MESSAGE.ACCEPT, flags: 0, timestampUs: 0, payload: new TextEncoder().encode("Paired") })));
        socket.write(Buffer.from(encodePacket({ type: MESSAGE.PING, flags: 0, timestampUs: 123_456, payload: new Uint8Array() })));
      } else if (packet.type === MESSAGE.PING) {
        socket.write(Buffer.from(encodePacket({ type: MESSAGE.PONG, flags: 0, timestampUs: packet.timestampUs, payload: new Uint8Array() })));
      }
    }
  });
}

afterEach(async () => {
  await session?.disconnect();
  session = null;
  if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = null;
});

describe("LanCast TCP session", () => {
  it("pairs with a LAN receiver and sends a framed stream configuration", async () => {
    const received: Packet[] = [];
    const fakeServer = createServer((socket) => installFakeReceiver(socket, received));
    server = fakeServer;
    await new Promise<void>((resolve, reject) => {
      fakeServer.once("error", reject);
      fakeServer.listen(0, "127.0.0.1", resolve);
    });
    const address = fakeServer.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind the fake receiver");

    const statuses: Array<{ paired: boolean }> = [];
    session = new CastSession((status) => statuses.push(status));
    await session.connect("127.0.0.1", address.port, "0427");
    await waitFor(() => statuses.some((status) => status.paired));
    await waitFor(() => received.some((packet) => packet.type === MESSAGE.PONG && packet.flags === 0 && packet.timestampUs === 123_456));

    const config = new TextEncoder().encode(JSON.stringify({ width: 1280, height: 720, videoCodec: "h264" }));
    expect(session.send(MESSAGE.CONFIG, 0, 0, config)).toBe(true);
    await waitFor(() => received.some((packet) => packet.type === MESSAGE.CONFIG));

    expect(JSON.parse(new TextDecoder().decode(received[0].payload))).toMatchObject({ pin: "0427", version: 1 });
    expect(received.find((packet) => packet.type === MESSAGE.CONFIG)?.payload).toEqual(config);
  });
});
