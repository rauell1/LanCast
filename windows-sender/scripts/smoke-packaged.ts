/**
 * Smoke test for the packaged desktop app.
 *
 * Starts a fake LanCast TV on 127.0.0.1, launches the packaged app with LANCAST_SMOKE_TEST
 * so it pairs and casts the built-in test pattern, and passes once real encoded video
 * (a keyframe followed by a steady run of frames) reaches the TV. This catches failures
 * that only happen in packaged builds, such as the `file://` video worker bug fixed in 2.0.3.
 *
 * Usage: tsx scripts/smoke-packaged.ts [path-to-packaged-executable]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FLAG_KEY_FRAME, MESSAGE } from "../shared/protocol";
import { FakeReceiver } from "../tests/fakeReceiver";

const PIN = "4826";
const TIMEOUT_MS = Number(process.env.LANCAST_SMOKE_TIMEOUT_MS ?? 90_000);
const REQUIRED_VIDEO_PACKETS = 30;

function findExecutable(): string {
  const explicit = process.argv[2];
  if (explicit) return path.resolve(explicit);
  const release = path.resolve("release");
  const candidates = [
    path.join(release, "win-unpacked", "LanCast.exe"),
    path.join(release, "linux-unpacked", "lancast-windows"),
    path.join(release, "linux-unpacked", "lancast"),
    path.join(release, "linux-unpacked", "LanCast"),
    path.join(release, "mac", "LanCast.app", "Contents", "MacOS", "LanCast"),
    path.join(release, "mac-arm64", "LanCast.app", "Contents", "MacOS", "LanCast"),
    path.join(release, "mac-universal", "LanCast.app", "Contents", "MacOS", "LanCast"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`No packaged app found. Looked in:\n  ${candidates.join("\n  ")}`);
  return found;
}

function summarize(receiver: FakeReceiver) {
  const configPacket = receiver.received.find((packet) => packet.type === MESSAGE.CONFIG);
  const config = configPacket ? JSON.parse(new TextDecoder().decode(configPacket.payload)) as Record<string, unknown> : null;
  const video = receiver.received.filter((packet) => packet.type === MESSAGE.VIDEO || packet.type === MESSAGE.VIDEO_FRAGMENT);
  return {
    config: config !== null,
    // CONFIG must describe what is really sent: stereo audio and SDR video.
    configHonest: config !== null && config.audioChannels === 2 && config.hdr10 === false,
    videoPackets: video.length,
    keyframe: video.some((packet) => (packet.flags & FLAG_KEY_FRAME) !== 0 && packet.payload.length > 0),
    videoBytes: video.reduce((sum, packet) => sum + packet.payload.length, 0),
    byType: receiver.received.reduce<Record<number, number>>((counts, packet) => {
      counts[packet.type] = (counts[packet.type] ?? 0) + 1;
      return counts;
    }, {}),
  };
}

async function main(): Promise<number> {
  const executable = findExecutable();
  const receiver = new FakeReceiver({ pin: PIN, codecs: ["h264"], audioCodecs: ["opus", "pcm_s16le"] });
  const port = await receiver.listen();
  console.log(`[smoke] fake TV on 127.0.0.1:${port}; launching ${executable}`);

  const args = process.platform === "linux" ? ["--no-sandbox"] : [];
  const child = spawn(executable, args, {
    env: { ...process.env, LANCAST_SMOKE_TEST: `127.0.0.1:${port}:${PIN}`, ELECTRON_ENABLE_LOGGING: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  let exited: number | null = null;
  child.on("exit", (code) => { exited = code ?? -1; });

  const started = Date.now();
  let result = summarize(receiver);
  while (Date.now() - started < TIMEOUT_MS && exited === null) {
    result = summarize(receiver);
    if (result.config && result.keyframe && result.videoPackets >= REQUIRED_VIDEO_PACKETS) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  if (exited === null) child.kill();
  await receiver.close();

  const passed = result.config && result.configHonest && result.keyframe && result.videoPackets >= REQUIRED_VIDEO_PACKETS;
  console.log(
    `[smoke] ${passed ? "PASS" : "FAIL"}: config=${result.config} configHonest=${result.configHonest} keyframe=${result.keyframe} ` +
    `videoPackets=${result.videoPackets} videoBytes=${result.videoBytes} packetsByType=${JSON.stringify(result.byType)} after ${Date.now() - started} ms` +
    (exited !== null ? ` (app exited early with code ${exited})` : ""),
  );
  return passed ? 0 : 1;
}

main().then((code) => process.exit(code), (error: unknown) => {
  console.error(`[smoke] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
