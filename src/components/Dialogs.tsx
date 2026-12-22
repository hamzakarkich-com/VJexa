import { useState, useEffect, useRef } from 'react';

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
  confirmLabel = 'Yes',
  cancelLabel = 'No',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div className="w-[380px] max-w-[92vw] border border-[#30343b] bg-[#1b1d21] p-4 shadow-2xl">
        <div className="mb-2 text-[14px] font-semibold text-[#dfe2e7]">{title}</div>
        <div className="mb-4 whitespace-pre-wrap text-[12px] text-[#bfc6d0]">{message}</div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`border px-3 py-1.5 text-[12px] cursor-pointer ${
              danger
                ? 'border-[#a62f36] bg-[#a62f36] text-white hover:bg-[#be373f]'
                : 'border-[#2fc4d9] bg-[#2fc4d9] text-[#101214] font-medium hover:bg-[#49d0e3]'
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div className="w-[360px] max-w-[92vw] border border-[#30343b] bg-[#1b1d21] p-4 shadow-2xl">
        <div className="mb-3 text-[14px] font-semibold text-[#dfe2e7]">{title}</div>
        <label className="mb-1 block text-[12px] text-[#a7b0bd]">{label}</label>
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onCancel();
          }}
          className="mb-4 w-full border border-[#30343b] bg-[#121316] px-2.5 py-1.5 text-[13px] text-[#dfe2e7] outline-none focus:border-[#2fc4d9]"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            className="border border-[#2fc4d9] bg-[#2fc4d9] px-3 py-1.5 text-[12px] font-medium text-[#101214] hover:bg-[#49d0e3] cursor-pointer"
          >
            OK
          </button>
        </div>
      </div>
    </div>
  );
}
