import { useEffect, useState } from 'react';
import { Camera, Mic, ShieldCheck } from 'lucide-react';
import type { MediaPermissions, PermissionChoice } from '../types';
import { DialogFrame } from './ui/DialogFrame';

export type MediaPermissionKind = keyof MediaPermissions;

export interface PermissionResolution {
  proceed: boolean;
  nextChoice: PermissionChoice;
  blockedByPreference: boolean;
}

/**
 * Pure decision helper for Accept / Deny / Remember permission flows.
 */
export function resolvePermissionAction(
  decision: 'accept' | 'deny',
  remember: boolean,
  currentChoice: PermissionChoice
): PermissionChoice {
  if (!remember) return currentChoice;
  return decision === 'accept' ? 'allow' : 'deny';
}

export function evaluateStoredPermission(choice: PermissionChoice): 'ask' | 'allow' | 'deny' {
  if (choice === 'allow') return 'allow';
  if (choice === 'deny') return 'deny';
  return 'ask';
}

/**
 * Formats getUserMedia errors after VJexa permission was granted, guiding users
 * to Windows Privacy Settings when the OS globally blocks Camera or Microphone.
 */
export function formatMediaAccessError(kind: MediaPermissionKind, err: unknown): string {
  const name =
    err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const label = kind === 'mic' ? 'Microphone' : 'Camera';
  const privacyPath =
    kind === 'mic'
      ? 'Windows Settings → Privacy & security → Microphone'
      : 'Windows Settings → Privacy & security → Camera';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `${label} access was blocked by your system. Open ${privacyPath}, turn access ON, and allow desktop apps.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return `No available ${label.toLowerCase()} device was found. Check that it is plugged in and enabled in ${privacyPath}.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${label} is busy or in use by another app. Close conflicting apps and try again.`;
  }
  return msg
    ? `${msg} (Check ${privacyPath} if access is blocked.)`
    : `${label} permission denied or device busy. Check ${privacyPath}.`;
}

interface PermissionDialogProps {
  kind: MediaPermissionKind;
  onAccept: (remember: boolean) => void;
  onDeny: (remember: boolean) => void;
}

/**
 * Custom dark VJexa-styled Accept / Deny permission dialog shown before
 * requesting Microphone / Line-In or Camera access.
 */
export function PermissionDialog({ kind, onAccept, onDeny }: PermissionDialogProps) {
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDeny(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onDeny]);

  const isMic = kind === 'mic';
  const title = isMic ? 'Allow Microphone / Line-In?' : 'Allow Camera Access?';
  const icon = isMic ? (
    <Mic className="h-4 w-4 text-vj-primary" />
  ) : (
    <Camera className="h-4 w-4 text-vj-secondary" />
  );

  return (
    <DialogFrame
      title={title}
      titleId="permission-dialog-title"
      widthClass="w-[440px]"
      icon={icon}
      onClose={() => onDeny(false)}
      footer={
        <>
          <span className="text-[11px] text-vj-text-muted">
            Change anytime in Settings → Preferences
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onDeny(remember)}
              className="vj-btn vj-btn-secondary vj-btn-lg"
            >
              Deny
            </button>
            <button
              type="button"
              onClick={() => onAccept(remember)}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              Accept
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4 text-[13px] leading-relaxed text-vj-text-secondary">
        <p>
          {isMic
            ? 'VJexa needs access to your microphone or audio line-in to drive live audio-reactive effects and real-time wave visualizers.'
            : 'VJexa needs access to your camera or HDMI capture card to display it as a live layer inside your mix.'}
        </p>

        <div className="flex items-start gap-2.5 rounded-lg border border-vj-border bg-vj-canvas p-3 text-[12px] text-vj-text-muted">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-vj-primary" />
          <span>
            {isMic
              ? 'Audio is analysed strictly locally in real time — never recorded, saved, or uploaded. Mic input is never sent to your speakers.'
              : 'Video stays strictly local on this machine — never recorded or uploaded.'}
          </span>
        </div>

        <label className="flex items-center gap-2.5 text-[12px] text-vj-text cursor-pointer select-none">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="vj-check shrink-0"
          />
          <span>Remember my choice for this device</span>
        </label>

        <p className="text-[11px] text-vj-text-muted">
          {isMic
            ? 'Tip: For playing music files (MP3, WAV, FLAC, OGG, M4A, AAC), import the track directly — no mic permission is needed.'
            : 'If Windows blocks the camera, check Windows Settings → Privacy & security → Camera.'}
        </p>
      </div>
    </DialogFrame>
  );
}
