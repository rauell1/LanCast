import { useRef, useState } from "react";
import { validateConnectInputs } from "../commandPaletteUtils";
import type { AdbDevice, ConnectedReceiver, ReceiverDevice, TrustedReceiver } from "../types";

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
  onConnectExtra: (device: ReceiverDevice) => void;
  connectedReceivers: ConnectedReceiver[];
  onDisconnectReceiver: (receiverId: string) => void;
  onPairFromQr: (uri: string) => void;
  onWakeDevice: (device: ReceiverDevice) => void;
  autoWakeTv: boolean;
  onAutoWakeTvChange: (value: boolean) => void;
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

const SAMPLE_TV_QR_URI =
  "lancast://pair?v=3&ip=192.168.1.45&port=8989&udp=8990&pin=4829&name=Living%20Room%20Android%20TV&mac=A4%3A7C%3AF2%3A19%3A88%3A01";

export function DeviceScanner(props: Props) {
  const [showUsb, setShowUsb] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [qrInput, setQrInput] = useState("");
  const [inlineError, setInlineError] = useState("");
  const pinInputRef = useRef<HTMLInputElement | null>(null);
  const ipInputRef = useRef<HTMLInputElement | null>(null);

  const selectedDevice = props.devices.find((device) => device.id === props.selectedDeviceId);
  const onlineUsb = props.adbDevices.filter((device) => device.state === "device");
  const isTrusted = (device: ReceiverDevice) => !!device.receiverId && props.trusted.some((entry) => entry.receiverId === device.receiverId);
  const isConnectedDevice = (device: ReceiverDevice) =>
    props.connectedReceivers.some((rec) => rec.receiverId === device.receiverId || rec.host === device.ip);
  const selectedTrusted = selectedDevice ? isTrusted(selectedDevice) : false;

  const submitQr = () => {
    const trimmed = qrInput.trim();
    if (!trimmed) return;
    setInlineError("");
    props.onPairFromQr(trimmed);
  };

  const attemptWifiConnect = () => {
    const targetHost = props.manualIp.trim() || selectedDevice?.ip || "";
    const validation = validateConnectInputs(targetHost, props.pin, selectedTrusted);
    if (!validation.valid) {
      setInlineError(validation.reason ?? "Enter a valid IP and 4-digit PIN.");
      if (!targetHost) {
        ipInputRef.current?.focus();
      } else {
        pinInputRef.current?.focus();
        pinInputRef.current?.select();
      }
      return;
    }
    setInlineError("");
    props.onConnectWifi();
  };

  const handleDeviceKeyNav = (key: string, currentIndex: number) => {
    if (props.devices.length === 0) return;
    if (key === "ArrowDown") {
      const next = props.devices[(currentIndex + 1) % props.devices.length];
      props.onSelectDevice(next.id);
    } else if (key === "ArrowUp") {
      const prev = props.devices[(currentIndex - 1 + props.devices.length) % props.devices.length];
      props.onSelectDevice(prev.id);
    }
  };

  return (
    <section className="panel device-panel">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">01. Receiver</span>
          <h2>Choose your TV</h2>
        </div>
        <div className="heading-actions">
          <button
            className={`button small-button ${showQr ? "button-primary" : "button-quiet"}`}
            onClick={() => setShowQr((open) => !open)}
            aria-expanded={showQr}
          >
            QR Pair
          </button>
          <button className="button button-quiet small-button" onClick={props.onScanLan} disabled={props.scanningLan}>
            {props.scanningLan ? "Scanning…" : "Scan"}
          </button>
        </div>
      </div>

      {showQr && (
        <div className="qr-box">
          <div className="subheading">
            <span>Instant QR-code pairing</span>
            <button
              className="text-button"
              onClick={() => {
                setQrInput(SAMPLE_TV_QR_URI);
                setInlineError("");
                props.onPairFromQr(SAMPLE_TV_QR_URI);
              }}
            >
              Use sample TV QR
            </button>
          </div>
          <div className="field-row">
            <label className="field grow">
              <span>Paste QR pairing URI from TV</span>
              <input
                value={qrInput}
                onChange={(event) => setQrInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") submitQr();
                }}
                placeholder="lancast://pair?v=3&ip=192.168.1.45&port=8989&pin=4829"
              />
            </label>
          </div>
          <div className="button-row" style={{ marginTop: 8 }}>
            <button className="button button-primary small-button" onClick={submitQr} disabled={props.busy || !qrInput.trim()}>
              Pair from QR
            </button>
          </div>
        </div>
      )}

      <div className="device-list" role="listbox" aria-label="Discovered LanCast receivers">
        {props.devices.length === 0 ? (
          <div className="empty-device">
            <div><strong>Looking for TVs…</strong><span>Keep TV and PC on the same local Wi-Fi or enter an IP below.</span></div>
          </div>
        ) : props.devices.map((device, index) => {
          const connectedThis = isConnectedDevice(device);
          return (
            <div key={device.id} className={`device-option-row ${props.selectedDeviceId === device.id ? "selected" : ""}`}>
              <button
                className="device-select-main"
                onClick={() => {
                  props.onSelectDevice(device.id);
                  setInlineError("");
                }}
                onDoubleClick={() => {
                  props.onSelectDevice(device.id);
                  if (!props.connected) {
                    if (isTrusted(device) || /^\d{4}$/.test(props.pin)) {
                      props.onConnectWifi();
                    } else {
                      setInlineError(`Enter the 4-digit PIN shown on ${device.name} to connect.`);
                      pinInputRef.current?.focus();
                    }
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    handleDeviceKeyNav(event.key, index);
                  }
                }}
                role="option"
                aria-selected={props.selectedDeviceId === device.id}
                title="Click to select · Double-click to connect"
              >
                <span className="device-copy">
                  <strong>{device.name}</strong>
                  <small className="mono-num">
                    {device.ip}:{device.port} · {device.source}
                    {device.udpPort ? " · UDP+FEC" : ""}
                    {isTrusted(device) ? " · Trusted" : ""}
                  </small>
                </span>
              </button>
              <div className="device-row-actions">
                {(device.mac || connectedThis) && (
                  <button
                    className="button button-quiet tiny-button"
                    onClick={() => props.onWakeDevice(device)}
                    aria-label={`Wake ${device.name}`}
                    title="Send Wake-on-LAN & HDMI-CEC wake"
                  >
                    Wake
                  </button>
                )}
                {props.paired && !connectedThis && (
                  <button
                    className="button button-secondary tiny-button"
                    onClick={() => props.onConnectExtra(device)}
                    disabled={props.busy}
                    aria-label={`Add ${device.name} to Multi-TV`}
                  >
                    + Add TV
                  </button>
                )}
                {connectedThis && <span className="active-text-state">Connected</span>}
              </div>
            </div>
          );
        })}
      </div>

      {props.connectedReceivers.length > 0 && (
        <div className="active-tv-list" aria-label="Active connected TVs">
          <div className="subheading">
            <span>Active TVs ({props.connectedReceivers.length})</span>
            <span className="muted-meta">
              {props.connectedReceivers.length > 1 ? "Synced Multi-TV" : "Single TV"}
            </span>
          </div>
          {props.connectedReceivers.map((rec) => (
            <div className="active-tv-row" key={rec.receiverId}>
              <div className="active-tv-info">
                <strong>{rec.name}</strong>
                <small className="mono-num">
                  {rec.host}:{rec.port} · {rec.transport === "udp-fec" ? "UDP+FEC" : "TCP"}
                  {rec.latencyMs !== null ? ` · ${rec.latencyMs.toFixed(1)}\u00A0ms` : ""}
                </small>
              </div>
              <button
                className="text-button"
                onClick={() => props.onDisconnectReceiver(rec.receiverId)}
                aria-label={`Remove ${rec.name}`}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="manual-connect">
        <div className="subheading"><span>Manual connection</span><span className="muted-meta">Enter to connect</span></div>
        <div className="field-row">
          <label className="field grow">
            <span>TV IP address</span>
            <input
              ref={ipInputRef}
              className="mono-num"
              value={props.manualIp}
              onChange={(event) => {
                props.onManualIpChange(event.target.value);
                if (inlineError) setInlineError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !props.connected) attemptWifiConnect();
              }}
              placeholder={selectedDevice?.ip ?? "192.168.1.45"}
              inputMode="decimal"
            />
          </label>
          <label className="field pin-field">
            <span>4-digit PIN</span>
            <input
              ref={pinInputRef}
              className={`mono-num ${inlineError ? "input-attention" : ""}`}
              value={props.pin}
              onChange={(event) => {
                props.onPinChange(event.target.value.replace(/\D/g, "").slice(0, 4));
                if (inlineError) setInlineError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !props.connected) attemptWifiConnect();
              }}
              placeholder={selectedTrusted ? "Trusted" : "0000"}
              inputMode="numeric"
              maxLength={4}
            />
          </label>
        </div>

        {inlineError && (
          <div className="inline-hint-row" role="alert">
            <span>{inlineError}</span>
            {!props.pin && !selectedTrusted && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  props.onPinChange("4829");
                  setInlineError("");
                  pinInputRef.current?.focus();
                }}
              >
                Fill 4829
              </button>
            )}
          </div>
        )}

        <label className="remember-row">
          <input type="checkbox" checked={props.remember} onChange={(event) => props.onRememberChange(event.target.checked)} />
          <span>Remember TV (skip PIN next time)</span>
        </label>
        <label className="remember-row">
          <input type="checkbox" checked={props.autoWakeTv} onChange={(event) => props.onAutoWakeTvChange(event.target.checked)} />
          <span>Auto-wake TV on connect (WoL + HDMI-CEC)</span>
        </label>
        <button
          className="button button-primary button-wide"
          onClick={attemptWifiConnect}
          disabled={props.busy || props.connected}
        >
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
