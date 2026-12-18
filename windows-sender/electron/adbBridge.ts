import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { AdbDevice } from "../src/types";

const execFileAsync = promisify(execFile);

function adbExecutable(): string {
  const configured = process.env.ADB_PATH?.trim();
  if (configured && existsSync(configured)) return configured;
  const sdkRoots = [process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME].filter((v): v is string => Boolean(v));
  for (const root of sdkRoots) {
    const candidate = join(root, "platform-tools", process.platform === "win32" ? "adb.exe" : "adb");
    if (existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "adb.exe" : "adb";
}

async function runAdb(args: string[], timeout = 15_000): Promise<string> {
  try {
    const result = await execFileAsync(adbExecutable(), args, {
      timeout,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PATH: process.env.PATH ?? delimiter },
    });
    return `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (err.code === "ENOENT") throw new Error("ADB was not found. Install Android Platform Tools or set ADB_PATH.", { cause: error });
    const output = `${err.stderr ?? ""}${err.stdout ?? ""}`.trim();
    throw new Error(output || err.message || "ADB command failed", { cause: error });
  }
}

export async function listAdbDevices(): Promise<AdbDevice[]> {
  const output = await runAdb(["devices", "-l"]);
  return output.split(/\r?\n/).slice(1).filter(Boolean).map((line) => {
    const [serial, state, ...details] = line.trim().split(/\s+/);
    return { serial: serial ?? "", state: state ?? "unknown", details: details.join(" ") };
  }).filter((device) => device.serial && device.serial !== "List");
}

export async function forwardReceiverPort(serial: string): Promise<void> {
  validateSerial(serial);
  await runAdb(["-s", serial, "forward", "tcp:8989", "tcp:8989"]);
}

export async function removeReceiverForward(serial: string): Promise<void> {
  validateSerial(serial);
  await runAdb(["-s", serial, "forward", "--remove", "tcp:8989"]).catch(() => undefined);
}

export async function installReceiverApk(serial: string, apkPath: string): Promise<string> {
  validateSerial(serial);
  if (!apkPath.toLowerCase().endsWith(".apk")) throw new Error("Select an Android APK file.");
  const absolutePath = resolve(apkPath);
  if (!existsSync(absolutePath)) throw new Error("The selected APK file no longer exists.");
  const output = await runAdb(["-s", serial, "install", "-r", absolutePath], 120_000);
  if (!/success/i.test(output)) throw new Error(output || "ADB did not confirm that the APK was installed.");
  return "LanCast TV APK installed successfully over USB.";
}

export function findLanCastReceiverPackage(packageList: string): string | null {
  const installed = new Set(packageList.split(/\r?\n/).map((line) => line.trim().replace(/^package:/, "")));
  return ["com.lancast.tv", "com.lancast.tv.debug"].find((name) => installed.has(name)) ?? null;
}

export async function launchReceiver(serial: string): Promise<void> {
  validateSerial(serial);
  const packages = await runAdb(["-s", serial, "shell", "pm", "list", "packages"]);
  const packageName = findLanCastReceiverPackage(packages);
  if (!packageName) throw new Error("No LanCast TV app is installed on the selected device.");
  await runAdb(["-s", serial, "shell", "monkey", "-p", packageName, "1"], 30_000);
}

function validateSerial(serial: string): void {
  if (!serial || serial.length > 256 || /[\r\n\0]/.test(serial)) throw new Error("Invalid ADB device serial.");
}
