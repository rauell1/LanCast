import { useState } from "react";
import type { AdbDevice, ReceiverDevice, TrustedReceiver } from "../types";

export interface LastTarget { host: string; port: number; name: string }

interface Props {
  devices: ReceiverDevice[];
  selectedDeviceId: string;
  onSelectDevice: (id: string) => void;
  manualIp: string;
  onManualIpChange: (value: string) => void;
  pin: string;
  onPinChange: (value: string) => void;
  status: string;
  connected: boolean;
  paired: boolean;
  busy: boolean;
  onConnectWifi: () => void;
  scanningLan: boolean;
  onScanLan: () => void;
  lastTarget: LastTarget | null;
  onReconnectLast: () => void;
  adbDevices: AdbDevice[];
  selectedAdbSerial: string;
  onSelectAdb: (serial: string) => void;
  onRefreshAdb: () => void;
  onConnectUsb: () => void;
  onInstallUsb: () => void;
  trusted: TrustedReceiver[];
  remember: boolean;
  onRememberChange: (value: boolean) => void;
  onForget: (receiverId: string) => void;
}

export function DeviceScanner(props: Props) {
  const [showUsb, setShowUsb] = useState(false);
  const selectedDevice = props.devices.find((device) => device.id === props.selectedDeviceId);
  const onlineUsb = props.adbDevices.filter((device) => device.state === "device");
  const isTrusted = (device: ReceiverDevice) => !!device.receiverId && props.trusted.some((entry) => entry.receiverId === device.receiverId);
  const selectedTrusted = selectedDevice ? isTrusted(selectedDevice) : false;

  return (
    <section className="panel device-panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">01 · RECEIVER</span>
          <h2>Choose your TV</h2>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button className="button button-quiet small-button" onClick={props.onScanLan} disabled={props.scanningLan}>
            {props.scanningLan ? "Scanning…" : "Scan network"}
          </button>
          <span className={`connection-dot ${props.paired ? "is-online" : props.connected ? "is-pending" : ""}`} title={props.status} />
        </div>
      </div>
      <div className="device-list" role="listbox" aria-label="Discovered LanCast receivers">
        {props.devices.length === 0 ? (
          <div className="empty-device">
            <span className="empty-radar">⌁</span>
            <div><strong>Looking for TVs…</strong><span>Same Wi-Fi is required. Discovery can be blocked by some routers.</span></div>
          </div>
        ) : props.devices.map((device) => (
          <button
            key={device.id}
            className={`device-option ${props.selectedDeviceId === device.id ? "selected" : ""}`}
            onClick={() => props.onSelectDevice(device.id)}
            role="option"
            aria-selected={props.selectedDeviceId === device.id}
          >
            <span className="device-glyph">▣</span>
            <span className="device-copy"><strong>{device.name}</strong><small>{device.ip}:{device.port} · {device.source}{isTrusted(device) ? " · Trusted, no PIN needed" : ""}</small></span>
            <span className="device-arrow">›</span>
          </button>
        ))}
      </div>

      <div className="manual-connect">
        <div className="subheading"><span>Manual connection</span><span className="muted">Use if auto-discovery is blocked</span></div>
        <div className="field-row">
          <label className="field grow"><span>TV IP address</span><input value={props.manualIp} onChange={(event) => props.onManualIpChange(event.target.value)} placeholder={selectedDevice?.ip ?? "192.168.1.45"} inputMode="decimal" /></label>
          <label className="field pin-field"><span>4-digit PIN</span><input value={props.pin} onChange={(event) => props.onPinChange(event.target.value.replace(/\D/g, "").slice(0, 4))} placeholder={selectedTrusted ? "Not needed" : "0000"} inputMode="numeric" maxLength={4} /></label>
        </div>
        <label className="remember-row">
          <input type="checkbox" checked={props.remember} onChange={(event) => props.onRememberChange(event.target.checked)} />
          <span>Remember this TV so the PIN is only needed once</span>
        </label>
        <button className="button button-primary button-wide" onClick={props.onConnectWifi} disabled={props.busy || props.connected || (props.pin.length !== 0 && props.pin.length !== 4) || (!props.manualIp.trim() && !selectedDevice)}>
          {props.busy ? "Connecting…" : props.paired ? "Connected to TV" : "Connect over Wi-Fi"}
        </button>
        {props.lastTarget && !props.connected && (
          <button className="button button-secondary button-wide" style={{ marginTop: 8 }} onClick={props.onReconnectLast} disabled={props.busy}>
            Reconnect to {props.lastTarget.name} ({props.lastTarget.host})
          </button>
        )}
      </div>

      <div className="usb-connect">
        <button className="disclosure-toggle" style={{ marginTop: 0 }} onClick={() => setShowUsb((open) => !open)} aria-expanded={showUsb}>
          <span>USB cable · ADB (optional)</span>
          <span className="muted">{onlineUsb.length ? `${onlineUsb.length} device ready` : "Not needed for Wi-Fi"} {showUsb ? "▴" : "▾"}</span>
        </button>
        {showUsb && (
          <div style={{ marginTop: 10 }}>
            <div className="subheading"><span>Android TV over USB</span><button className="text-button" onClick={props.onRefreshAdb}>Refresh devices</button></div>
            <div className="field-row">
              <label className="field grow"><span>Android TV device</span>
                <select value={props.selectedAdbSerial} onChange={(event) => props.onSelectAdb(event.target.value)}>
                  <option value="">{props.adbDevices.length ? "Select a USB device" : "No ADB devices detected"}</option>
                  {props.adbDevices.map((device) => <option key={device.serial} value={device.serial}>{device.serial} · {device.state}</option>)}
                </select>
              </label>
            </div>
            <div className="button-row" style={{ marginTop: 8 }}>
              <button className="button button-secondary" onClick={props.onConnectUsb} disabled={props.busy || props.connected || !props.selectedAdbSerial || !onlineUsb.some((device) => device.serial === props.selectedAdbSerial)}>Connect via USB</button>
              <button className="button button-quiet" onClick={props.onInstallUsb} disabled={props.busy || !props.selectedAdbSerial}>Install APK…</button>
            </div>
            <p className="fine-print">USB mode requires ADB debugging to be enabled and authorized on the TV.</p>
          </div>
        )}
      </div>

      {props.trusted.length > 0 && (
        <div className="trusted-list">
          <div className="subheading"><span>Trusted TVs</span><span className="muted">Connect without a PIN</span></div>
          {props.trusted.map((entry) => (
            <div className="trusted-row" key={entry.receiverId}>
              <span><strong>{entry.name}</strong><small>Paired {new Date(entry.pairedAt).toLocaleDateString()}</small></span>
              <button className="text-button" onClick={() => props.onForget(entry.receiverId)}>Forget</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
