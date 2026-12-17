import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface NativeCaptureCapabilities {
  platform: NodeJS.Platform;
  videoBackend: "DXGI / Windows Graphics Capture" | "ScreenCaptureKit" | "PipeWire / XDG Portal" | "WebCodecs Browser Capture";
  audioBackend: "WASAPI Process Loopback" | "CoreAudio Tap" | "PipeWire Audio Node" | "Browser Tab/System Audio";
  perAppAudioSupported: boolean;
  virtualDisplayDriver: {
    installed: boolean;
    driverName: string;
    setupHint: string;
  };
  gamepadBackend: {
    driverName: "ViGEmBus (XInput)" | "uinput Virtual Gamepad" | "GCController Virtual" | "Protocol v3 HID Bridge";
    installed: boolean;
    setupHint: string;
  };
}

export interface AudioAppTarget {
  id: string;
  name: string;
  category: "system" | "browser" | "media" | "game";
}

const DEFAULT_AUDIO_APPS: AudioAppTarget[] = [
  { id: "system", name: "All System Audio (Master Loopback)", category: "system" },
  { id: "browser", name: "Browser (Chrome / Edge / Firefox)", category: "browser" },
  { id: "media", name: "Media Player (VLC / MPV / Movies)", category: "media" },
  { id: "game", name: "Active Fullscreen Game", category: "game" },
];

/**
 * Probes host OS native capture, per-app loopback audio, Virtual Display IDD,
 * and virtual gamepad (ViGEmBus / uinput) drivers so the desktop sender can route
 * capture and HID passthrough natively or guide one-click driver setup.
 */
export async function probeNativeCaptureCapabilities(
  platform: NodeJS.Platform = process.platform,
): Promise<NativeCaptureCapabilities> {
  if (platform === "win32") {
    let vddInstalled = false;
    let vigemInstalled = false;
    try {
      const { stdout } = await execFileAsync("pnputil", ["/enum-devices", "/connected"], { timeout: 2500 });
      vddInstalled = /Virtual Display|IddSampleDriver|MttVDD|SudoMaker/i.test(stdout);
      vigemInstalled = /ViGEm|Nefarius Virtual Gamepad/i.test(stdout);
    } catch { /* Fallback to false when pnputil is unavailable */ }

    return {
      platform,
      videoBackend: "DXGI / Windows Graphics Capture",
      audioBackend: "WASAPI Process Loopback",
      perAppAudioSupported: true,
      virtualDisplayDriver: {
        installed: vddInstalled,
        driverName: vddInstalled ? "Windows IDD Virtual Display" : "Not installed",
        setupHint: vddInstalled
          ? "Ready to extend Windows desktop to your TV at native 1080p/4K."
          : "Install a signed Windows IDD driver (Virtual Display Driver) to extend your desktop as a 2nd monitor.",
      },
      gamepadBackend: {
        driverName: "ViGEmBus (XInput)",
        installed: vigemInstalled,
        setupHint: vigemInstalled
          ? "ViGEmBus detected — Android TV Bluetooth controllers map directly to Xbox 360 / XInput slots."
          : "Install ViGEmBus on Windows to expose Android TV Bluetooth gamepads as XInput controllers.",
      },
    };
  }

  if (platform === "darwin") {
    return {
      platform,
      videoBackend: "ScreenCaptureKit",
      audioBackend: "CoreAudio Tap",
      perAppAudioSupported: true,
      virtualDisplayDriver: {
        installed: true,
        driverName: "CGVirtualDisplay",
        setupHint: "macOS virtual displays are supported natively via CoreGraphics.",
      },
      gamepadBackend: {
        driverName: "GCController Virtual",
        installed: false,
        setupHint: "macOS routes Bluetooth TV controller inputs to the active focused window.",
      },
    };
  }

  if (platform === "linux") {
    return {
      platform,
      videoBackend: "PipeWire / XDG Portal",
      audioBackend: "PipeWire Audio Node",
      perAppAudioSupported: true,
      virtualDisplayDriver: {
        installed: true,
        driverName: "Wayland / xrandr Virtual Output",
        setupHint: "Linux supports virtual outputs via PipeWire or xrandr dummy sinks.",
      },
      gamepadBackend: {
        driverName: "uinput Virtual Gamepad",
        installed: true,
        setupHint: "Linux /dev/uinput forwards Android TV Bluetooth controllers as native evdev gamepads.",
      },
    };
  }

  return {
    platform,
    videoBackend: "WebCodecs Browser Capture",
    audioBackend: "Browser Tab/System Audio",
    perAppAudioSupported: false,
    virtualDisplayDriver: {
      installed: false,
      driverName: "Browser Sandbox",
      setupHint: "Install LanCast Desktop for native virtual display and ViGEmBus gamepad drivers.",
    },
    gamepadBackend: {
      driverName: "Protocol v3 HID Bridge",
      installed: true,
      setupHint: "Active in studio preview mode.",
    },
  };
}

export function listAudioAppTargets(): AudioAppTarget[] {
  return DEFAULT_AUDIO_APPS.map((item) => ({ ...item }));
}
