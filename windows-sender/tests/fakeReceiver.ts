import { createServer, type Server, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { concatBytes, encodePacket, MESSAGE, parsePackets, type Packet } from "../shared/protocol";
import { bytesToHex, constantTimeEqual, hexToBytes, PacketCipher, Spake2Party } from "../electron/secureChannel";

export interface FakeReceiverOptions {
  pin: string;
  receiverId?: string;
  codecs?: string[];
  audioCodecs?: string[];
}

/** A minimal protocol-2 TV used to exercise the real sender session end to end. */
export class FakeReceiver {
  readonly server: Server;
  readonly received: Packet[] = [];
  readonly tokens = new Map<string, Uint8Array>();
  readonly sockets = new Set<Socket>();
  readonly receiverId: string;
  failedPins = 0;
  private outbound = new Map<Socket, PacketCipher>();

  constructor(private readonly options: FakeReceiverOptions) {
    this.receiverId = options.receiverId ?? "receiver-test-0001";
    this.server = createServer((socket) => this.handle(socket));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Failed to bind the fake receiver");
    return address.port;
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    if (this.server.listening) await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  dropAll(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  sendSecure(type: number, payload: Uint8Array, flags = 0, timestampUs = 0): void {
    for (const socket of this.sockets) {
      const cipher = this.outbound.get(socket);
      if (cipher) socket.write(Buffer.from(cipher.seal(type, flags, timestampUs, payload)));
    }
  }

  private handle(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => { this.sockets.delete(socket); this.outbound.delete(socket); });
    socket.on("error", () => undefined);
    let buffer: Uint8Array = new Uint8Array(0);
    let senderId = "";
    let party: Spake2Party | null = null;
    let remember = false;
    let mode = "pin";
    let expectedConfirm: Uint8Array | null = null;
    let confirmReceiver: Uint8Array | null = null;
    let inbound: PacketCipher | null = null;
    let outbound: PacketCipher | null = null;
    let paired = false;
    const clear = (type: number, value: unknown) => socket.write(Buffer.from(encodePacket({ type, flags: 0, timestampUs: 0, payload: new TextEncoder().encode(JSON.stringify(value)) })));
    const reject = (reason: string) => {
      socket.write(Buffer.from(encodePacket({ type: MESSAGE.REJECT, flags: 0, timestampUs: 0, payload: new TextEncoder().encode(reason) })));
      socket.end();
    };
    socket.on("data", (data) => {
      buffer = concatBytes(buffer, new Uint8Array(data));
      const result = parsePackets(buffer);
      buffer = result.remainder;
      for (const packet of result.packets) {
        if (!paired) {
          const body = JSON.parse(new TextDecoder().decode(packet.payload)) as Record<string, string | boolean>;
          if (packet.type === MESSAGE.HELLO) {
            senderId = String(body.senderId);
            clear(MESSAGE.PAIR_INFO, {
              receiverId: this.receiverId,
              receiverName: "Fake TV",
              trusted: this.tokens.has(senderId),
              codecs: this.options.codecs ?? ["h264", "h265"],
              audioCodecs: this.options.audioCodecs ?? ["opus", "pcm_s16le"],
            });
          } else if (packet.type === MESSAGE.PAKE) {
            mode = String(body.auth);
            remember = body.remember === true;
            const token = this.tokens.get(senderId);
            if (mode === "token" && !token) return reject("Unknown sender");
            const password = mode === "token" ? token! : new TextEncoder().encode(this.options.pin);
            party = new Spake2Party("receiver", mode === "token" ? "token" : "pin", password);
            const derived = party.finish(hexToBytes(String(body.share)), senderId, this.receiverId);
            expectedConfirm = derived.confirmSender;
            confirmReceiver = derived.confirmReceiver;
            inbound = new PacketCipher(derived.keys.senderToReceiverKey, derived.keys.senderToReceiverNonce);
            outbound = new PacketCipher(derived.keys.receiverToSenderKey, derived.keys.receiverToSenderNonce);
            clear(MESSAGE.PAKE_REPLY, { share: bytesToHex(party.publicShare) });
          } else if (packet.type === MESSAGE.CONFIRM) {
            if (!expectedConfirm || !constantTimeEqual(hexToBytes(String(body.confirm)), expectedConfirm)) {
              this.failedPins += 1;
              return reject("PIN incorrect or temporarily locked");
            }
            const accept: Record<string, string> = { confirm: bytesToHex(confirmReceiver!) };
            if (mode === "pin" && remember) {
              const token = new Uint8Array(randomBytes(32));
              this.tokens.set(senderId, token);
              accept.trustToken = bytesToHex(token);
            }
            socket.write(Buffer.from(outbound!.seal(MESSAGE.ACCEPT, 0, 0, new TextEncoder().encode(JSON.stringify(accept)))));
            this.outbound.set(socket, outbound!);
            paired = true;
            socket.write(Buffer.from(outbound!.seal(MESSAGE.PING, 0, 123_456, new Uint8Array())));
          }
          continue;
        }
        const plaintext = inbound!.open(packet.header, packet.payload);
        this.received.push({ type: packet.type, flags: packet.flags, timestampUs: packet.timestampUs, payload: plaintext });
        if (packet.type === MESSAGE.PING) socket.write(Buffer.from(outbound!.seal(MESSAGE.PONG, packet.flags, packet.timestampUs, new Uint8Array())));
      }
    });
  }
}
