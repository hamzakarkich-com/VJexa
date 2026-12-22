import { useState } from 'react';
import { Monitor, Keyboard, SlidersHorizontal, X } from 'lucide-react';
import type { OutputSettings, ShortcutActionName } from '../types';
import { RESOLUTION_PRESETS } from '../lib/media';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_NAMES,
  eventToKeyString,
  findShortcutConflict,
} from '../lib/shortcuts';
import { isTauriRuntime } from '../lib/tauriBridge';

interface SettingsDialogProps {
  settings: OutputSettings;
  shortcuts: Record<ShortcutActionName, string>;
  onSaveSettings: (next: OutputSettings) => void;
  onSaveShortcuts: (next: Record<ShortcutActionName, string>) => void;
  onClose: () => void;
  initialTab?: 'output' | 'shortcuts' | 'preferences';
}

export function SettingsDialog({
  settings,
  shortcuts,
  onSaveSettings,
  onSaveShortcuts,
  onClose,
  initialTab = 'output',
}: SettingsDialogProps) {
  const [tab, setTab] = useState<'output' | 'shortcuts' | 'preferences'>(initialTab);
  const [draftSettings, setDraftSettings] = useState<OutputSettings>({ ...settings });
  const [draftShortcuts, setDraftShortcuts] = useState<Record<ShortcutActionName, string>>({
    ...shortcuts,
  });
  const [recording, setRecording] = useState<ShortcutActionName | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isTauri = isTauriRuntime();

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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="flex max-h-[88vh] w-[580px] max-w-full flex-col rounded-lg border border-[#2d3345] bg-[#151821] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#262b38] px-5 py-3.5">
          <h2 className="text-[15px] font-semibold tracking-tight text-[#e6e9f2]">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="rounded-md p-1.5 text-[#939bb0] hover:bg-[#1c202c] hover:text-[#e6e9f2] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[#262b38] bg-[#12141c] px-5 pt-2">
          {[
            { id: 'output' as const, label: 'Output', icon: Monitor },
            { id: 'shortcuts' as const, label: 'Shortcuts', icon: Keyboard },
            { id: 'preferences' as const, label: 'Preferences', icon: SlidersHorizontal },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                className={`flex items-center gap-2 border-b-2 px-3.5 py-2 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'border-[#6e6bf5] text-[#e6e9f2]'
                    : 'border-transparent text-[#939bb0] hover:text-[#e6e9f2]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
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
                <label className="mb-2 block text-[12px] font-medium text-[#cbd1df]">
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
                        className={`rounded-md border px-3 py-2 text-left text-[12px] transition-colors cursor-pointer ${
                          selected
                            ? 'border-[#6e6bf5] bg-[#222342] text-[#e6e9f2]'
                            : 'border-[#262b38] bg-[#1c202c] text-[#cbd1df] hover:border-[#3c4358]'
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
                  <label className="mb-1.5 block text-[12px] text-[#939bb0]">
                    Custom width (px)
                  </label>
                  <input
                    type="number"
                    min={320}
                    max={7680}
                    value={draftSettings.width}
                    onChange={(e) =>
                      setDraftSettings((s) => ({ ...s, width: Number(e.target.value) || 1920 }))
                    }
                    className="w-full rounded-md border border-[#262b38] bg-[#0e1015] px-3 py-1.5 font-mono text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5]"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12px] text-[#939bb0]">
                    Custom height (px)
                  </label>
                  <input
                    type="number"
                    min={180}
                    max={4320}
                    value={draftSettings.height}
                    onChange={(e) =>
                      setDraftSettings((s) => ({ ...s, height: Number(e.target.value) || 1080 }))
                    }
                    className="w-full rounded-md border border-[#262b38] bg-[#0e1015] px-3 py-1.5 font-mono text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1.5 block text-[12px] text-[#939bb0]">
                    Scaling mode
                  </label>
                  <select
                    value={draftSettings.fitMode}
                    onChange={(e) =>
                      setDraftSettings((s) => ({
                        ...s,
                        fitMode: e.target.value === 'cover' ? 'cover' : 'contain',
                      }))
                    }
                    className="w-full rounded-md border border-[#262b38] bg-[#0e1015] px-3 py-1.5 text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5] cursor-pointer"
                  >
                    <option value="contain">Fit (preserve aspect ratio)</option>
                    <option value="cover">Fill (crop to edge)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] text-[#939bb0]">
                    Default transition
                  </label>
                  <select
                    value={draftSettings.defaultTransitionMs}
                    onChange={(e) =>
                      setDraftSettings((s) => ({
                        ...s,
                        defaultTransitionMs: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-md border border-[#262b38] bg-[#0e1015] px-3 py-1.5 text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5] cursor-pointer"
                  >
                    <option value={0}>Cut (0 ms)</option>
                    <option value={500}>Fade 0.5 s</option>
                    <option value={1000}>Fade 1.0 s</option>
                    <option value={2000}>Fade 2.0 s</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {tab === 'shortcuts' && (
            <div>
              <p className="mb-3 text-[12px] text-[#939bb0]">
                Keys 1–9 are reserved for triggering clips in the active deck. Select any action and press a new key combination.
              </p>

              {error && (
                <div className="mb-3 rounded-md border border-[#dc424f]/60 bg-[#3a1a1f] px-3 py-2 text-[12px] text-[#fca5a5]">
                  {error}
                </div>
              )}

              <div className="divide-y divide-[#202532] rounded-md border border-[#262b38] bg-[#0e1015]">
                {SHORTCUT_NAMES.map((name) => {
                  const isRecording = recording === name;
                  return (
                    <div
                      key={name}
                      className="flex items-center justify-between gap-3 px-3 py-2"
                    >
                      <span className="text-[12px] text-[#dfe3ee]">{name}</span>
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
                          className={`min-w-[126px] rounded border px-2.5 py-1 text-center font-mono text-[11px] cursor-pointer ${
                            isRecording
                              ? 'border-[#6e6bf5] bg-[#222342] text-[#a5a3ff]'
                              : 'border-[#2d3345] bg-[#151821] text-[#e6e9f2] hover:border-[#4b536b]'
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
                            className="rounded border border-[#262b38] bg-[#151821] px-2 py-1 text-[11px] text-[#939bb0] hover:border-[#4b536b] hover:text-[#e6e9f2] cursor-pointer"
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
                  className="rounded-md border border-[#2d3345] bg-[#1c202c] px-3 py-1.5 text-[12px] text-[#cbd1df] hover:border-[#6e6bf5] cursor-pointer"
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
                  <label className="font-medium text-[#cbd1df]">Maximum active layers</label>
                  <span className="font-mono text-[#a5a3ff]">{draftSettings.maxLayers}</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={16}
                  value={draftSettings.maxLayers}
                  onChange={(e) =>
                    setDraftSettings((s) => ({ ...s, maxLayers: Number(e.target.value) }))
                  }
                  className="vj-slider"
                />
                <p className="mt-1 text-[11px] text-[#7c8499]">
                  Lower caps help maintain smooth frame pacing when compositing multiple high-resolution videos simultaneously.
                </p>
              </div>

              <label className="flex items-start gap-2.5 rounded-md border border-[#262b38] bg-[#0e1015] p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draftSettings.confirmDeletes}
                  onChange={(e) =>
                    setDraftSettings((s) => ({ ...s, confirmDeletes: e.target.checked }))
                  }
                  className="vj-check mt-0.5"
                />
                <div>
                  <div className="text-[12px] font-medium text-[#e6e9f2]">
                    Confirm before deleting clips or decks
                  </div>
                  <div className="text-[11px] text-[#7c8499]">
                    Helps prevent accidental removal during live performances.
                  </div>
                </div>
              </label>

              <div className="border-t border-[#262b38] pt-3 text-[12px] text-[#939bb0]">
                <div className="mb-1 font-medium text-[#cbd1df]">Runtime environment</div>
                <p className="leading-relaxed">
                  {isTauri
                    ? 'Running inside the native Tauri v2 Windows desktop shell with direct file access, multi-monitor output windows, and Rust backend integration.'
                    : 'Running in browser preview mode. When built with Tauri v2 on Windows, native folder scanning, ffprobe/ffmpeg thumbnailing, atomic JSON saving, and secondary-monitor fullscreen windows activate automatically.'}
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#262b38] bg-[#12141c] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-[#2d3345] bg-[#1c202c] px-4 py-1.5 text-[12px] font-medium text-[#dfe3ee] hover:border-[#4b536b] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="rounded-md bg-[#6e6bf5] px-4 py-1.5 text-[12px] font-semibold text-white hover:bg-[#8380ff] cursor-pointer"
          >
            Save changes
          </button>
        </div>
      </div>
    </div>
  );
}
