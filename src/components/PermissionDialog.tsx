import { useEffect, useState } from 'react';
import { Camera, Mic, ShieldCheck, Sliders } from 'lucide-react';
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
 * Formats device access errors after VJexa permission was granted, guiding users
 * cleanly for Camera, Microphone, and MIDI controllers.
 */
export function formatMediaAccessError(kind: MediaPermissionKind, err: unknown): string {
  const name =
    err && typeof err === 'object' && typeof (err as { name?: unknown }).name === 'string'
      ? (err as { name: string }).name
      : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');

  if (kind === 'midi') {
    if (name === 'SecurityError' || name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'MIDI controller access was blocked. Allow MIDI Controller in Settings → Preferences and try again.';
    }
    if (name === 'NotSupportedError') {
      return 'Web MIDI is not supported in this browser or WebView runtime.';
    }
    if (name === 'InvalidStateError' || name === 'AbortError') {
      return 'Could not connect to your MIDI controller right now. Reconnect the USB cable and try again.';
    }
    return msg
      ? `MIDI connection failed: ${msg}`
      : 'Could not connect to your MIDI controller. Check the USB connection and try again.';
  }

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
 * requesting Microphone / Line-In, Camera, or MIDI controller access.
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

  const title =
    kind === 'mic'
      ? 'Allow Microphone / Line-In?'
      : kind === 'midi'
        ? 'Allow MIDI Controller Access?'
        : 'Allow Camera Access?';

  const icon =
    kind === 'mic' ? (
      <Mic className="h-4 w-4 text-vj-primary" />
    ) : kind === 'midi' ? (
      <Sliders className="h-4 w-4 text-vj-primary" />
    ) : (
      <Camera className="h-4 w-4 text-vj-secondary" />
    );

  const description =
    kind === 'mic'
      ? 'VJexa needs access to your microphone or audio line-in to drive live audio-reactive effects and real-time wave visualizers.'
      : kind === 'midi'
        ? 'Allow VJexa to connect to your USB MIDI controller (pads, knobs, and faders) to trigger clips and adjust live parameters.'
        : 'VJexa needs access to your camera or HDMI capture card to display it as a live layer inside your mix.';

  const privacyNote =
    kind === 'mic'
      ? 'Audio is analysed strictly locally in real time — never recorded, saved, or uploaded. Mic input is never sent to your speakers.'
      : kind === 'midi'
        ? 'MIDI messages stay strictly local on this machine. VJexa only reads pad/knob/fader input — SysEx is disabled.'
        : 'Video stays strictly local on this machine — never recorded or uploaded.';

  const tip =
    kind === 'mic'
      ? 'Tip: For playing music files (MP3, WAV, FLAC, OGG, M4A, AAC), import the track directly — no mic permission is needed.'
      : kind === 'midi'
        ? 'Tip: Once allowed, plug in your controller and use MIDI Learn in MIDI Controller Setup to bind pads and faders.'
        : 'If Windows blocks the camera, check Windows Settings → Privacy & security → Camera.';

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
        <p>{description}</p>

        <div className="flex items-start gap-2.5 rounded-lg border border-vj-border bg-vj-canvas p-3 text-[12px] text-vj-text-muted">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-vj-primary" />
          <span>{privacyNote}</span>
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

        <p className="text-[11px] text-vj-text-muted">{tip}</p>
      </div>
    </DialogFrame>
  );
}
