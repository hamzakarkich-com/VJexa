import { useEffect, useState } from 'react';
import { Cpu, Download, Keyboard, Monitor, SlidersHorizontal, X } from 'lucide-react';
import type {
  AvailableUpdateInfo,
  EngineCapabilities,
  EngineMetrics,
  GridSize,
  OutputSettings,
  RemoteAnnouncement,
  ShortcutActionName,
  UpdatePreferences,
  UpdateStatus,
  UpdaterStatusInfo,
} from '../types';
import type { DownloadProgress } from '../lib/updater';
import { APP_VERSION, RESOLUTION_PRESETS } from '../lib/media';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_NAMES,
  eventToKeyString,
  findShortcutConflict,
} from '../lib/shortcuts';
import { isTauriRuntime, nativeCheckEngineCapabilities } from '../lib/tauriBridge';
import { UpdateCenterTab } from './UpdateCenter';

type SettingsTabId = 'output' | 'shortcuts' | 'preferences' | 'engine' | 'updates';

interface SettingsDialogProps {
  settings: OutputSettings;
  shortcuts: Record<ShortcutActionName, string>;
  engineMetrics: EngineMetrics;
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
  const isTauri = isTauriRuntime();

  useEffect(() => {
    let active = true;
    nativeCheckEngineCapabilities().then((caps) => {
      if (active) setCapabilities(caps);
    });
    return () => {
      active = false;
    };
  }, []);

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
    const width = Math.max(320, Math.min(7680, Math.round(draftSettings.width)));
    const height = Math.max(180, Math.min(4320, Math.round(draftSettings.height)));
    onSaveSettings({ ...draftSettings, width, height });
    onSaveShortcuts(draftShortcuts);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        className="vj-panel-in flex max-h-[88vh] w-[640px] max-w-full flex-col overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface shadow-2xl"
      >
        <div className="vj-brand-line h-[2px] w-full shrink-0" />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-vj-border bg-vj-surface-dim px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <img src="/assets/logo.png" alt="VJexa" className="h-5 w-5 rounded-sm object-contain" />
            <h2
              id="settings-dialog-title"
              className="text-[15px] font-semibold tracking-tight text-vj-text"
            >
              Settings
            </h2>
            <span className="font-mono text-[11px] tabular-nums text-vj-text-muted">
              · v{APP_VERSION}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-md p-1.5 text-vj-text-muted transition-colors hover:bg-vj-surface-elevated hover:text-vj-text cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          role="tablist"
          className="flex gap-1 overflow-x-auto border-b border-vj-border bg-vj-surface-dim px-5 pt-1"
        >
          {[
            { id: 'output' as const, label: 'Output', icon: Monitor },
            { id: 'shortcuts' as const, label: 'Shortcuts', icon: Keyboard },
            { id: 'preferences' as const, label: 'Preferences', icon: SlidersHorizontal },
            { id: 'engine' as const, label: 'Media Engine', icon: Cpu },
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
                className={`flex items-center gap-2 border-b-2 px-3.5 py-2.5 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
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

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === 'output' && (
            <div className="space-y-5">
              <div>
                <label className="mb-2 block text-[12px] font-medium text-vj-text-secondary">
                  Output resolution preset
                </label>
                <div className="grid grid-cols-2 gap-2">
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
                        className={`rounded-md border px-3 py-2 text-left text-[12px] tabular-nums transition-colors cursor-pointer ${
                          selected
                            ? 'border-vj-primary bg-vj-primary-soft text-vj-text font-medium'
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
                  <label htmlFor="settings-width" className="mb-1.5 block text-[12px] text-vj-text-muted">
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
                    className="w-full rounded-md border border-vj-border bg-vj-canvas px-3 py-1.5 font-mono text-[12px] tabular-nums text-vj-text outline-none transition-colors focus:border-vj-primary"
                  />
                </div>
                <div>
                  <label htmlFor="settings-height" className="mb-1.5 block text-[12px] text-vj-text-muted">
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
                    className="w-full rounded-md border border-vj-border bg-vj-canvas px-3 py-1.5 font-mono text-[12px] tabular-nums text-vj-text outline-none transition-colors focus:border-vj-primary"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="settings-fit" className="mb-1.5 block text-[12px] text-vj-text-muted">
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
                    className="w-full rounded-md border border-vj-border bg-vj-canvas px-3 py-1.5 text-[12px] text-vj-text outline-none transition-colors focus:border-vj-primary cursor-pointer"
                  >
                    <option value="contain">Fit (preserve aspect ratio)</option>
                    <option value="cover">Fill (crop to edge)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="settings-fade" className="mb-1.5 block text-[12px] text-vj-text-muted">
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
                    className="w-full rounded-md border border-vj-border bg-vj-canvas px-3 py-1.5 text-[12px] text-vj-text outline-none transition-colors focus:border-vj-primary cursor-pointer"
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
            </div>
          )}

          {tab === 'shortcuts' && (
            <div>
              <p className="mb-3 text-[12px] text-vj-text-muted">
                Keys 1–9 are reserved for triggering clips in the active deck. Select any action and press a new key combination.
              </p>

              {error && (
                <div
                  role="alert"
                  className="mb-3 rounded-md border border-vj-danger-border bg-vj-danger-soft px-3 py-2 text-[12px] text-vj-danger-text"
                >
                  {error}
                </div>
              )}

              <div className="divide-y divide-vj-border rounded-md border border-vj-border bg-vj-canvas">
                {SHORTCUT_NAMES.map((name) => {
                  const isRecording = recording === name;
                  return (
                    <div
                      key={name}
                      className="flex items-center justify-between gap-3 px-3 py-2 transition-colors hover:bg-vj-surface/70"
                    >
                      <span className="text-[12px] text-vj-text-secondary">{name}</span>
                      <div className="flex items-center gap-1.5">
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
                          className={`min-w-[126px] rounded border px-2.5 py-1 text-center font-mono text-[11px] transition-colors cursor-pointer ${
                            isRecording
                              ? 'border-vj-primary bg-vj-primary-soft text-vj-primary-text'
                              : 'border-vj-border-strong bg-vj-surface text-vj-text hover:border-vj-primary-border'
                          }`}
                        >
                          {isRecording ? 'Press key...' : draftShortcuts[name] || 'Unassigned'}
                        </button>
                        {draftShortcuts[name] && (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftShortcuts((prev) => ({ ...prev, [name]: '' }))
                            }
                            aria-label={`Clear shortcut for ${name}`}
                            className="rounded border border-vj-border bg-vj-surface px-2 py-1 text-[11px] text-vj-text-muted transition-colors hover:border-vj-border-strong hover:text-vj-text cursor-pointer"
                          >
                            ×
                          </button>
                        )}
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
                  className="rounded-md border border-vj-border-strong bg-vj-surface-elevated px-3 py-1.5 text-[12px] text-vj-text-secondary transition-colors hover:border-vj-primary hover:text-vj-text cursor-pointer"
                >
                  Restore defaults
                </button>
              </div>
            </div>
          )}

          {tab === 'preferences' && (
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[12px]">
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
                <p className="mt-1 text-[11px] text-vj-text-muted">
                  Lower caps help maintain smooth frame pacing when compositing multiple high-resolution videos simultaneously.
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
                  Clip grid size
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['compact', 'normal', 'large'] as GridSize[]).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setDraftSettings((s) => ({ ...s, gridSize: size }))}
                      className={`rounded-md border px-3 py-1.5 text-[12px] capitalize transition-colors cursor-pointer ${
                        draftSettings.gridSize === size
                          ? 'border-vj-primary bg-vj-primary-soft text-vj-text font-medium'
                          : 'border-vj-border bg-vj-canvas text-vj-text-secondary hover:border-vj-border-strong'
                      }`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-md border border-vj-border bg-vj-canvas p-3 transition-colors hover:border-vj-border-strong cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftSettings.confirmDeletes}
                  onChange={(e) =>
                    setDraftSettings((s) => ({ ...s, confirmDeletes: e.target.checked }))
                  }
                  className="vj-check mt-0.5"
                />
                <div>
                  <div className="text-[12px] font-medium text-vj-text">
                    Confirm before deleting clips or decks
                  </div>
                  <div className="text-[11px] text-vj-text-muted">
                    Helps prevent accidental removal during live performances.
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 rounded-md border border-vj-border bg-vj-canvas p-3 transition-colors hover:border-vj-border-strong cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftSettings.autosaveEnabled}
                  onChange={(e) =>
                    setDraftSettings((s) => ({ ...s, autosaveEnabled: e.target.checked }))
                  }
                  className="vj-check mt-0.5"
                />
                <div>
                  <div className="text-[12px] font-medium text-vj-text">
                    Enable autosave &amp; crash recovery
                  </div>
                  <div className="text-[11px] text-vj-text-muted">
                    Periodically saves show structure locally so unsaved edits can be recovered after an unexpected close.
                  </div>
                </div>
              </label>
            </div>
          )}

          {tab === 'engine' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  {
                    label: 'Runtime',
                    value: isTauri ? 'Tauri v2 Desktop' : 'Web Browser Preview',
                  },
                  {
                    label: 'Compositor',
                    value: isTauri ? 'WebView2 HTML5 Canvas2D' : 'Browser HTML5 Canvas2D',
                  },
                  {
                    label: 'FFmpeg (thumbnails)',
                    value: capabilities?.ffmpegAvailable ? capabilities.ffmpegVersion || 'Detected' : 'Not detected',
                  },
                  {
                    label: 'ffprobe (metadata)',
                    value: capabilities?.ffprobeAvailable ? capabilities.ffprobeVersion || 'Detected' : 'Not detected',
                  },
                  {
                    label: 'Active layers',
                    value: `${engineMetrics.activeLayers} (${engineMetrics.playingVideos} video playing, ${engineMetrics.imageLayers} image)`,
                  },
                  {
                    label: 'Hardware accel',
                    value: 'Not verified (HTML5 / WebView2)',
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="rounded-md border border-vj-border bg-vj-canvas px-3 py-2.5"
                  >
                    <div className="text-[11px] text-vj-text-muted">{row.label}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-vj-text">
                      {row.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-md border border-vj-border bg-vj-canvas p-3">
                <div className="mb-1.5 text-[12px] font-medium text-vj-text-secondary">
                  Live render diagnostics
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono text-[11px] tabular-nums text-vj-text-muted">
                  <div>
                    Fading: <span className="text-vj-text">{engineMetrics.fadingLayers}</span>
                  </div>
                  <div>
                    Last draw:{' '}
                    <span className="text-vj-primary-text">
                      {engineMetrics.lastRenderMs.toFixed(2)} ms
                    </span>
                  </div>
                  <div>
                    Media errors:{' '}
                    <span className={engineMetrics.totalErrors > 0 ? 'text-vj-danger-text' : 'text-vj-text'}>
                      {engineMetrics.totalErrors}
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-vj-secondary-border bg-vj-secondary-soft p-3 text-[11px] leading-relaxed text-[#efd4a6]">
                <div className="mb-1 font-semibold text-vj-secondary-text">
                  Media Engine Transparency Note
                </div>
                <p>
                  VJexa v{APP_VERSION} currently composites video and image layers with the HTML5/WebView2 2D Canvas engine. While it supports multi-layer playback, blend modes, crossfades, and secondary-monitor output, it is not equivalent to a dedicated native libmpv or FFmpeg GPU shader engine for high-bitrate ProRes/HAP/4K live sets.
                </p>
                {capabilities && capabilities.notes.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[#e0c392]">
                    {capabilities.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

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
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-vj-border bg-vj-surface-dim px-5 py-3">
          <a
            href="https://hamzakarkich.com"
            target="_blank"
            rel="noopener noreferrer"
            title="https://hamzakarkich.com"
            className="text-[11px] text-vj-text-muted transition-colors hover:text-vj-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vj-primary rounded-sm"
          >
            VJexa powered by <span className="font-medium text-vj-text-secondary">Hamza.</span>
          </a>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-vj-border-strong bg-vj-surface-elevated px-4 py-1.5 text-[12px] font-medium text-vj-text transition-colors hover:bg-vj-surface-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-md bg-vj-primary px-4 py-1.5 text-[12px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover cursor-pointer"
            >
              Save changes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
