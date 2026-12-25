import { useEffect, useRef, useState } from 'react';
import { Clock, Layers, Trash2 } from 'lucide-react';
import type { ProjectTemplate, RecentProject } from '../types';
import { DialogFrame } from './ui/DialogFrame';
import { formatProjectDisplayName } from '../lib/media';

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
    <DialogFrame
      title={title}
      titleId="confirm-dialog-title"
      widthClass="w-[420px]"
      dangerAccent={danger}
      onClose={onCancel}
      footer={
        <>
          <span />
          <div className="flex items-center gap-2">
            <button type="button" onClick={onCancel} className="vj-btn vj-btn-secondary vj-btn-lg">
              {cancelLabel}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={`vj-btn vj-btn-lg ${danger ? 'vj-btn-danger' : 'vj-btn-primary'}`}
            >
              {confirmLabel}
            </button>
          </div>
        </>
      }
    >
      <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-vj-text-secondary">
        {message}
      </p>
    </DialogFrame>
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);

  const submit = () => {
    const trimmed = value.trim();
    if (trimmed) onConfirm(trimmed);
  };

  return (
    <DialogFrame
      title={title}
      titleId="text-dialog-title"
      widthClass="w-[400px]"
      onClose={onCancel}
      footer={
        <>
          <span />
          <div className="flex items-center gap-2">
            <button type="button" onClick={onCancel} className="vj-btn vj-btn-secondary vj-btn-lg">
              Cancel
            </button>
            <button
              type="button"
              disabled={!value.trim()}
              onClick={submit}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              Save
            </button>
          </div>
        </>
      }
    >
      <div>
        <label htmlFor="text-dialog-input" className="mb-1.5 block text-[12px] font-medium text-vj-text-secondary">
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
          }}
          className="vj-input vj-input-lg text-[13px]"
        />
      </div>
    </DialogFrame>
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
    <DialogFrame
      title="New Project & Recent Shows"
      titleId="templates-dialog-title"
      widthClass="w-[600px]"
      icon={<img src="/assets/logo.png" alt="VJexa" className="h-5 w-5 rounded object-contain" />}
      onClose={onClose}
      footer={
        <>
          <span className="text-[11px] text-vj-text-muted">
            Select a template to start fresh or reopen a saved show
          </span>
          <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
            Close
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <section>
          <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-vj-text-secondary">
            <Layers className="h-3.5 w-3.5 text-vj-primary" />
            Project templates
          </h3>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl)}
                className="flex flex-col items-start rounded-lg border border-vj-border bg-vj-canvas p-4 text-left transition-colors hover:border-vj-primary hover:bg-vj-primary-soft/50 cursor-pointer"
              >
                <div className="mb-1 text-[13px] font-semibold text-vj-text">
                  {tpl.name}
                </div>
                <p className="mb-3 text-[12px] leading-relaxed text-vj-text-muted">
                  {tpl.description}
                </p>
                <div className="mt-auto font-mono text-[11px] tabular-nums text-vj-text-muted">
                  {tpl.deckNames.length} deck{tpl.deckNames.length === 1 ? '' : 's'} ·{' '}
                  {tpl.parallel ? 'Multi-layer' : 'Single'} ·{' '}
                  {tpl.defaultTransitionMs === 0 ? 'Cut' : `${tpl.defaultTransitionMs / 1000} s fade`}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3 className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-vj-text-secondary">
            <Clock className="h-3.5 w-3.5 text-vj-secondary" />
            Recent projects
          </h3>
          {recentProjects.length === 0 ? (
            <div className="rounded-lg border border-dashed border-vj-border bg-vj-canvas px-4 py-6 text-center text-[12px] text-vj-text-muted">
              No recent projects yet. Save or open a show file to populate this list.
            </div>
          ) : (
            <div className="divide-y divide-vj-border overflow-hidden rounded-lg border border-vj-border bg-vj-canvas">
              {recentProjects.map((recent) => (
                <div
                  key={`${recent.path ?? recent.name}-${recent.savedAt}`}
                  className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-2.5 transition-colors hover:bg-vj-surface-elevated"
                >
                  <button
                    type="button"
                    onClick={() => onOpenRecent(recent)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="truncate text-[12px] font-medium text-vj-text">
                      {formatProjectDisplayName(recent.name)}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-vj-text-muted">
                      {recent.path || 'Browser download'} · {recent.deckCount} deck{recent.deckCount === 1 ? '' : 's'} · {recent.clipCount} clip{recent.clipCount === 1 ? '' : 's'}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveRecent(recent)}
                    title="Remove from recent list"
                    aria-label={`Remove ${formatProjectDisplayName(recent.name)} from recent list`}
                    className="vj-icon-btn vj-icon-btn-sm hover:bg-vj-danger-soft hover:text-vj-danger-text"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </DialogFrame>
  );
}
