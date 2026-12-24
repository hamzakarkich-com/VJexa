import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Mic, RefreshCw, ShieldCheck, Volume2 } from 'lucide-react';
import {
  AudioReactiveEngine,
  DEFAULT_AUDIO_INPUT_DEVICE_ID,
  MAX_AUDIO_INPUT_SENSITIVITY,
  MIN_AUDIO_INPUT_SENSITIVITY,
  describeAudioInputError,
  getAudioInputKindTag,
  listAudioInputDevices,
  normalizeAudioSensitivity,
  subscribeAudioDeviceChange,
  type AudioInputDevice,
} from '../lib/audioReactive';
import { DialogFrame } from './ui/DialogFrame';

export interface AudioInputDialogSelection {
  deviceId: string;
  sensitivity: number;
  rememberChoice: boolean;
}

interface AudioInputDialogProps {
  initialDeviceId: string;
  initialSensitivity: number;
  initialAskOnStart: boolean;
  warningMessage?: string | null;
  onConfirm: (selection: AudioInputDialogSelection) => void;
  onCancel: () => void;
}

/**
 * VJexa-styled quick Audio Input picker popup shown when activating Live Mic /
 * Audio Reactive (unless the user checked "Remember my choice").
 */
export function AudioInputDialog({
  initialDeviceId,
  initialSensitivity,
  initialAskOnStart,
  warningMessage,
  onConfirm,
  onCancel,
}: AudioInputDialogProps) {
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(
    initialDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID
  );
  const [sensitivity, setSensitivity] = useState<number>(
    normalizeAudioSensitivity(initialSensitivity)
  );
  const [rememberChoice, setRememberChoice] = useState<boolean>(!initialAskOnStart);
  const [refreshing, setRefreshing] = useState(false);
  const [previewActive, setPreviewActive] = useState(false);
  const [previewLevel, setPreviewLevel] = useState(0);
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noSignal, setNoSignal] = useState(false);

  const previewEngineRef = useRef<AudioReactiveEngine | null>(null);
  const rafRef = useRef<number>(0);
  const lastSignalMsRef = useRef<number>(0);
  const mountedRef = useRef(true);
  const previewReqIdRef = useRef(0);

  const stopPreview = useCallback(() => {
    previewReqIdRef.current += 1;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    previewEngineRef.current?.stop();
    if (mountedRef.current) {
      setPreviewActive(false);
      setPreviewLevel(0);
      setNoSignal(false);
      setActiveLabel(null);
    }
  }, []);

  const refreshDevices = useCallback(async () => {
    setRefreshing(true);
    try {
      const list = await listAudioInputDevices();
      if (!mountedRef.current) return;
      setDevices(list);
    } catch {
      // ignore enumeration errors before permission
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, []);

  const startPreview = useCallback(
    async (deviceId: string, currentSensitivity: number) => {
      const reqId = ++previewReqIdRef.current;
      setError(null);
      setNoSignal(false);
      if (!previewEngineRef.current) {
        previewEngineRef.current = new AudioReactiveEngine();
      }
      const engine = previewEngineRef.current;
      try {
        const res = await engine.start({ deviceId, sensitivity: currentSensitivity });
        if (!mountedRef.current || reqId !== previewReqIdRef.current) {
          if (!mountedRef.current) engine.stop();
          return;
        }
        setPreviewActive(true);
        setActiveLabel(res.label);
        lastSignalMsRef.current = Date.now();
        if (res.usedFallback && deviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID) {
          setError(
            `Saved audio device is unavailable — previewing "${res.label}" instead.`
          );
        }
        // Re-enumerate so OS device labels populate once permission is granted.
        void refreshDevices();

        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        const tick = () => {
          if (!mountedRef.current || reqId !== previewReqIdRef.current || !engine.isRunning()) {
            return;
          }
          const level = engine.getRawLevel();
          setPreviewLevel(level);
          if (level > 0.025) {
            lastSignalMsRef.current = Date.now();
            setNoSignal(false);
          } else if (Date.now() - lastSignalMsRef.current > 2800) {
            setNoSignal(true);
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        if (!mountedRef.current || reqId !== previewReqIdRef.current) return;
        setPreviewActive(false);
        setPreviewLevel(0);
        setActiveLabel(null);
        setError(describeAudioInputError(err));
      }
    },
    [refreshDevices]
  );

  useEffect(() => {
    mountedRef.current = true;
    void refreshDevices();
    void startPreview(initialDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID, sensitivity);
    const unsub = subscribeAudioDeviceChange(() => {
      void refreshDevices();
    });
    return () => {
      mountedRef.current = false;
      unsub();
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      previewEngineRef.current?.stop();
    };
    // Run preview once on mount for the initial device; subsequent changes handled on select.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    previewEngineRef.current?.setSensitivity(sensitivity);
  }, [sensitivity]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopPreview();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel, stopPreview]);

  const handleSelectDevice = (nextDeviceId: string) => {
    setSelectedDeviceId(nextDeviceId);
    void startPreview(nextDeviceId, sensitivity);
  };

  const handleConfirm = () => {
    stopPreview();
    onConfirm({
      deviceId: selectedDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID,
      sensitivity,
      rememberChoice,
    });
  };

  const handleCancel = () => {
    stopPreview();
    onCancel();
  };

  const nonDefaultDevices = devices.filter(
    (d) => d.deviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID
  );
  const savedMissing =
    selectedDeviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID &&
    nonDefaultDevices.length > 0 &&
    !nonDefaultDevices.some((d) => d.deviceId === selectedDeviceId);

  const selectedDeviceEntry = nonDefaultDevices.find(
    (d) => d.deviceId === selectedDeviceId
  );

  return (
    <DialogFrame
      title="Select Audio Input"
      titleId="audio-input-dialog-title"
      widthClass="w-[480px]"
      icon={<Mic className="h-4 w-4 text-vj-primary" />}
      onClose={handleCancel}
      footer={
        <>
          <span className="text-[11px] text-vj-text-muted">
            Change anytime in Settings → Preferences
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="vj-btn vj-btn-secondary vj-btn-lg"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              Start Listening
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-[12px] leading-relaxed text-vj-text-secondary">
          Choose whether Live Mic / Audio Reactive listens to external sound (Laptop Mic,
          USB Mic, Line-In / DJ Mixer) or PC internal sound (Stereo Mix / Virtual Cable).
        </p>

        {warningMessage && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-vj-secondary-border bg-vj-secondary-soft px-3 py-2.5 text-[11px] leading-relaxed text-vj-secondary-pale"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-vj-secondary" />
            <span>{warningMessage}</span>
          </div>
        )}

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label
              htmlFor="audio-popup-device"
              className="text-[12px] font-medium text-vj-text-secondary"
            >
              Input device
            </label>
            <button
              type="button"
              onClick={() => void refreshDevices()}
              disabled={refreshing}
              className="vj-btn vj-btn-secondary h-7 px-2 text-[11px]"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh Devices
            </button>
          </div>
          <select
            id="audio-popup-device"
            value={selectedDeviceId}
            onChange={(e) => handleSelectDevice(e.target.value)}
            className="vj-select vj-select-lg"
          >
            <option value={DEFAULT_AUDIO_INPUT_DEVICE_ID}>
              System Default
            </option>
            {savedMissing && (
              <option value={selectedDeviceId}>
                Previously saved device (disconnected)
              </option>
            )}
            {nonDefaultDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label} — {getAudioInputKindTag(d.kindHint)}
              </option>
            ))}
          </select>
          {selectedDeviceEntry?.kindHint === 'pc-internal' && (
            <p className="mt-1.5 text-[11px] text-vj-secondary-text">
              PC internal sound selected ({selectedDeviceEntry.label}). Switch to your
              Microphone or Line-In to react to external room/DJ music.
            </p>
          )}
        </div>

        <div className="rounded-lg border border-vj-border bg-vj-canvas p-3">
          <div className="mb-2 flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-1.5 font-medium text-vj-text-secondary">
              <Volume2 className="h-3.5 w-3.5 text-vj-primary" />
              Live level preview
            </span>
            <span className="truncate font-mono text-[10px] tabular-nums text-vj-text-muted">
              {previewActive
                ? `${activeLabel ?? 'Listening'} · ${Math.round(previewLevel * 100)}%`
                : 'Preview stopped'}
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-vj-surface">
            <div
              className={`h-full transition-[width] duration-75 ${
                previewLevel > 0.85
                  ? 'bg-vj-danger'
                  : previewLevel > 0.6
                    ? 'bg-vj-secondary'
                    : 'bg-vj-primary'
              }`}
              style={{ width: `${Math.round(previewLevel * 100)}%` }}
            />
          </div>
          {noSignal && previewActive && !error && (
            <p className="mt-2 text-[11px] leading-relaxed text-vj-secondary-text">
              No signal detected yet. Clap or play music, check Windows Settings → Privacy
              &amp; security → Microphone, and confirm Stereo Mix is not overriding your mic.
            </p>
          )}
          {error && (
            <div
              role="alert"
              className="mt-2 rounded-md border border-vj-danger-border bg-vj-danger-soft px-2.5 py-2 text-[11px] leading-relaxed text-vj-danger-text"
            >
              {error}
            </div>
          )}
        </div>

        <div>
          <div className="mb-1.5 flex items-center justify-between text-[12px]">
            <label
              htmlFor="audio-popup-sensitivity"
              className="font-medium text-vj-text-secondary"
            >
              Sensitivity
            </label>
            <span className="font-mono text-[11px] font-semibold tabular-nums text-vj-primary-text">
              {sensitivity.toFixed(1)}x
            </span>
          </div>
          <input
            id="audio-popup-sensitivity"
            type="range"
            min={MIN_AUDIO_INPUT_SENSITIVITY}
            max={MAX_AUDIO_INPUT_SENSITIVITY}
            step={0.1}
            value={sensitivity}
            onChange={(e) => setSensitivity(normalizeAudioSensitivity(Number(e.target.value)))}
            className="vj-slider"
          />
        </div>

        <label className="flex items-start gap-2.5 text-[12px] text-vj-text cursor-pointer select-none">
          <input
            type="checkbox"
            checked={rememberChoice}
            onChange={(e) => setRememberChoice(e.target.checked)}
            className="vj-check mt-0.5 shrink-0"
          />
          <span>Remember my choice (change later in Settings)</span>
        </label>

        <div className="flex items-start gap-2.5 rounded-lg border border-vj-border bg-vj-canvas p-2.5 text-[11px] text-vj-text-muted">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-vj-primary" />
          <span>
            Analysed strictly locally in real time — never recorded or sent to your speakers
            (zero echo or feedback).
          </span>
        </div>
      </div>
    </DialogFrame>
  );
}
