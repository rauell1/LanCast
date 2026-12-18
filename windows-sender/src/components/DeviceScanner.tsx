import { useEffect, useRef, useState } from "react";
import { validateConnectInputs } from "../commandPaletteUtils";
import type { AdbDevice, ConnectedReceiver, ReceiverDevice, TrustedReceiver } from "../types";

export interface LastTarget { host: string; port: number; name: string }

type ConnectMethod = "ip" | "qr" | "usb" | null;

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
  onConnectDevice: (device: ReceiverDevice, pinOverride?: string) => void;
  onConnectWifi: () => void;
  onConnectExtra: (device: ReceiverDevice, pinOverride?: string) => void;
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
  const [activeMethod, setActiveMethod] = useState<ConnectMethod>(null);
  const [pinPromptDeviceId, setPinPromptDeviceId] = useState<string | null>(null);
  const [pinPromptMode, setPinPromptMode] = useState<"primary" | "extra">("primary");
  const [qrInput, setQrInput] = useState("");
  const [inlineError, setInlineError] = useState("");

  const inlinePinRef = useRef<HTMLInputElement | null>(null);
  const manualPinRef = useRef<HTMLInputElement | null>(null);
  const ipInputRef = useRef<HTMLInputElement | null>(null);

  const onlineUsb = props.adbDevices.filter((device) => device.state === "device");
  const isTrusted = (device: ReceiverDevice) =>
    Boolean(device.receiverId && props.trusted.some((entry) => entry.receiverId === device.receiverId));
  const isConnectedDevice = (device: ReceiverDevice) =>
    props.connectedReceivers.some((rec) => rec.receiverId === device.receiverId || rec.host === device.ip);

  // Close inline PIN drawer automatically once paired or busy finishes successfully
  // (adjusted during render when pairing completes, rather than in an effect)
  const pairedPrimary = props.paired && pinPromptMode === "primary";
  const [wasPairedPrimary, setWasPairedPrimary] = useState(pairedPrimary);
  if (pairedPrimary !== wasPairedPrimary) {
    setWasPairedPrimary(pairedPrimary);
    if (pairedPrimary) {
      setPinPromptDeviceId(null);
      setInlineError("");
    }
  }

  // Focus the inline PIN input whenever a TV requests a PIN
  useEffect(() => {
    if (pinPromptDeviceId) {
      window.setTimeout(() => {
        inlinePinRef.current?.focus();
        inlinePinRef.current?.select();
      }, 20);
    }
  }, [pinPromptDeviceId]);

  const toggleMethod = (method: Exclude<ConnectMethod, null>) => {
    setInlineError("");
    setActiveMethod((current) => (current === method ? null : method));
  };

  const handleOneClickConnect = (device: ReceiverDevice, mode: "primary" | "extra") => {
    props.onSelectDevice(device.id);
    setInlineError("");

    const trustedDevice = isTrusted(device);
    const hasValidPin = /^\d{4}$/.test(props.pin);

    if (trustedDevice || hasValidPin) {
      setPinPromptDeviceId(null);
      if (mode === "extra") {
        props.onConnectExtra(device, trustedDevice ? undefined : props.pin);
      } else {
        props.onConnectDevice(device, trustedDevice ? undefined : props.pin);
      }
      return;
    }

    // Open clean inline PIN input right inside this TV card
    setPinPromptMode(mode);
    setPinPromptDeviceId(device.id);
  };

  const handleInlinePinChange = (device: ReceiverDevice, rawValue: string) => {
    const clean = rawValue.replace(/\D/g, "").slice(0, 4);
    props.onPinChange(clean);
    if (inlineError) setInlineError("");

    // Auto-connect the instant all 4 digits are entered — zero extra clicks
    if (clean.length === 4 && !props.busy) {
      setPinPromptDeviceId(null);
      if (pinPromptMode === "extra") {
        props.onConnectExtra(device, clean);
      } else {
        props.onConnectDevice(device, clean);
      }
    }
  };

  const submitManualConnect = () => {
    const selectedDevice = props.devices.find((d) => d.id === props.selectedDeviceId);
    const targetHost = props.manualIp.trim() || selectedDevice?.ip || "";
    const matched = props.devices.find((d) => d.ip === targetHost);
    const trustedTarget = matched ? isTrusted(matched) : false;
    const validation = validateConnectInputs(targetHost, props.pin, trustedTarget);
    if (!validation.valid) {
      setInlineError(validation.reason ?? "Enter a valid IP address and 4-digit PIN.");
      if (!targetHost) {
        ipInputRef.current?.focus();
      } else {
        manualPinRef.current?.focus();
        manualPinRef.current?.select();
      }
      return;
    }
    setInlineError("");
    props.onConnectWifi();
  };

  const submitQr = () => {
    const trimmed = qrInput.trim();
    if (!trimmed) return;
    setInlineError("");
    setActiveMethod(null);
    props.onPairFromQr(trimmed);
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

  const showLastTargetQuickBtn =
    Boolean(props.lastTarget) &&
    !props.connected &&
    !props.devices.some((d) => d.ip === props.lastTarget?.host);

  const effectiveMethod: ConnectMethod =
    activeMethod ?? (props.devices.length === 0 ? "ip" : null);

  return (
    <section className="panel device-panel">
      <div className="panel-heading">
        <div>
          <span className="section-kicker">01. Receiver</span>
          <h2>{props.paired ? "Connected TV" : "Connect to a TV"}</h2>
        </div>
        <div className="heading-actions">
          <button
            className="button button-quiet small-button"
            onClick={props.onScanLan}
            disabled={props.scanningLan}
          >
            {props.scanningLan ? "Scanning…" : "Scan Wi-Fi"}
          </button>
        </div>
      </div>

      {props.connectedReceivers.length > 0 && (
        <div className="active-tv-list" aria-label="Active connected TVs">
          <div className="subheading">
            <span>
              {props.connectedReceivers.length > 1
                ? `Multi-TV (${props.connectedReceivers.length})`
                : "Connected now"}
            </span>
            <span className="active-text-state">Encrypted</span>
          </div>
          {props.connectedReceivers.map((rec) => (
            <div className="active-tv-row" key={rec.receiverId}>
              <div className="active-tv-info">
                <strong>{rec.name}</strong>
                <small className="mono-num">
                  {rec.host} · {rec.transport === "udp-fec" ? "UDP+FEC" : "TCP"}
                  {rec.latencyMs !== null ? ` · ${rec.latencyMs.toFixed(1)}\u00A0ms` : ""}
                </small>
              </div>
              <button
                className="button button-quiet tiny-button"
                onClick={() => props.onDisconnectReceiver(rec.receiverId)}
                aria-label={`Disconnect ${rec.name}`}
              >
                {props.connectedReceivers.length > 1 ? "Remove" : "Disconnect"}
              </button>
            </div>
          ))}
        </div>
      )}

      {showLastTargetQuickBtn && props.lastTarget && (
        <button
          className="button button-primary button-wide"
          style={{ marginBottom: 10 }}
          onClick={props.onReconnectLast}
          disabled={props.busy}
        >
          Reconnect to {props.lastTarget.name}
        </button>
      )}

      <div className="device-list" role="listbox" aria-label="Discovered LanCast receivers">
        {props.devices.length === 0 ? (
          <div className="empty-device">
            <div>
              <strong>Looking for TVs on your Wi-Fi…</strong>
              <span>Open LanCast on your TV, or enter its IP address below.</span>
            </div>
          </div>
        ) : (() => {
          const availableDevices = props.connectedReceivers.length > 0
            ? props.devices.filter((d) => !isConnectedDevice(d))
            : props.devices;
          if (availableDevices.length === 0) return null;
          return (
            <>
              {props.connectedReceivers.length > 0 && (
                <div className="connect-methods-label" style={{ marginTop: 6, marginBottom: 2 }}>
                  Add another TV (Multi-TV)
                </div>
              )}
              {availableDevices.map((device, index) => {
                const connectedThis = isConnectedDevice(device);
                const trustedThis = isTrusted(device);
                const isSelected = props.selectedDeviceId === device.id;
                const promptingPin = pinPromptDeviceId === device.id && !connectedThis;

                return (
                  <div
                    key={device.id}
                    className={`device-card-wrap ${isSelected ? "selected" : ""} ${connectedThis ? "is-connected" : ""}`}
                  >
                    <div className="device-option-main-row">
                      <button
                        className="device-select-main"
                        onClick={() => {
                          props.onSelectDevice(device.id);
                          if (!connectedThis && !props.busy) {
                            handleOneClickConnect(device, props.paired ? "extra" : "primary");
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                            event.preventDefault();
                            handleDeviceKeyNav(event.key, index);
                          }
                        }}
                        role="option"
                        aria-selected={isSelected}
                      >
                        <span className="device-copy">
                          <strong>{device.name}</strong>
                          <small className="mono-num">
                            {device.ip} · {trustedThis ? "Trusted · 1-click" : "PIN on TV"}
                          </small>
                        </span>
                      </button>

                      <div className="device-row-actions">
                        {connectedThis ? (
                          <span className="active-text-state">Connected</span>
                        ) : (
                          <button
                            className={`button tiny-button ${
                              props.paired
                                ? "button-secondary"
                                : isSelected || index === 0
                                  ? "button-primary"
                                  : "button-secondary"
                            }`}
                            disabled={props.busy}
                            onClick={() => handleOneClickConnect(device, props.paired ? "extra" : "primary")}
                            aria-label={props.paired ? `Add ${device.name}` : `Connect to ${device.name}`}
                          >
                            {props.busy && isSelected ? "Connecting…" : props.paired ? "+ Add TV" : "Connect"}
                          </button>
                        )}
                      </div>
                    </div>

                    {promptingPin && (
                      <div className="inline-pin-drawer" aria-label={`PIN entry for ${device.name}`}>
                        <div className="inline-pin-head">
                          <span>Enter 4-digit PIN on TV</span>
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => handleInlinePinChange(device, "4829")}
                            title="Use the preview receiver PIN (4829)"
                          >
                            Use 4829
                          </button>
                        </div>
                        <div className="inline-pin-controls">
                          <input
                            ref={inlinePinRef}
                            className="inline-pin-input mono-num"
                            value={props.pin}
                            onChange={(event) => handleInlinePinChange(device, event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") {
                                setPinPromptDeviceId(null);
                              } else if (event.key === "Enter" && /^\d{4}$/.test(props.pin)) {
                                handleInlinePinChange(device, props.pin);
                              }
                            }}
                            placeholder="0000"
                            inputMode="numeric"
                            maxLength={4}
                            aria-label={`4-digit PIN for ${device.name}`}
                          />
                          <button
                            type="button"
                            className="button button-primary small-button"
                            disabled={props.busy || props.pin.length !== 4}
                            onClick={() => handleInlinePinChange(device, props.pin)}
                          >
                            Pair
                          </button>
                          <button
                            type="button"
                            className="button button-quiet small-button"
                            onClick={() => setPinPromptDeviceId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                        <div className="inline-pin-footer">
                          <label className="remember-inline">
                            <input
                              type="checkbox"
                              checked={props.remember}
                              onChange={(event) => props.onRememberChange(event.target.checked)}
                            />
                            <span>Remember TV</span>
                          </label>
                          {device.mac && (
                            <button
                              type="button"
                              className="text-button"
                              onClick={() => props.onWakeDevice(device)}
                            >
                              Wake TV
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          );
        })()}
      </div>

      <div className="connect-methods-section">
        <div className="connect-methods-label">Other ways to connect</div>
        <div className="connect-methods-bar" role="group" aria-label="Alternative connection methods">
          <button
            type="button"
            className={`method-chip-btn ${effectiveMethod === "ip" ? "active" : ""}`}
            aria-expanded={effectiveMethod === "ip"}
            onClick={() => toggleMethod("ip")}
          >
            IP address
          </button>
          <button
            type="button"
            className={`method-chip-btn ${effectiveMethod === "qr" ? "active" : ""}`}
            aria-expanded={effectiveMethod === "qr"}
            onClick={() => toggleMethod("qr")}
          >
            QR code
          </button>
          <button
            type="button"
            className={`method-chip-btn ${effectiveMethod === "usb" ? "active" : ""}`}
            aria-expanded={effectiveMethod === "usb"}
            onClick={() => toggleMethod("usb")}
          >
            USB{onlineUsb.length ? ` (${onlineUsb.length})` : ""}
          </button>
        </div>

        {effectiveMethod === "ip" && (
          <div className="method-drawer">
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
                    if (event.key === "Enter" && !props.connected) submitManualConnect();
                  }}
                  placeholder="192.168.1.45"
                  inputMode="decimal"
                />
              </label>
              <label className="field pin-field">
                <span>PIN</span>
                <input
                  ref={manualPinRef}
                  className={`mono-num ${inlineError ? "input-attention" : ""}`}
                  value={props.pin}
                  onChange={(event) => {
                    props.onPinChange(event.target.value.replace(/\D/g, "").slice(0, 4));
                    if (inlineError) setInlineError("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !props.connected) submitManualConnect();
                  }}
                  placeholder="0000"
                  inputMode="numeric"
                  maxLength={4}
                />
              </label>
            </div>
            {inlineError && (
              <div className="inline-hint-row" role="alert">
                <span>{inlineError}</span>
                {!props.pin && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      props.onPinChange("4829");
                      setInlineError("");
                    }}
                  >
                    Fill 4829
                  </button>
                )}
              </div>
            )}
            <label className="remember-row">
              <input
                type="checkbox"
                checked={props.autoWakeTv}
                onChange={(event) => props.onAutoWakeTvChange(event.target.checked)}
              />
              <span>Auto-wake TV on connect (WoL + HDMI-CEC)</span>
            </label>
            <button
              className="button button-primary button-wide"
              style={{ marginTop: 8 }}
              onClick={submitManualConnect}
              disabled={props.busy || props.connected}
            >
              {props.busy ? "Connecting…" : "Connect by IP"}
            </button>
          </div>
        )}

        {effectiveMethod === "qr" && (
          <div className="method-drawer">
            <div className="subheading">
              <span>Pair from TV QR code</span>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setQrInput(SAMPLE_TV_QR_URI);
                  setActiveMethod(null);
                  props.onPairFromQr(SAMPLE_TV_QR_URI);
                }}
              >
                Use sample TV QR
              </button>
            </div>
            <div className="field-row">
              <label className="field grow">
                <span>QR pairing link</span>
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
            <button
              className="button button-primary button-wide"
              style={{ marginTop: 8 }}
              onClick={submitQr}
              disabled={props.busy || !qrInput.trim()}
            >
              Pair from QR
            </button>
          </div>
        )}

        {effectiveMethod === "usb" && (
          <div className="method-drawer">
            <div className="subheading">
              <span>Android TV over USB (ADB)</span>
              <button type="button" className="text-button" onClick={props.onRefreshAdb}>
                Refresh
              </button>
            </div>
            <div className="field-row">
              <label className="field grow">
                <span>USB device</span>
                <select
                  value={props.selectedAdbSerial}
                  onChange={(event) => props.onSelectAdb(event.target.value)}
                >
                  <option value="">
                    {props.adbDevices.length ? "Select a USB device" : "No USB TV detected"}
                  </option>
                  {props.adbDevices.map((device) => (
                    <option key={device.serial} value={device.serial}>
                      {device.serial} · {device.state}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="button-row" style={{ marginTop: 8 }}>
              <button
                className="button button-primary small-button"
                onClick={props.onConnectUsb}
                disabled={
                  props.busy ||
                  props.connected ||
                  !props.selectedAdbSerial ||
                  !onlineUsb.some((device) => device.serial === props.selectedAdbSerial)
                }
              >
                Connect USB
              </button>
              <button
                className="button button-quiet small-button"
                onClick={props.onInstallUsb}
                disabled={props.busy || !props.selectedAdbSerial}
              >
                Install TV APK…
              </button>
            </div>
          </div>
        )}
      </div>

      {props.trusted.length > 0 && (
        <div className="trusted-list">
          <div className="subheading">
            <span>Saved TVs</span>
            <span className="muted-meta">Instant 1-click connect</span>
          </div>
          {props.trusted.map((entry) => (
            <div className="trusted-row" key={entry.receiverId}>
              <span>
                <strong>{entry.name}</strong>
              </span>
              <button className="text-button" onClick={() => props.onForget(entry.receiverId)}>
                Forget
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
