import { useState } from 'react';
import type { ShortcutActionName } from '../types';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_NAMES,
  eventToKeyString,
  findShortcutConflict,
} from '../lib/shortcuts';

interface ShortcutsDialogProps {
  shortcuts: Record<ShortcutActionName, string>;
  onSave: (next: Record<ShortcutActionName, string>) => void;
  onClose: () => void;
}

export function ShortcutsDialog({ shortcuts, onSave, onClose }: ShortcutsDialogProps) {
  const [draft, setDraft] = useState<Record<ShortcutActionName, string>>({ ...shortcuts });
  const [recording, setRecording] = useState<ShortcutActionName | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSave = () => {
    const conflict = findShortcutConflict(draft);
    if (conflict) {
      setError(conflict);
      return;
    }
    onSave(draft);
    onClose();
  };

  const handleRestore = () => {
    setDraft({ ...DEFAULT_SHORTCUTS });
    setError(null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75">
      <div className="flex max-h-[88vh] w-[460px] max-w-[94vw] flex-col border border-[#30343b] bg-[#1b1d21] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#30343b] px-4 py-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#dfe2e7]">
            <img src="/assets/icons/edit.svg" alt="" className="h-4 w-4" />
            Keyboard shortcuts
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 hover:bg-[#2a2d33] cursor-pointer"
            title="Close"
          >
            <img src="/assets/icons/close.svg" alt="Close" className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-4 py-3">
          <div className="mb-3 text-[11px] text-[#7d8592]">
            Keys 1–9 are reserved for triggering clips in the active deck. Click a binding to press a new shortcut.
          </div>

          {error && (
            <div className="mb-3 border border-[#a62f36] bg-[#3b1b1e] px-3 py-2 text-[12px] text-[#f5b4b8]">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            {SHORTCUT_NAMES.map((name) => {
              const isRecording = recording === name;
              return (
                <div
                  key={name}
                  className="flex items-center justify-between gap-3 py-0.5"
                >
                  <span className="text-[12px] text-[#dfe2e7]">{name}</span>
                  <div className="flex items-center gap-1">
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
                          setDraft((prev) => ({ ...prev, [name]: seq }));
                          setRecording(null);
                          setError(null);
                        }
                      }}
                      onBlur={() => {
                        if (isRecording) setRecording(null);
                      }}
                      className={`min-w-[130px] border px-2.5 py-1 text-center text-[12px] cursor-pointer ${
                        isRecording
                          ? 'border-[#2fc4d9] bg-[#20343a] text-[#2fc4d9]'
                          : 'border-[#30343b] bg-[#121316] text-[#dfe2e7] hover:border-[#3b4048]'
                      }`}
                    >
                      {isRecording ? 'Press key...' : draft[name] || 'Unassigned'}
                    </button>
                    {draft[name] && (
                      <button
                        type="button"
                        title="Clear shortcut"
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, [name]: '' }))
                        }
                        className="border border-[#30343b] bg-[#2a2d33] px-1.5 py-1 text-[11px] text-[#a7b0bd] hover:border-[#2fc4d9] cursor-pointer"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[#30343b] px-4 py-3">
          <button
            type="button"
            onClick={handleRestore}
            className="border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            Restore Defaults
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="border border-[#2fc4d9] bg-[#2fc4d9] px-3 py-1.5 text-[12px] font-medium text-[#101214] hover:bg-[#49d0e3] cursor-pointer"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
