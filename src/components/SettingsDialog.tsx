import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Coffee,
  Cpu,
  Download,
  Keyboard,
  Loader2,
  Mic,
  Monitor,
  RefreshCw,
  SlidersHorizontal,
  Smartphone,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AvailableUpdateInfo,
  CompositorBackend,
  EngineCapabilities,
  EngineMetrics,
  FfmpegInstallProgress,
  GridSize,
  OutputEngineMode,
  OutputSettings,
  PerformanceMode,
  RemoteAnnouncement,
  ShortcutActionName,
  UpdatePreferences,
  UpdateStatus,
  UpdaterStatusInfo,
} from '../types';
import type { DownloadProgress } from '../lib/updater';
import {
  APP_DISPLAY_VERSION,
  DEFAULT_PERMISSIONS,
  RESOLUTION_PRESETS,
  normalizePermissions,
} from '../lib/media';
import { resolvePerformanceProfile } from '../lib/performance';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_NAMES,
  eventToKeyString,
  findShortcutConflict,
} from '../lib/shortcuts';
import {
  formatBinarySourceLabel,
  isTauriRuntime,
  nativeCheckEngineCapabilities,
  nativeGetExternalVideoIoStatus,
  nativeGetRendererStatus,
  nativeInstallFfmpegRuntime,
  nativeSetExternalVideoIoConfig,
  subscribeFfmpegInstallProgress,
  type ExternalVideoIoStatusPayload,
} from '../lib/tauriBridge';
import {
  AudioReactiveEngine,
  DEFAULT_AUDIO_INPUT_DEVICE_ID,
  MAX_AUDIO_INPUT_SENSITIVITY,
  MIN_AUDIO_INPUT_SENSITIVITY,
  describeAudioInputError,
  getAudioInputKindTag,
  listAudioInputDevices,
  normalizeAudioSensitivity,
  subscribeAudioDeviceChange,
  type AudioInputDevice,
} from '../lib/audioReactive';
import { UpdateCenterTab } from './UpdateCenter';
import { MobileRemoteTab } from './MobileRemoteTab';
import { DialogFrame } from './ui/DialogFrame';

type SettingsTabId = 'output' | 'shortcuts' | 'preferences' | 'engine' | 'remote' | 'updates';

function formatCompositorBackend(backend: CompositorBackend): string {
  switch (backend) {
    case 'webgl':
      return 'WebGL GPU';
    case 'direct-zero-copy':
      return 'Direct Zero-Copy';
    case 'd3d11':
      return 'Direct3D 11';
    default:
      return 'Canvas2D (Fallback)';
  }
}

interface SettingsDialogProps {
  settings: OutputSettings;
  shortcuts: Record<ShortcutActionName, string>;
  engineMetrics: EngineMetrics;
  getLiveEngineMetrics?: () => EngineMetrics;
  updateState: {
    status: UpdateStatus;
    statusMessage: string;
    availableUpdate: AvailableUpdateInfo | null;
    progress: DownloadProgress | null;
    prefs: UpdatePreferences;
    updaterStatus: UpdaterStatusInfo | null;
    announcements: RemoteAnnouncement[];
    onCheckNow: () => void;
    onToggleAutoCheck: (enabled: boolean) => void;
    onUpdateNow: () => void;
    onRemindLater: () => void;
  };
  onSaveSettings: (next: OutputSettings) => void;
  onSaveShortcuts: (next: Record<ShortcutActionName, string>) => void;
  onClose: () => void;
  initialTab?: SettingsTabId;
}

export function SettingsDialog({
  settings,
  shortcuts,
  engineMetrics,
  getLiveEngineMetrics,
  updateState,
  onSaveSettings,
  onSaveShortcuts,
  onClose,
  initialTab = 'output',
}: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [draftSettings, setDraftSettings] = useState<OutputSettings>({ ...settings });
  const [draftShortcuts, setDraftShortcuts] = useState<Record<ShortcutActionName, string>>({
    ...shortcuts,
  });
  const [recording, setRecording] = useState<ShortcutActionName | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [refreshingCaps, setRefreshingCaps] = useState(false);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const [ffmpegProgress, setFfmpegProgress] = useState<FfmpegInstallProgress | null>(null);
  const [ffmpegError, setFfmpegError] = useState<string | null>(null);
  const [audioDevices, setAudioDevices] = useState<AudioInputDevice[]>([]);
  const [refreshingAudioDevices, setRefreshingAudioDevices] = useState(false);
  const [testingMic, setTestingMic] = useState(false);
  const [testMicLevel, setTestMicLevel] = useState(0);
  const [testMicLabel, setTestMicLabel] = useState<string | null>(null);
  const [testMicError, setTestMicError] = useState<string | null>(null);
  const [testMicNoSignal, setTestMicNoSignal] = useState(false);
  const [liveMetrics, setLiveMetrics] = useState<EngineMetrics>(engineMetrics);
  const [externalIoStatus, setExternalIoStatus] = useState<ExternalVideoIoStatusPayload | null>(null);
  const isTauri = isTauriRuntime();

  const [testEngine] = useState<AudioReactiveEngine>(() => new AudioReactiveEngine());
  const mountedRef = useRef(true);

  const refreshAudioDevices = useCallback(async () => {
    if (mountedRef.current) setRefreshingAudioDevices(true);
    try {
      const list = await listAudioInputDevices();
      if (mountedRef.current) setAudioDevices(list);
    } catch {
      // ignore enumeration error before permission
    } finally {
      if (mountedRef.current) setRefreshingAudioDevices(false);
    }
  }, []);

  const stopMicTest = useCallback(() => {
    testEngine.stop();
    if (!mountedRef.current) return;
    setTestingMic(false);
    setTestMicLevel(0);
    setTestMicLabel(null);
    setTestMicNoSignal(false);
  }, [testEngine]);

  const startMicTest = useCallback(
    async (deviceId: string, sensitivity: number) => {
      setTestMicError(null);
      setTestMicNoSignal(false);
      try {
        const res = await testEngine.start({ deviceId, sensitivity });
        if (!mountedRef.current) {
          testEngine.stop();
          return;
        }
        if (!res.deviceId) {
          return;
        }
        setTestingMic(true);
        setTestMicLabel(res.label);
        if (res.usedFallback && deviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID) {
          setTestMicError(
            `Saved device unavailable — testing "${res.label}" instead.`
          );
        }
        void refreshAudioDevices();
      } catch (err) {
        if (!mountedRef.current) return;
        stopMicTest();
        setTestMicError(describeAudioInputError(err));
      }
    },
    [refreshAudioDevices, stopMicTest, testEngine]
  );

  useEffect(() => {
    mountedRef.current = true;
    void refreshAudioDevices();
    if (isTauri) {
      void nativeGetExternalVideoIoStatus().then((st) => {
        if (mountedRef.current && st) setExternalIoStatus(st);
      });
    }
    const unsubDevices = subscribeAudioDeviceChange(() => {
      void refreshAudioDevices();
    });
    return () => {
      mountedRef.current = false;
      unsubDevices();
      testEngine.stop();
    };
  }, [isTauri, refreshAudioDevices, testEngine]);

  useEffect(() => {
    testEngine.setSensitivity(
      normalizeAudioSensitivity(draftSettings.audioInputSensitivity)
    );
  }, [draftSettings.audioInputSensitivity, testEngine]);

  useEffect(() => {
    if (tab !== 'preferences' && testingMic) {
      stopMicTest();
    }
  }, [stopMicTest, tab, testingMic]);

  useEffect(() => {
    if (!testingMic) return;
    let raf = 0;
    let active = true;
    let lastSignalAt = Date.now();
    const tick = () => {
      if (!active || !testEngine.isRunning()) return;
      const lvl = testEngine.getRawLevel();
      setTestMicLevel(lvl);
      if (lvl > 0.025) {
        lastSignalAt = Date.now();
        setTestMicNoSignal(false);
      } else if (Date.now() - lastSignalAt > 2800) {
        setTestMicNoSignal(true);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      active = false;
      cancelAnimationFrame(raf);
    };
  }, [testEngine, testingMic]);

  const refreshCapabilities = useCallback(async () => {
    setRefreshingCaps(true);
    try {
      const caps = await nativeCheckEngineCapabilities();
      if (mountedRef.current) setCapabilities(caps);
    } finally {
      if (mountedRef.current) setRefreshingCaps(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    nativeCheckEngineCapabilities().then((caps) => {
      if (active) setCapabilities(caps);
    });
    const unsub = subscribeFfmpegInstallProgress((prog) => {
      if (active) setFfmpegProgress(prog);
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Lightweight 1Hz status poll while viewing the Media Engine tab (does not re-run ffmpeg -version probes)
  useEffect(() => {
    if (tab !== 'engine') return;
    let active = true;
    const poll = () => {
      if (active && getLiveEngineMetrics) {
        setLiveMetrics(getLiveEngineMetrics());
      }
      if (!isTauri) return;
      nativeGetRendererStatus()
        .then((renderer) => {
          if (!active || !renderer) return;
          setCapabilities((prev) => (prev ? { ...prev, nativeRenderer: renderer } : prev));
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [getLiveEngineMetrics, isTauri, tab]);

  const handleInstallFfmpeg = async () => {
    setFfmpegError(null);
    setInstallingFfmpeg(true);
    setFfmpegProgress({ stage: 'resolving', percent: 5, message: 'Starting verified FFmpeg setup...' });
    try {
      await nativeInstallFfmpegRuntime();
      await refreshCapabilities();
    } catch (err) {
      if (mountedRef.current) {
        setFfmpegError(err instanceof Error ? err.message : 'Failed to install FFmpeg runtime.');
      }
    } finally {
      if (mountedRef.current) setInstallingFfmpeg(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !recording) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, recording]);

  const handleSave = () => {
    const conflict = findShortcutConflict(draftShortcuts);
    if (conflict) {
      setTab('shortcuts');
      setError(conflict);
      return;
    }
    const safeW = Number.isFinite(draftSettings.width) ? draftSettings.width : 1920;
    const safeH = Number.isFinite(draftSettings.height) ? draftSettings.height : 1080;
    const width = Math.max(320, Math.min(7680, Math.round(safeW)));
    const height = Math.max(180, Math.min(4320, Math.round(safeH)));
    stopMicTest();
    if (isTauri) {
      void nativeSetExternalVideoIoConfig({
        spout_sender_enabled: Boolean(draftSettings.spoutEnabled),
        spout_sender_name: draftSettings.spoutSenderName ?? 'VJexa Output',
        ndi_sender_enabled: Boolean(draftSettings.ndiEnabled),
        ndi_sender_name: draftSettings.ndiSenderName ?? 'VJexa Output',
      });
    }
    onSaveSettings({ ...draftSettings, width, height });
    onSaveShortcuts(draftShortcuts);
    onClose();
  };

  return (
    <DialogFrame
      title="Settings"
      titleId="settings-dialog-title"
      subtitle={`v${APP_DISPLAY_VERSION}`}
      widthClass="w-[660px]"
      icon={<img src="/assets/logo.png" alt="VJexa" className="h-5 w-5 rounded object-contain" />}
      onClose={onClose}
      tabs={
        <div
          role="tablist"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-vj-border bg-vj-surface-dim px-5"
        >
          {[
            { id: 'output' as const, label: 'Output', icon: Monitor },
            { id: 'shortcuts' as const, label: 'Shortcuts', icon: Keyboard },
            { id: 'preferences' as const, label: 'Preferences', icon: SlidersHorizontal },
            { id: 'engine' as const, label: 'Media Engine', icon: Cpu },
            { id: 'remote' as const, label: 'Mobile Remote', icon: Smartphone },
            { id: 'updates' as const, label: 'Updates', icon: Download },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                className={`flex h-10 items-center gap-2 border-b-2 px-3 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'border-vj-primary text-vj-text'
                    : 'border-transparent text-vj-text-muted hover:text-vj-text'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-vj-primary' : ''}`} />
                {item.label}
              </button>
            );
          })}
        </div>
      }
      footer={
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <a
              href="https://hamzakarkich.com"
              target="_blank"
              rel="noopener noreferrer"
              title="hamzakarkich.com"
              className="rounded-sm text-[11px] text-vj-text-muted transition-colors hover:text-vj-primary-text"
            >
              VJexa powered by <span className="font-medium text-vj-text-secondary">Hamza.</span>
            </a>
            <span aria-hidden="true" className="text-[11px] text-vj-border-strong">
              ·
            </span>
            <a
              href="https://ko-fi.com/hamzakarkich"
              target="_blank"
              rel="noopener noreferrer"
              title="Support VJexa on Ko-fi"
              className="inline-flex items-center gap-1 rounded-sm text-[11px] text-vj-text-muted transition-colors hover:text-vj-primary-text"
            >
              <Coffee className="h-3 w-3 text-vj-primary" />
              Support on Ko-fi
            </a>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
              Cancel
            </button>
            <button type="button" onClick={handleSave} className="vj-btn vj-btn-primary vj-btn-lg">
              Save changes
            </button>
          </div>
        </>
      }
    >
      {tab === 'output' && (
        <div className="space-y-5">
          <div>
            <label className="mb-2 block text-[12px] font-medium text-vj-text-secondary">
              Output resolution preset
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {RESOLUTION_PRESETS.map((preset) => {
                const selected =
                  draftSettings.width === preset.width &&
                  draftSettings.height === preset.height;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      setDraftSettings((s) => ({
                        ...s,
                        width: preset.width,
                        height: preset.height,
                      }))
                    }
                    className={`flex h-9 items-center rounded-md border px-3 text-left text-[12px] tabular-nums transition-colors cursor-pointer ${
                      selected
                        ? 'border-vj-primary bg-vj-primary-soft font-medium text-vj-text'
                        : 'border-vj-border bg-vj-canvas text-vj-text-secondary hover:border-vj-border-strong hover:text-vj-text'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="settings-width" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
                Custom width (px)
              </label>
              <input
                id="settings-width"
                type="number"
                min={320}
                max={7680}
                value={draftSettings.width}
                onChange={(e) =>
                  setDraftSettings((s) => ({ ...s, width: Number(e.target.value) || 1920 }))
                }
                className="vj-input vj-input-lg font-mono tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="settings-height" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
                Custom height (px)
              </label>
              <input
                id="settings-height"
                type="number"
                min={180}
                max={4320}
                value={draftSettings.height}
                onChange={(e) =>
                  setDraftSettings((s) => ({ ...s, height: Number(e.target.value) || 1080 }))
                }
                className="vj-input vj-input-lg font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="settings-fit" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
                Scaling mode
              </label>
              <select
                id="settings-fit"
                value={draftSettings.fitMode}
                onChange={(e) =>
                  setDraftSettings((s) => ({
                    ...s,
                    fitMode: e.target.value === 'cover' ? 'cover' : 'contain',
                  }))
                }
                className="vj-select vj-select-lg"
              >
                <option value="contain">Fit (preserve aspect ratio)</option>
                <option value="cover">Fill (crop to edge)</option>
              </select>
            </div>

            <div>
              <label htmlFor="settings-fade" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
                Default transition
              </label>
              <select
                id="settings-fade"
                value={draftSettings.defaultTransitionMs}
                onChange={(e) =>
                  setDraftSettings((s) => ({
                    ...s,
                    defaultTransitionMs: Number(e.target.value),
                  }))
                }
                className="vj-select vj-select-lg"
              >
                <option value={0}>Cut (0 ms)</option>
                <option value={250}>Fade 0.25 s</option>
                <option value={500}>Fade 0.5 s</option>
                <option value={1000}>Fade 1.0 s</option>
                <option value={2000}>Fade 2.0 s</option>
                <option value={3000}>Fade 3.0 s</option>
              </select>
            </div>
          </div>

          <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5">
            <label htmlFor="settings-output-engine" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
              Output engine
            </label>
            <select
              id="settings-output-engine"
              value={draftSettings.outputEngine ?? 'd3d11'}
              onChange={(e) =>
                setDraftSettings((s) => ({
                  ...s,
                  outputEngine: (e.target.value === 'webview2' ? 'webview2' : 'd3d11') as OutputEngineMode,
                }))
              }
              className="vj-select vj-select-lg"
            >
              <option value="d3d11">Direct3D 11 (Native Default — Windows)</option>
              <option value="webview2">WebView2 (Compatibility Fallback)</option>
            </select>
            <p className="mt-2 text-[11px] leading-relaxed text-vj-text-muted">
              {(draftSettings.outputEngine ?? 'd3d11') === 'd3d11'
                ? 'Default on Windows. Opens a native borderless Direct3D 11 output window supporting multi-layer video (via FFmpeg subprocess pipes & native HAP), local static images, instanced audio visualizers, transforms/effects, blend modes, and multi-slice mapping. Automatically falls back to WebView2 if unavailable, or when camera, text, animated GIFs, or remote URLs are visible. Note: the “NVIDIA Overlay (Alt+Z)” toast is an external driver overlay — disable it for vjexa.exe in the NVIDIA App if desired.'
                : 'Uses the multi-layer WebView2 HTML5 canvas compositor supporting video, image, text, camera, transitions, and blend modes. Also used automatically when running in a browser or when Direct3D 11 is unavailable.'}
            </p>
          </div>

          <label className="flex items-start gap-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5 transition-colors hover:border-vj-border-strong cursor-pointer">
            <input
              type="checkbox"
              checked={draftSettings.outputAlwaysOnTop !== false}
              onChange={(e) =>
                setDraftSettings((s) => ({ ...s, outputAlwaysOnTop: e.target.checked }))
              }
              className="vj-check mt-0.5 shrink-0"
            />
            <div>
              <div className="text-[12px] font-medium text-vj-text">
                Output Always on Top
              </div>
              <div className="mt-0.5 text-[11px] text-vj-text-muted">
                Keeps Screen 2 fullscreen output above the taskbar, notifications, and other windows without stealing keyboard focus from Screen 1.
              </div>
            </div>
          </label>

          <div className="space-y-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5">
            <div>
              <div className="text-[12px] font-medium text-vj-text">
                External Video I/O (Windows)
              </div>
              <div className="mt-0.5 text-[11px] text-vj-text-muted">
                Optional output sharing preferences saved with your project. Active streaming requires the matching Windows build feature and installed runtime.
              </div>
            </div>

            {(() => {
              const spoutReady = Boolean(externalIoStatus?.spout_compiled);
              const ndiReady = Boolean(
                externalIoStatus?.ndi_compiled && externalIoStatus?.ndi_runtime_found
              );
              const syncExternalIo = (patch: Partial<OutputSettings>) => {
                setDraftSettings((prev) => ({ ...prev, ...patch }));
              };
              return (
                <>
                  <div className="space-y-1.5">
                    <label
                      className={`flex items-center gap-2.5 text-[12px] ${
                        spoutReady
                          ? 'text-vj-text-secondary hover:text-vj-text cursor-pointer'
                          : 'text-vj-text-faint cursor-not-allowed'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!spoutReady}
                        checked={spoutReady && Boolean(draftSettings.spoutEnabled)}
                        onChange={(e) => syncExternalIo({ spoutEnabled: e.target.checked })}
                        className="vj-check shrink-0 disabled:opacity-50"
                      />
                      <span>Spout2 Sender (DXGI shared texture)</span>
                    </label>
                    {!spoutReady && (
                      <p className="pl-6 text-[10px] text-vj-text-muted">
                        Not included in this build (requires Windows build with `--features spout`).
                      </p>
                    )}
                    {spoutReady && draftSettings.spoutEnabled && (
                      <>
                        <input
                          type="text"
                          maxLength={64}
                          aria-label="Spout2 sender name"
                          placeholder="VJexa Output"
                          value={draftSettings.spoutSenderName ?? 'VJexa Output'}
                          onChange={(e) => syncExternalIo({ spoutSenderName: e.target.value })}
                          className="w-full rounded-md border border-vj-border bg-vj-surface px-2.5 py-1.5 text-[12px] text-vj-text focus:border-vj-primary focus:outline-none"
                        />
                        {externalIoStatus?.spout_error && (
                          <p className="pl-1 text-[10px] text-amber-400">
                            {externalIoStatus.spout_error}
                          </p>
                        )}
                      </>
                    )}
                  </div>

                  <div className="space-y-1.5 border-t border-vj-border/70 pt-2.5">
                    <label
                      className={`flex items-center gap-2.5 text-[12px] ${
                        ndiReady
                          ? 'text-vj-text-secondary hover:text-vj-text cursor-pointer'
                          : 'text-vj-text-faint cursor-not-allowed'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!ndiReady}
                        checked={ndiReady && Boolean(draftSettings.ndiEnabled)}
                        onChange={(e) => syncExternalIo({ ndiEnabled: e.target.checked })}
                        className="vj-check shrink-0 disabled:opacity-50"
                      />
                      <span>NDI Sender (uses installed NDI runtime)</span>
                    </label>
                    {!ndiReady && (
                      <p className="pl-6 text-[10px] text-vj-text-muted">
                        {externalIoStatus?.ndi_compiled && !externalIoStatus?.ndi_runtime_found
                          ? 'NDI runtime DLL not found on this machine.'
                          : 'Not included in this build (requires Windows build with `--features ndi` and NDI runtime).'}
                      </p>
                    )}
                    {ndiReady && draftSettings.ndiEnabled && (
                      <>
                        <input
                          type="text"
                          maxLength={64}
                          aria-label="NDI sender name"
                          placeholder="VJexa Output"
                          value={draftSettings.ndiSenderName ?? 'VJexa Output'}
                          onChange={(e) => syncExternalIo({ ndiSenderName: e.target.value })}
                          className="w-full rounded-md border border-vj-border bg-vj-surface px-2.5 py-1.5 text-[12px] text-vj-text focus:border-vj-primary focus:outline-none"
                        />
                        {externalIoStatus?.ndi_error && (
                          <p className="pl-1 text-[10px] text-amber-400">
                            {externalIoStatus.ndi_error}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {tab === 'shortcuts' && (
        <div>
          <p className="mb-3 text-[12px] leading-relaxed text-vj-text-muted">
            Keys 1–9 are reserved for triggering clips in the active deck. Select any action and
            press a new key combination.
          </p>

          {error && (
            <div
              role="alert"
              className="mb-3 rounded-md border border-vj-danger-border bg-vj-danger-soft px-3.5 py-2.5 text-[12px] text-vj-danger-text"
            >
              {error}
            </div>
          )}

          <div className="divide-y divide-vj-border overflow-hidden rounded-lg border border-vj-border bg-vj-canvas">
            {SHORTCUT_NAMES.map((name) => {
              const isRecording = recording === name;
              return (
                <div
                  key={name}
                  className="flex h-10 items-center justify-between gap-3 px-3.5 transition-colors hover:bg-vj-surface/70"
                >
                  <span className="truncate text-[12px] text-vj-text-secondary">{name}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRecording(name);
                        setError(null);
                      }}
                      onKeyDown={(e) => {
                        if (!isRecording) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const seq = eventToKeyString(e.nativeEvent);
                        if (seq) {
                          setDraftShortcuts((prev) => ({ ...prev, [name]: seq }));
                          setRecording(null);
                          setError(null);
                        }
                      }}
                      onBlur={() => {
                        if (isRecording) setRecording(null);
                      }}
                      className={`h-7 min-w-[128px] rounded-md border px-2.5 text-center font-mono text-[11px] transition-colors cursor-pointer ${
                        isRecording
                          ? 'border-vj-primary bg-vj-primary-soft text-vj-primary-text'
                          : 'border-vj-border-strong bg-vj-surface text-vj-text hover:border-vj-primary-border'
                      }`}
                    >
                      {isRecording ? 'Press key...' : draftShortcuts[name] || 'Unassigned'}
                    </button>
                    <button
                      type="button"
                      disabled={!draftShortcuts[name]}
                      onClick={() => setDraftShortcuts((prev) => ({ ...prev, [name]: '' }))}
                      aria-label={`Clear shortcut for ${name}`}
                      className="vj-icon-btn vj-icon-btn-sm hover:bg-vj-danger-soft hover:text-vj-danger-text"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={() => {
                setDraftShortcuts({ ...DEFAULT_SHORTCUTS });
                setError(null);
              }}
              className="vj-btn vj-btn-secondary"
            >
              Restore defaults
            </button>
          </div>
        </div>
      )}

      {tab === 'preferences' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-vj-border bg-vj-canvas p-4">
            <div className="mb-2 flex items-center justify-between text-[12px]">
              <label htmlFor="settings-max-layers" className="font-medium text-vj-text-secondary">
                Maximum active layers
              </label>
              <span className="font-mono font-semibold tabular-nums text-vj-primary-text">
                {draftSettings.maxLayers}
              </span>
            </div>
            <input
              id="settings-max-layers"
              type="range"
              min={2}
              max={16}
              value={draftSettings.maxLayers}
              onChange={(e) =>
                setDraftSettings((s) => ({ ...s, maxLayers: Number(e.target.value) }))
              }
              className="vj-slider"
            />
            <p className="mt-2 text-[11px] leading-relaxed text-vj-text-muted">
              Lower caps help maintain smooth frame pacing when compositing multiple high-resolution
              videos simultaneously.
            </p>
          </div>

          <div>
            <label className="mb-2 block text-[12px] font-medium text-vj-text-secondary">
              Clip grid size
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['compact', 'normal', 'large'] as GridSize[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setDraftSettings((s) => ({ ...s, gridSize: size }))}
                  className={`flex h-9 items-center justify-center rounded-md border text-[12px] capitalize transition-colors cursor-pointer ${
                    draftSettings.gridSize === size
                      ? 'border-vj-primary bg-vj-primary-soft font-medium text-vj-text'
                      : 'border-vj-border bg-vj-canvas text-vj-text-secondary hover:border-vj-border-strong hover:text-vj-text'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5">
            <label
              htmlFor="settings-performance-mode"
              className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary"
            >
              Performance mode
            </label>
            <select
              id="settings-performance-mode"
              value={draftSettings.performanceMode ?? 'auto'}
              onChange={(e) => {
                const val = e.target.value;
                const next: PerformanceMode =
                  val === 'low-end' || val === 'high' ? val : 'auto';
                setDraftSettings((s) => ({ ...s, performanceMode: next }));
              }}
              className="vj-select vj-select-lg"
            >
              <option value="auto">Auto (Recommended — detects hardware)</option>
              <option value="low-end">Low-End PC (720p Canvas2D cap, 15 FPS preview, flat UI)</option>
              <option value="high">High Quality (full resolution, crisp smoothing)</option>
            </select>
            <p className="mt-2 text-[11px] leading-relaxed text-vj-text-muted">
              Active profile: <span className="font-medium text-vj-text">{resolvePerformanceProfile(draftSettings.performanceMode, { gpuClass: capabilities?.nativeRenderer?.gpuClass, gpuRenderer: capabilities?.nativeRenderer?.adapterName }).tier === 'low-end' ? 'Low-End Optimized' : 'High Quality'}</span>{' '}
              — {resolvePerformanceProfile(draftSettings.performanceMode, { gpuClass: capabilities?.nativeRenderer?.gpuClass, gpuRenderer: capabilities?.nativeRenderer?.adapterName }).reason}.
            </p>
          </div>

          <div className="space-y-2.5">
            <label className="flex items-start gap-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5 transition-colors hover:border-vj-border-strong cursor-pointer">
              <input
                type="checkbox"
                checked={draftSettings.confirmDeletes}
                onChange={(e) =>
                  setDraftSettings((s) => ({ ...s, confirmDeletes: e.target.checked }))
                }
                className="vj-check mt-0.5 shrink-0"
              />
              <div>
                <div className="text-[12px] font-medium text-vj-text">
                  Confirm before deleting clips or decks
                </div>
                <div className="mt-0.5 text-[11px] text-vj-text-muted">
                  Helps prevent accidental removal during live performances.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5 transition-colors hover:border-vj-border-strong cursor-pointer">
              <input
                type="checkbox"
                checked={draftSettings.autosaveEnabled}
                onChange={(e) =>
                  setDraftSettings((s) => ({ ...s, autosaveEnabled: e.target.checked }))
                }
                className="vj-check mt-0.5 shrink-0"
              />
              <div>
                <div className="text-[12px] font-medium text-vj-text">
                  Enable autosave &amp; crash recovery
                </div>
                <div className="mt-0.5 text-[11px] text-vj-text-muted">
                  Periodically saves show structure locally so unsaved edits can be recovered after
                  an unexpected close.
                </div>
              </div>
            </label>

            <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <Mic className="mt-0.5 h-4 w-4 shrink-0 text-vj-primary" />
                  <div>
                    <div className="text-[12px] font-medium text-vj-text">
                      Audio Input (Live Mic &amp; Visuals)
                    </div>
                    <div className="mt-0.5 text-[11px] text-vj-text-muted">
                      Pick an external mic / mixer Line-In or PC internal sound (Stereo Mix / Virtual Cable).
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void refreshAudioDevices()}
                  disabled={refreshingAudioDevices}
                  className="vj-btn vj-btn-secondary h-7 px-2.5 text-[11px]"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshingAudioDevices ? 'animate-spin' : ''}`} />
                  Refresh Devices
                </button>
              </div>

              <div>
                <label
                  htmlFor="settings-audio-device"
                  className="mb-1 block text-[11px] font-medium text-vj-text-secondary"
                >
                  Input device
                </label>
                <select
                  id="settings-audio-device"
                  value={draftSettings.audioInputDeviceId ?? DEFAULT_AUDIO_INPUT_DEVICE_ID}
                  onChange={(e) => {
                    const nextId = e.target.value || DEFAULT_AUDIO_INPUT_DEVICE_ID;
                    setDraftSettings((s) => ({ ...s, audioInputDeviceId: nextId }));
                    if (testingMic) {
                      void startMicTest(
                        nextId,
                        normalizeAudioSensitivity(draftSettings.audioInputSensitivity)
                      );
                    }
                  }}
                  className="vj-select vj-select-lg"
                >
                  <option value={DEFAULT_AUDIO_INPUT_DEVICE_ID}>System Default</option>
                  {(draftSettings.audioInputDeviceId ?? DEFAULT_AUDIO_INPUT_DEVICE_ID) !==
                    DEFAULT_AUDIO_INPUT_DEVICE_ID &&
                    !audioDevices.some(
                      (d) =>
                        d.deviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID &&
                        d.deviceId === draftSettings.audioInputDeviceId
                    ) && (
                      <option value={draftSettings.audioInputDeviceId}>
                        Saved device (not currently detected)
                      </option>
                    )}
                  {audioDevices
                    .filter((d) => d.deviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID)
                    .map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label} — {getAudioInputKindTag(d.kindHint)}
                      </option>
                    ))}
                </select>
              </div>

              <div className="space-y-2 rounded-md border border-vj-border bg-vj-surface-dim p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-vj-text-secondary">
                    <Volume2 className="h-3.5 w-3.5 text-vj-primary" />
                    <span>Live input level</span>
                    {testingMic && testMicLabel && (
                      <span className="truncate font-mono text-[10px] text-vj-text-muted">
                        ({testMicLabel})
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (testingMic) {
                        stopMicTest();
                      } else {
                        void startMicTest(
                          draftSettings.audioInputDeviceId ?? DEFAULT_AUDIO_INPUT_DEVICE_ID,
                          normalizeAudioSensitivity(draftSettings.audioInputSensitivity)
                        );
                      }
                    }}
                    className={`vj-btn h-7 px-2.5 text-[11px] ${
                      testingMic ? 'vj-btn-secondary' : 'vj-btn-primary'
                    }`}
                  >
                    {testingMic ? (
                      <>
                        <Square className="h-3 w-3" />
                        Stop Test
                      </>
                    ) : (
                      <>
                        <Mic className="h-3 w-3" />
                        Test Mic
                      </>
                    )}
                  </button>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-vj-canvas">
                  <div
                    className={`h-full transition-[width] duration-75 ${
                      testMicLevel > 0.85
                        ? 'bg-vj-danger'
                        : testMicLevel > 0.6
                          ? 'bg-vj-secondary'
                          : 'bg-vj-primary'
                    }`}
                    style={{ width: `${Math.round(testMicLevel * 100)}%` }}
                  />
                </div>

                {testingMic && testMicNoSignal && !testMicError && (
                  <p className="text-[11px] leading-relaxed text-vj-secondary-text">
                    No signal detected yet. Check Windows Settings → Privacy &amp; security →
                    Microphone, and confirm Stereo Mix is not overriding your mic.
                  </p>
                )}

                {testMicError && (
                  <div
                    role="alert"
                    className="rounded-md border border-vj-danger-border bg-vj-danger-soft px-2.5 py-2 text-[11px] leading-relaxed text-vj-danger-text"
                  >
                    {testMicError}
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <label
                    htmlFor="settings-audio-sensitivity"
                    className="font-medium text-vj-text-secondary"
                  >
                    Input sensitivity
                  </label>
                  <span className="font-mono font-semibold tabular-nums text-vj-primary-text">
                    {normalizeAudioSensitivity(draftSettings.audioInputSensitivity).toFixed(1)}x
                  </span>
                </div>
                <input
                  id="settings-audio-sensitivity"
                  type="range"
                  min={MIN_AUDIO_INPUT_SENSITIVITY}
                  max={MAX_AUDIO_INPUT_SENSITIVITY}
                  step={0.1}
                  value={normalizeAudioSensitivity(draftSettings.audioInputSensitivity)}
                  onChange={(e) =>
                    setDraftSettings((s) => ({
                      ...s,
                      audioInputSensitivity: normalizeAudioSensitivity(Number(e.target.value)),
                    }))
                  }
                  className="vj-slider"
                />
              </div>

              <label className="flex items-start gap-2.5 text-[12px] text-vj-text cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={draftSettings.askAudioDeviceOnStart !== false}
                  onChange={(e) =>
                    setDraftSettings((s) => ({
                      ...s,
                      askAudioDeviceOnStart: e.target.checked,
                    }))
                  }
                  className="vj-check mt-0.5 shrink-0"
                />
                <span>Ask which audio input when starting Live Mic</span>
              </label>
            </div>

            <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12px] font-medium text-vj-text">
                    Device permissions
                  </div>
                  <div className="mt-0.5 text-[11px] text-vj-text-muted">
                    Control remembered choices for Microphone / Line-In, Camera, and MIDI Controller prompts.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraftSettings((s) => ({ ...s, permissions: { ...DEFAULT_PERMISSIONS } }))
                  }
                  className="vj-btn vj-btn-secondary h-7 px-2.5 text-[11px]"
                >
                  Reset
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {(['mic', 'camera', 'midi'] as const).map((kind) => {
                  const perms = normalizePermissions(draftSettings.permissions);
                  const label =
                    kind === 'mic'
                      ? 'Microphone / Line-In'
                      : kind === 'camera'
                        ? 'Camera / Capture'
                        : 'MIDI Controller';
                  return (
                    <div key={kind}>
                      <label
                        htmlFor={`settings-perm-${kind}`}
                        className="mb-1 block text-[11px] font-medium text-vj-text-secondary"
                      >
                        {label}
                      </label>
                      <select
                        id={`settings-perm-${kind}`}
                        value={perms[kind]}
                        onChange={(e) =>
                          setDraftSettings((s) => ({
                            ...s,
                            permissions: {
                              ...normalizePermissions(s.permissions),
                              [kind]: e.target.value as 'ask' | 'allow' | 'deny',
                            },
                          }))
                        }
                        className="vj-select vj-select-lg"
                      >
                        <option value="ask">Ask every time</option>
                        <option value="allow">Allow (pre-approved)</option>
                        <option value="deny">Deny (blocked)</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'engine' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12px] font-medium text-vj-text-secondary">
              Runtime &amp; decoder status
            </div>
            <button
              type="button"
              onClick={() => void refreshCapabilities()}
              disabled={refreshingCaps || installingFfmpeg}
              className="vj-btn vj-btn-secondary h-7 px-2.5 text-[11px]"
            >
              <RefreshCw className={`h-3 w-3 ${refreshingCaps ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {[
              {
                label: 'Runtime',
                value: isTauri ? 'Windows Desktop' : 'Web Browser',
                badge: null as string | null,
              },
              {
                label: 'Output engine selected',
                value:
                  (settings.outputEngine ?? 'd3d11') === 'd3d11'
                    ? 'Direct3D 11 (Native Default)'
                    : 'WebView2 (Fallback)',
                badge: null as string | null,
              },
              {
                label: 'FFmpeg (thumbnails / decode)',
                value: capabilities?.ffmpegAvailable
                  ? capabilities.ffmpegVersion || 'Detected'
                  : 'Not detected',
                badge: capabilities ? formatBinarySourceLabel(capabilities.ffmpegSource) : null,
              },
              {
                label: 'ffprobe (metadata)',
                value: capabilities?.ffprobeAvailable
                  ? capabilities.ffprobeVersion || 'Detected'
                  : 'Not detected',
                badge: capabilities ? formatBinarySourceLabel(capabilities.ffprobeSource) : null,
              },
              {
                label: 'Active compositor',
                value: formatCompositorBackend(liveMetrics.compositorBackend),
                badge: liveMetrics.compositorBackend === 'webgl' ? 'GPU' : null,
              },
              {
                label: 'Active layers',
                value: `${liveMetrics.activeLayers} (${liveMetrics.playingVideos} video playing, ${liveMetrics.imageLayers} image)`,
                badge: null as string | null,
              },
              {
                label: 'Hardware decode accel',
                value: capabilities?.nativeHardwareAccelVerified
                  ? 'Verified'
                  : 'Not verified (HTML5 / subprocess)',
                badge: null as string | null,
              },
            ].map((row) => (
              <div
                key={row.label}
                className="rounded-lg border border-vj-border bg-vj-canvas px-3.5 py-3"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-vj-text-muted">
                  <span className="truncate">{row.label}</span>
                  {row.badge && (
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        row.badge === 'Missing'
                          ? 'bg-vj-danger-soft text-vj-danger-text'
                          : 'bg-vj-primary-soft text-vj-primary-text'
                      }`}
                    >
                      {row.badge}
                    </span>
                  )}
                </div>
                <div
                  title={row.value}
                  className="mt-1 truncate font-mono text-[12px] tabular-nums text-vj-text"
                >
                  {row.value}
                </div>
              </div>
            ))}
          </div>

          {isTauri && (
            <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12px] font-medium text-vj-text">
                    FFmpeg &amp; ffprobe Runtime
                  </div>
                  <div className="mt-0.5 text-[11px] text-vj-text-muted">
                    {capabilities?.ffmpegAvailable && capabilities?.ffprobeAvailable
                      ? `Ready via ${formatBinarySourceLabel(capabilities.ffmpegSource)} — no PATH setup needed.`
                      : 'Install verified static LGPL builds into VJexa app storage (no PATH changes).'}
                  </div>
                </div>
                {capabilities?.ffmpegAvailable && capabilities?.ffprobeAvailable ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-vj-border-strong bg-vj-surface px-2.5 py-1 text-[11px] font-medium text-vj-primary-text">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Ready
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleInstallFfmpeg()}
                    disabled={installingFfmpeg || !capabilities?.canAutoInstall}
                    className="vj-btn vj-btn-primary h-8 px-3 text-[12px]"
                  >
                    {installingFfmpeg ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Installing...
                      </>
                    ) : (
                      <>
                        <Download className="h-3.5 w-3.5" />
                        Install FFmpeg
                      </>
                    )}
                  </button>
                )}
              </div>

              {installingFfmpeg && ffmpegProgress && (
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-vj-text-secondary">
                    <span className="truncate">{ffmpegProgress.message}</span>
                    <span className="font-mono tabular-nums">{ffmpegProgress.percent}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-vj-surface">
                    <div
                      className="h-full bg-vj-primary transition-all duration-200"
                      style={{ width: `${Math.max(0, Math.min(100, ffmpegProgress.percent))}%` }}
                    />
                  </div>
                </div>
              )}

              {ffmpegError && (
                <div
                  role="alert"
                  className="mt-2.5 rounded-md border border-vj-danger-border bg-vj-danger-soft px-3 py-2 text-[11px] text-vj-danger-text"
                >
                  {ffmpegError}
                </div>
              )}
            </div>
          )}

          {capabilities?.nativeRenderer && (
            <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-[12px] font-medium text-vj-text-secondary">
                <span>Native Direct3D 11 diagnostics</span>
                <span className="font-mono text-[10px] text-vj-text-muted">
                  {capabilities.nativeRenderer.d3d11Compiled
                    ? capabilities.nativeRenderer.swapchainActive
                      ? 'Active'
                      : 'Standby'
                    : 'Windows only'}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 font-mono text-[11px] tabular-nums text-vj-text-muted sm:grid-cols-2">
                <div className="truncate" title={capabilities.nativeRenderer.adapterName ?? 'None'}>
                  Adapter:{' '}
                  <span className="text-vj-text">
                    {capabilities.nativeRenderer.adapterName ?? 'Not initialized'}
                  </span>
                </div>
                <div>
                  Mode:{' '}
                  <span className="text-vj-text">
                    {capabilities.nativeRenderer.deviceCreated
                      ? capabilities.nativeRenderer.isHardwareAdapter
                        ? `Hardware (${capabilities.nativeRenderer.gpuClass ?? 'GPU'})`
                        : 'WARP software'
                      : 'Inactive'}
                  </span>
                </div>
                <div>
                  Decoder FPS:{' '}
                  <span className="text-vj-text">
                    {capabilities.nativeRenderer.decoderFps.toFixed(1)}
                  </span>
                </div>
                <div>
                  Presented FPS:{' '}
                  <span className="text-vj-primary-text">
                    {capabilities.nativeRenderer.presentedFps.toFixed(1)}
                  </span>
                </div>
                <div>
                  Clock drift:{' '}
                  <span
                    className={
                      Math.abs(capabilities.nativeRenderer.clockDriftMs) > 250
                        ? 'text-vj-danger-text'
                        : Math.abs(capabilities.nativeRenderer.clockDriftMs) > 80
                          ? 'text-vj-secondary-text'
                          : 'text-vj-text'
                    }
                  >
                    {capabilities.nativeRenderer.clockDriftMs >= 0 ? '+' : ''}
                    {Math.round(capabilities.nativeRenderer.clockDriftMs)} ms
                  </span>
                </div>
                <div>
                  Pixel format:{' '}
                  <span className="text-vj-text">
                    {capabilities.nativeRenderer.lastFrameFormat ?? 'None'}
                  </span>
                </div>
                <div>
                  Presented:{' '}
                  <span className="text-vj-primary-text">
                    {capabilities.nativeRenderer.presentedFrames}
                  </span>
                </div>
                <div>
                  Dropped late:{' '}
                  <span className={capabilities.nativeRenderer.droppedLateFrames > 0 ? 'text-vj-secondary-text' : 'text-vj-text'}>
                    {capabilities.nativeRenderer.droppedLateFrames}
                  </span>
                </div>
              </div>
              {capabilities.nativeRenderer.lastError && (
                <div className="mt-2 text-[11px] text-vj-danger-text">
                  Last error: {capabilities.nativeRenderer.lastError}
                </div>
              )}
            </div>
          )}

          <div className="rounded-lg border border-vj-border bg-vj-canvas p-3.5">
            <div className="mb-2 text-[12px] font-medium text-vj-text-secondary">
              Live render diagnostics
            </div>
            <div className="grid grid-cols-1 gap-2 font-mono text-[11px] tabular-nums text-vj-text-muted sm:grid-cols-2 sm:gap-3">
              <div>
                Compositor:{' '}
                <span className="text-vj-primary-text">
                  {formatCompositorBackend(liveMetrics.compositorBackend)}
                </span>
              </div>
              <div>
                Visible / Culled:{' '}
                <span className="text-vj-text">
                  {liveMetrics.visibleLayers} visible, {liveMetrics.culledLayers} culled
                </span>
              </div>
              <div>
                Composite draw:{' '}
                <span className="text-vj-primary-text">
                  {liveMetrics.lastRenderMs.toFixed(2)} ms
                </span>
              </div>
              <div>
                Fading: <span className="text-vj-text">{liveMetrics.fadingLayers}</span>
                {' · '}
                Errors:{' '}
                <span className={liveMetrics.totalErrors > 0 ? 'text-vj-danger-text' : 'text-vj-text'}>
                  {liveMetrics.totalErrors}
                </span>
              </div>
            </div>
            {liveMetrics.decoderWarning && (
              <div className="mt-2.5 rounded-md border border-vj-secondary-border bg-vj-secondary-soft px-2.5 py-2 text-[11px] leading-relaxed text-vj-secondary-text">
                {liveMetrics.decoderWarning}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-vj-secondary-border bg-vj-secondary-soft p-3.5 text-[12px] leading-relaxed text-vj-secondary-pale">
            <div className="mb-1 font-semibold text-vj-secondary-text">
              Media Engine Transparency Note
            </div>
            <p className="text-[11px] leading-relaxed">
              VJexa v{APP_DISPLAY_VERSION} defaults to native Direct3D 11 output on Windows with
              multi-layer video, local static images, instanced audio visualizers, DirectWrite text,
              transforms/effects, and multi-slice mapping, while automatically falling back to the
              WebView2 HTML5 Canvas/WebGL engine whenever needed. FFmpeg and ffprobe use LGPL v2.1+
              static builds from BtbN/FFmpeg-Builds when bundled or installed via Settings.
            </p>
            {capabilities && capabilities.notes.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-vj-text-secondary">
                {capabilities.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'remote' && <MobileRemoteTab />}

      {tab === 'updates' && (
        <UpdateCenterTab
          status={updateState.status}
          statusMessage={updateState.statusMessage}
          availableUpdate={updateState.availableUpdate}
          progress={updateState.progress}
          updatePrefs={updateState.prefs}
          updaterStatus={updateState.updaterStatus}
          announcements={updateState.announcements}
          onCheckNow={updateState.onCheckNow}
          onToggleAutoCheck={updateState.onToggleAutoCheck}
          onUpdateNow={updateState.onUpdateNow}
          onRemindLater={updateState.onRemindLater}
        />
      )}
    </DialogFrame>
  );
}
