import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Play, RefreshCw, Smartphone, Square, Wifi } from 'lucide-react';
import {
  isTauriRuntime,
  nativeGetRemoteServerStatus,
  nativeStartRemoteServer,
  nativeStopRemoteServer,
} from '../lib/tauriBridge';
import { REMOTE_DEFAULT_PORT, type RemoteServerStatus } from '../lib/remoteProtocol';

export function MobileRemoteTab() {
  const isTauri = isTauriRuntime();
  const [port, setPort] = useState(REMOTE_DEFAULT_PORT);
  const [status, setStatus] = useState<RemoteServerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [selectedIp, setSelectedIp] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'url' | 'pin' | null>(null);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const activeIp =
    selectedIp && status?.hostIps?.includes(selectedIp)
      ? selectedIp
      : (status?.primaryIp ?? status?.hostIps?.[0] ?? '127.0.0.1');

  const activeWsUrl = status?.running
    ? `ws://${activeIp}:${status.port}/ws?token=${status.pin}`
    : null;

  const refreshStatus = useCallback(async () => {
    if (!isTauri) return;
    const next = await nativeGetRemoteServerStatus();
    if (next) setStatus(next);
  }, [isTauri]);

  useEffect(() => {
    refreshStatus();
    const timer = isTauri ? window.setInterval(refreshStatus, 2500) : null;
    return () => {
      if (timer) window.clearInterval(timer);
    };
  }, [isTauri, refreshStatus]);

  useEffect(() => {
    const canvas = qrCanvasRef.current;
    if (!canvas || !status?.running || !activeWsUrl) return;
    QRCode.toCanvas(canvas, activeWsUrl, {
      width: 176,
      margin: 2,
      color: {
        dark: '#0d0f12',
        light: '#edf0f3',
      },
    }).catch(() => {});
  }, [activeWsUrl, status?.running]);

  const handleStart = async () => {
    setBusy(true);
    try {
      const next = await nativeStartRemoteServer(port);
      if (next) setStatus(next);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      const next = await nativeStopRemoteServer();
      if (next) setStatus(next);
    } finally {
      setBusy(false);
    }
  };

  const copyText = (value: string, field: 'url' | 'pin') => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((curr) => (curr === field ? null : curr));
      }, 1500);
    }).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-vj-border bg-vj-canvas p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-vj-primary-border bg-vj-primary-soft text-vj-primary">
              <Smartphone className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-[13px] font-semibold text-vj-text">
                VJexa Mobile Remote (Wi-Fi / USB)
              </h3>
              <p className="text-[11px] text-vj-text-muted">
                Control decks, layers, blackout, flash, and master sliders from the VJexa Android APK.
              </p>
            </div>
          </div>

          <span
            className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
              status?.running
                ? 'border-vj-success-border bg-vj-success-soft text-vj-success-text'
                : 'border-vj-border bg-vj-surface text-vj-text-faint'
            }`}
          >
            {status?.running ? 'Running' : 'Stopped'}
          </span>
        </div>

        {!isTauri ? (
          <div className="rounded-md border border-vj-secondary-border bg-vj-secondary-soft px-3 py-2.5 text-[11px] leading-relaxed text-vj-secondary-pale">
            The local WebSocket server runs inside the VJexa Windows desktop app. You can preview the vertical mobile layout right now by opening{' '}
            <code className="font-mono text-vj-secondary-text">/?mobile=1</code>.
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <label className="flex items-center gap-2 text-[12px] text-vj-text-secondary">
              <span>Port</span>
              <input
                type="number"
                min={1024}
                max={65535}
                disabled={status?.running || busy}
                value={status?.running ? status.port : port}
                onChange={(e) => setPort(Number(e.target.value) || REMOTE_DEFAULT_PORT)}
                className="vj-input h-8 w-24 font-mono text-[12px]"
              />
            </label>

            {status?.running ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleStop}
                className="vj-btn vj-btn-secondary h-8 text-vj-danger-text"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop Server</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleStart}
                className="vj-btn vj-btn-primary h-8"
              >
                {busy ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>Start Server</span>
              </button>
            )}

            {status?.running && (
              <span className="ml-auto flex items-center gap-1.5 font-mono text-[11px] text-vj-text-muted">
                <Wifi className="h-3.5 w-3.5 text-vj-primary" />
                {status.clientCount} connected
              </span>
            )}
          </div>
        )}

        {status?.error && (
          <div className="rounded-md border border-vj-danger-border bg-vj-danger-soft px-3 py-2 text-[11px] text-vj-danger-text">
            {status.error}
          </div>
        )}
      </div>

      {status?.running && (
        <div className="grid grid-cols-1 gap-4 rounded-lg border border-vj-border bg-vj-canvas p-4 sm:grid-cols-[auto_1fr] sm:items-center">
          <div className="mx-auto overflow-hidden rounded-lg border border-vj-border bg-[#edf0f3] p-2">
            <canvas ref={qrCanvasRef} width={176} height={176} className="block" />
          </div>

          <div className="space-y-3 min-w-0">
            <div>
              <div className="mb-1 text-[11px] text-vj-text-muted">Connection URL (QR payload)</div>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-md border border-vj-border bg-vj-surface px-2.5 py-1.5 font-mono text-[11px] text-vj-primary-text">
                  {activeWsUrl}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(activeWsUrl ?? '', 'url')}
                  className="vj-btn vj-btn-secondary vj-btn-sm"
                >
                  {copiedField === 'url' ? (
                    <Check className="h-3.5 w-3.5 text-vj-success-text" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedField === 'url' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="mb-1 text-[11px] text-vj-text-muted">Desktop IP</div>
                {status.hostIps.length > 1 ? (
                  <select
                    aria-label="Desktop LAN IP"
                    value={activeIp}
                    onChange={(e) => setSelectedIp(e.target.value)}
                    className="vj-select h-8 font-mono text-[12px]"
                  >
                    {status.hostIps.map((ip) => (
                      <option key={ip} value={ip}>
                        {ip}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded-md border border-vj-border bg-vj-surface px-2.5 py-1.5 font-mono text-[12px] text-vj-text">
                    {activeIp}
                  </div>
                )}
              </div>
              <div>
                <div className="mb-1 text-[11px] text-vj-text-muted">Session PIN</div>
                <button
                  type="button"
                  onClick={() => copyText(status.pin, 'pin')}
                  className="flex w-full items-center justify-between rounded-md border border-vj-primary-border bg-vj-primary-soft px-2.5 py-1.5 font-mono text-[13px] font-semibold tracking-widest text-vj-primary-text cursor-pointer"
                >
                  <span>{status.pin}</span>
                  {copiedField === 'pin' ? (
                    <Check className="h-3.5 w-3.5 text-vj-success-text" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 opacity-70" />
                  )}
                </button>
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-vj-text-muted">
              Keep your phone and PC on the same Wi-Fi network or hotspot. When prompted by Windows Firewall, allow VJexa on Private Networks.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
