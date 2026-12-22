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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="vj-panel-in w-[412px] max-w-full overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface shadow-2xl"
      >
        <div className={`h-[2px] w-full ${danger ? 'bg-vj-danger' : 'vj-brand-line'}`} />
        <div className="p-5">
          <div id="confirm-dialog-title" className="mb-2 text-[15px] font-semibold tracking-tight text-vj-text">
            {title}
          </div>
          <div className="mb-5 whitespace-pre-wrap text-[12px] leading-relaxed text-vj-text-secondary">
            {message}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-vj-border-strong bg-vj-surface-elevated px-4 py-1.5 text-[12px] font-medium text-vj-text transition-colors hover:bg-vj-surface-hover cursor-pointer"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={`rounded-md px-4 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                danger
                  ? 'bg-vj-danger text-white hover:bg-vj-danger-hover'
                  : 'bg-vj-primary text-vj-on-brand hover:bg-vj-primary-hover'
              }`}
            >
              {confirmLabel}
            </button>
          </div>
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="text-dialog-title"
        className="vj-panel-in w-[392px] max-w-full overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface shadow-2xl"
      >
        <div className="vj-brand-line h-[2px] w-full" />
        <div className="p-5">
          <div id="text-dialog-title" className="mb-3 text-[15px] font-semibold tracking-tight text-vj-text">
            {title}
          </div>
          <label htmlFor="text-dialog-input" className="mb-1.5 block text-[12px] text-vj-text-muted">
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
            className="mb-5 w-full rounded-md border border-vj-border bg-vj-canvas px-3 py-2 text-[13px] text-vj-text outline-none transition-colors focus:border-vj-primary"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-vj-border-strong bg-vj-surface-elevated px-4 py-1.5 text-[12px] font-medium text-vj-text transition-colors hover:bg-vj-surface-hover cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              className="rounded-md bg-vj-primary px-4 py-1.5 text-[12px] font-semibold text-vj-on-brand transition-colors hover:bg-vj-primary-hover cursor-pointer"
            >
              Save
            </button>
          </div>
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/78 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="templates-dialog-title"
        className="vj-panel-in flex max-h-[85vh] w-[580px] max-w-full flex-col overflow-hidden rounded-lg border border-vj-border-strong bg-vj-surface shadow-2xl"
      >
        <div className="vj-brand-line h-[2px] w-full shrink-0" />
        <div className="flex items-center justify-between border-b border-vj-border bg-vj-surface-dim px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <img src="/assets/logo.png" alt="VJexa" className="h-5 w-5 rounded-sm object-contain" />
            <h2 id="templates-dialog-title" className="text-[15px] font-semibold tracking-tight text-vj-text">
              New Project &amp; Recent Shows
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1.5 text-vj-text-muted transition-colors hover:bg-vj-surface-elevated hover:text-vj-text cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-vj-text-secondary">
              <Layers className="h-3.5 w-3.5 text-vj-primary" />
              Project templates
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => onSelectTemplate(tpl)}
                  className="flex flex-col items-start rounded-md border border-vj-border bg-vj-canvas p-3.5 text-left transition-colors hover:border-vj-primary hover:bg-vj-primary-soft/60 cursor-pointer"
                >
                  <div className="mb-1 text-[13px] font-semibold text-vj-text">
                    {tpl.name}
                  </div>
                  <p className="mb-2.5 text-[11px] leading-relaxed text-vj-text-muted">
                    {tpl.description}
                  </p>
                  <div className="mt-auto font-mono text-[10px] tabular-nums text-vj-text-muted">
                    {tpl.deckNames.length} deck{tpl.deckNames.length === 1 ? '' : 's'} ·{' '}
                    {tpl.parallel ? 'Multi-layer' : 'Single'} ·{' '}
                    {tpl.defaultTransitionMs === 0 ? 'Cut' : `${tpl.defaultTransitionMs / 1000} s fade`}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-vj-text-secondary">
              <Clock className="h-3.5 w-3.5 text-vj-secondary" />
              Recent projects
            </h3>
            {recentProjects.length === 0 ? (
              <div className="rounded-md border border-dashed border-vj-border bg-vj-canvas px-4 py-5 text-center text-[12px] text-vj-text-muted">
                No recent projects yet. Save or open a show file to populate this list.
              </div>
            ) : (
              <div className="divide-y divide-vj-border rounded-md border border-vj-border bg-vj-canvas">
                {recentProjects.map((recent) => (
                  <div
                    key={`${recent.path ?? recent.name}-${recent.savedAt}`}
                    className="flex items-center justify-between gap-2 px-3 py-2.5 transition-colors hover:bg-vj-surface-elevated"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenRecent(recent)}
                      className="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div className="truncate text-[12px] font-medium text-vj-text">
                        {recent.name}
                      </div>
                      <div className="truncate font-mono text-[10px] tabular-nums text-vj-text-muted">
                        {recent.path || 'Browser download'} · {recent.deckCount} deck{recent.deckCount === 1 ? '' : 's'} · {recent.clipCount} clip{recent.clipCount === 1 ? '' : 's'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveRecent(recent)}
                      title="Remove from recent list"
                      aria-label={`Remove ${recent.name} from recent list`}
                      className="rounded p-1.5 text-vj-text-muted transition-colors hover:bg-vj-danger-soft hover:text-vj-danger-text cursor-pointer"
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
