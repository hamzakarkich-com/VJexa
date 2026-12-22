import { useState, useEffect, useRef } from 'react';
import { Clock, Layers, Trash2, X } from 'lucide-react';
import type { ProjectTemplate, RecentProject } from '../types';

interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="w-[400px] max-w-full rounded-lg border border-[#2d3345] bg-[#151821] p-5 shadow-2xl"
      >
        <div id="confirm-dialog-title" className="mb-2 text-[15px] font-semibold text-[#e6e9f2]">
          {title}
        </div>
        <div className="mb-5 whitespace-pre-wrap text-[12px] leading-relaxed text-[#a8b0c4]">
          {message}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-[#2d3345] bg-[#1c202c] px-4 py-1.5 text-[12px] font-medium text-[#dfe3ee] hover:border-[#4b536b] cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-md px-4 py-1.5 text-[12px] font-semibold text-white cursor-pointer ${
              danger
                ? 'bg-[#dc424f] hover:bg-[#e5535f]'
                : 'bg-[#6e6bf5] hover:bg-[#8380ff]'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

interface TextInputDialogProps {
  title: string;
  label: string;
  initialValue: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

export function TextInputDialog({
  title,
  label,
  initialValue,
  onConfirm,
  onCancel,
}: TextInputDialogProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onConfirm(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="text-dialog-title"
        className="w-[380px] max-w-full rounded-lg border border-[#2d3345] bg-[#151821] p-5 shadow-2xl"
      >
        <div id="text-dialog-title" className="mb-3 text-[15px] font-semibold text-[#e6e9f2]">
          {title}
        </div>
        <label htmlFor="text-dialog-input" className="mb-1.5 block text-[12px] text-[#939bb0]">
          {label}
        </label>
        <input
          id="text-dialog-input"
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onCancel();
          }}
          className="mb-5 w-full rounded-md border border-[#262b38] bg-[#0e1015] px-3 py-2 text-[13px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5]"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-[#2d3345] bg-[#1c202c] px-4 py-1.5 text-[12px] font-medium text-[#dfe3ee] hover:border-[#4b536b] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            className="rounded-md bg-[#6e6bf5] px-4 py-1.5 text-[12px] font-semibold text-white hover:bg-[#8380ff] cursor-pointer"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

interface TemplatesDialogProps {
  templates: ProjectTemplate[];
  recentProjects: RecentProject[];
  onSelectTemplate: (template: ProjectTemplate) => void;
  onOpenRecent: (recent: RecentProject) => void;
  onRemoveRecent: (recent: RecentProject) => void;
  onClose: () => void;
}

export function TemplatesDialog({
  templates,
  recentProjects,
  onSelectTemplate,
  onOpenRecent,
  onRemoveRecent,
  onClose,
}: TemplatesDialogProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="templates-dialog-title"
        className="flex max-h-[85vh] w-[560px] max-w-full flex-col rounded-lg border border-[#2d3345] bg-[#151821] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#262b38] px-5 py-3.5">
          <h2 id="templates-dialog-title" className="text-[15px] font-semibold text-[#e6e9f2]">
            New Project &amp; Recent Shows
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-[#939bb0] hover:bg-[#1c202c] hover:text-[#e6e9f2] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-[#cbd1df]">
              <Layers className="h-3.5 w-3.5 text-[#8380ff]" />
              Project templates
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onSelectTemplate(tpl)}
                  className="flex flex-col items-start rounded-md border border-[#262b38] bg-[#0e1015] p-3 text-left transition-colors hover:border-[#6e6bf5] hover:bg-[#191b2b] cursor-pointer"
                >
                  <div className="mb-1 text-[13px] font-semibold text-[#e6e9f2]">
                    {tpl.name}
                  </div>
                  <p className="mb-2 text-[11px] leading-relaxed text-[#8e97ad]">
                    {tpl.description}
                  </p>
                  <div className="mt-auto font-mono text-[10px] text-[#7c8499]">
                    {tpl.deckNames.length} deck{tpl.deckNames.length === 1 ? '' : 's'} ·{' '}
                    {tpl.parallel ? 'Multi-layer' : 'Single'} ·{' '}
                    {tpl.defaultTransitionMs === 0 ? 'Cut' : `${tpl.defaultTransitionMs / 1000} s fade`}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-[#cbd1df]">
              <Clock className="h-3.5 w-3.5 text-[#4f86f7]" />
              Recent projects
            </h3>
            {recentProjects.length === 0 ? (
              <div className="rounded-md border border-dashed border-[#262b38] bg-[#0e1015] px-4 py-5 text-center text-[12px] text-[#7c8499]">
                No recent projects yet. Save or open a show file to populate this list.
              </div>
            ) : (
              <div className="divide-y divide-[#202532] rounded-md border border-[#262b38] bg-[#0e1015]">
                {recentProjects.map((recent) => (
                  <div
                    key={`${recent.path ?? recent.name}-${recent.savedAt}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-[#181b26]"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenRecent(recent)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="truncate text-[12px] font-medium text-[#e6e9f2]">
                        {recent.name}
                      </div>
                      <div className="truncate font-mono text-[10px] text-[#7c8499]">
                        {recent.path || 'Browser download'} · {recent.deckCount} deck{recent.deckCount === 1 ? '' : 's'} · {recent.clipCount} clip{recent.clipCount === 1 ? '' : 's'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveRecent(recent)}
                      title="Remove from recent list"
                      aria-label={`Remove ${recent.name} from recent list`}
                      className="rounded p-1 text-[#7c8499] hover:bg-[#3a1a1f] hover:text-[#f87171] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
