import type { ReactNode } from 'react';
import { X } from 'lucide-react';

interface DialogFrameProps {
  title: string;
  titleId: string;
  subtitle?: string;
  icon?: ReactNode;
  widthClass?: string;
  dangerAccent?: boolean;
  onClose: () => void;
  tabs?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Shared desktop modal frame ensuring uniform header, spacing, border radius,
 * close button, focus containment, and footer proportions across all VJexa dialogs.
 */
export function DialogFrame({
  title,
  titleId,
  subtitle,
  icon,
  widthClass = 'w-[480px]',
  dangerAccent = false,
  onClose,
  tabs,
  footer,
  children,
}: DialogFrameProps) {
  return (
    <div
      className="vj-dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`vj-panel-in vj-dialog-surface ${widthClass}`}
      >
        <div className={`h-[2px] w-full shrink-0 ${dangerAccent ? 'bg-vj-danger' : 'vj-brand-line'}`} />

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-vj-border bg-vj-surface-dim px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon && <span className="flex shrink-0 items-center">{icon}</span>}
            <h2
              id={titleId}
              className="truncate text-[14px] font-semibold tracking-tight text-vj-text"
            >
              {title}
            </h2>
            {subtitle && (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-vj-text-muted">
                · {subtitle}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="vj-icon-btn vj-icon-btn-sm"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {tabs}

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-vj-border bg-vj-surface-dim px-5 py-3 [&>:first-child]:min-w-0 [&>:last-child]:ml-auto [&>:last-child]:shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
