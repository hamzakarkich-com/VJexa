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
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-[400px] max-w-full rounded-lg border border-[#2d3345] bg-[#151821] p-5 shadow-2xl">
        <div className="mb-2 text-[15px] font-semibold text-[#e6e9f2]">{title}</div>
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-[380px] max-w-full rounded-lg border border-[#2d3345] bg-[#151821] p-5 shadow-2xl">
        <div className="mb-3 text-[15px] font-semibold text-[#e6e9f2]">{title}</div>
        <label className="mb-1.5 block text-[12px] text-[#939bb0]">{label}</label>
        <input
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
