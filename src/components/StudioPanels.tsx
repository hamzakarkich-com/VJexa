import { useEffect, useRef, useState } from 'react';
import { Sliders, Trash2, Type, Video } from 'lucide-react';
import type { TextLayerConfig } from '../types';
import { DEFAULT_TEXT_CONFIG, normalizeTextConfig } from '../lib/media';
import {
  MIDI_TARGETS,
  type MidiActionTarget,
  type MidiInputInfo,
  type MidiMapping,
  isWebMidiSupported,
} from '../lib/midi';
import { DialogFrame } from './ui/DialogFrame';

/* ============================================================================
 * Live Text & Lower-Third Overlay Dialog
 * ========================================================================== */

interface TextLayerDialogProps {
  title?: string;
  initialName?: string;
  initialConfig?: Partial<TextLayerConfig>;
  onConfirm: (name: string, config: TextLayerConfig) => void;
  onClose: () => void;
}

export function TextLayerDialog({
  title = 'Add Live Text Layer',
  initialName = 'Text Overlay',
  initialConfig,
  onConfirm,
  onClose,
}: TextLayerDialogProps) {
  const [name, setName] = useState(initialName);
  const [cfg, setCfg] = useState<TextLayerConfig>(() =>
    normalizeTextConfig(initialConfig ?? DEFAULT_TEXT_CONFIG)
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const submit = () => {
    if (!cfg.text.trim()) return;
    onConfirm(name.trim() || 'Text Overlay', normalizeTextConfig(cfg));
    onClose();
  };

  return (
    <DialogFrame
      title={title}
      titleId="text-layer-dialog-title"
      widthClass="w-[468px]"
      icon={<Type className="h-4 w-4 text-vj-primary" />}
      onClose={onClose}
      footer={
        <>
          <span className="text-[11px] text-vj-text-muted">Synced to preview and output</span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
              Cancel
            </button>
            <button
              type="button"
              disabled={!cfg.text.trim()}
              onClick={submit}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              Apply
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4 text-[12px]">
        <div>
          <label htmlFor="text-layer-name" className="mb-1.5 block font-medium text-vj-text-secondary">
            Layer label
          </label>
          <input
            id="text-layer-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="vj-input vj-input-lg"
          />
        </div>

        <div>
          <label htmlFor="text-layer-content" className="mb-1.5 block font-medium text-vj-text-secondary">
            Text content
          </label>
          <textarea
            id="text-layer-content"
            rows={3}
            value={cfg.text}
            onChange={(e) => setCfg((prev) => ({ ...prev, text: e.target.value }))}
            placeholder="Artist Name · Event Title"
            className="vj-textarea"
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="text-layer-size" className="mb-2 flex items-center justify-between text-vj-text-secondary">
              <span>Font size</span>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">{cfg.fontSize} px</span>
            </label>
            <input
              id="text-layer-size"
              type="range"
              min={20}
              max={180}
              value={cfg.fontSize}
              onChange={(e) => setCfg((prev) => ({ ...prev, fontSize: Number(e.target.value) }))}
              className="vj-slider"
            />
          </div>
          <div>
            <label htmlFor="text-layer-bg-op" className="mb-2 flex items-center justify-between text-vj-text-secondary">
              <span>Backdrop opacity</span>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">{cfg.bgOpacity}%</span>
            </label>
            <input
              id="text-layer-bg-op"
              type="range"
              min={0}
              max={100}
              value={cfg.bgOpacity}
              onChange={(e) => setCfg((prev) => ({ ...prev, bgOpacity: Number(e.target.value) }))}
              className="vj-slider"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="text-layer-align" className="mb-1.5 block font-medium text-vj-text-secondary">
              Horizontal align
            </label>
            <select
              id="text-layer-align"
              value={cfg.align}
              onChange={(e) =>
                setCfg((prev) => ({
                  ...prev,
                  align: e.target.value as TextLayerConfig['align'],
                }))
              }
              className="vj-select vj-select-lg"
            >
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
            </select>
          </div>
          <div>
            <label htmlFor="text-layer-pos" className="mb-1.5 block font-medium text-vj-text-secondary">
              Vertical position
            </label>
            <select
              id="text-layer-pos"
              value={cfg.position}
              onChange={(e) =>
                setCfg((prev) => ({
                  ...prev,
                  position: e.target.value as TextLayerConfig['position'],
                }))
              }
              className="vj-select vj-select-lg"
            >
              <option value="top">Top</option>
              <option value="center">Center</option>
              <option value="bottom">Bottom (Lower-third)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex h-9 items-center justify-between gap-2 rounded-md border border-vj-border bg-vj-canvas px-3 text-vj-text-secondary transition-colors hover:border-vj-border-strong cursor-pointer">
            <span>Text color</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tabular-nums text-vj-text-muted">
                {cfg.color}
              </span>
              <input
                type="color"
                value={cfg.color}
                onChange={(e) => setCfg((prev) => ({ ...prev, color: e.target.value }))}
                className="vj-color-input"
              />
            </span>
          </label>
          <label className="flex h-9 items-center justify-between gap-2 rounded-md border border-vj-border bg-vj-canvas px-3 text-vj-text-secondary transition-colors hover:border-vj-border-strong cursor-pointer">
            <span>Backdrop color</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tabular-nums text-vj-text-muted">
                {cfg.bgColor}
              </span>
              <input
                type="color"
                value={cfg.bgColor}
                onChange={(e) => setCfg((prev) => ({ ...prev, bgColor: e.target.value }))}
                className="vj-color-input"
              />
            </span>
          </label>
        </div>
      </div>
    </DialogFrame>
  );
}

/* ============================================================================
 * Live Camera / HDMI Capture Card Dialog
 * ========================================================================== */

interface CameraLayerDialogProps {
  onAddCamera: (name: string, stream: MediaStream) => void;
  onClose: () => void;
}

export function CameraLayerDialog({ onAddCamera, onClose }: CameraLayerDialogProps) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    const load = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
        setError('Camera / capture input is not available in this environment.');
        return;
      }
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (!active) return;
        const cams = list.filter((d) => d.kind === 'videoinput');
        setDevices(cams);
        if (cams.length > 0) setSelectedId(cams[0].deviceId);
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not enumerate cameras.');
      }
    };
    void load();
    return () => {
      active = false;
      mountedRef.current = false;
    };
  }, []);

  const handleStart = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Camera access is not supported here.');
      return;
    }
    setStarting(true);
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedId ? { deviceId: { exact: selectedId } } : true,
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const match = devices.find((d) => d.deviceId === selectedId);
      const trackLabel = stream.getVideoTracks()[0]?.label;
      onAddCamera(match?.label || trackLabel || 'Live Camera', stream);
      onClose();
    } catch (err) {
      if (mountedRef.current) {
        setError(
          err instanceof Error
            ? err.message
            : 'Camera permission denied or device busy.'
        );
      }
    } finally {
      if (mountedRef.current) {
        setStarting(false);
      }
    }
  };

  return (
    <DialogFrame
      title="Add Live Camera / Capture"
      titleId="camera-dialog-title"
      widthClass="w-[440px]"
      icon={<Video className="h-4 w-4 text-vj-secondary" />}
      onClose={onClose}
      footer={
        <>
          <span />
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
              Cancel
            </button>
            <button
              type="button"
              disabled={starting}
              onClick={() => void handleStart()}
              className="vj-btn vj-btn-primary vj-btn-lg"
            >
              {starting ? 'Connecting…' : 'Start Camera'}
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4 text-[12px]">
        <p className="leading-relaxed text-vj-text-secondary">
          Stream a webcam, USB capture card, or virtual camera as a live layer with full blend modes
          and visual effects. Rendered in Preview and in-app Fullscreen Output.
        </p>

        <div>
          <label htmlFor="camera-device-select" className="mb-1.5 block font-medium text-vj-text-secondary">
            Video input device
          </label>
          <select
            id="camera-device-select"
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="vj-select vj-select-lg"
          >
            {devices.length === 0 ? (
              <option value="">Default camera / prompt permission</option>
            ) : (
              devices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))
            )}
          </select>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-vj-danger-border bg-vj-danger-soft px-3.5 py-2.5 text-[12px] text-vj-danger-text"
          >
            {error}
          </div>
        )}
      </div>
    </DialogFrame>
  );
}

/* ============================================================================
 * Web MIDI Controller Dialog
 * ========================================================================== */

interface MidiDialogProps {
  connected: boolean;
  inputs: MidiInputInfo[];
  mappings: MidiMapping[];
  learningTarget: MidiActionTarget | null;
  error: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onStartLearn: (target: MidiActionTarget | null) => void;
  onRemoveMapping: (id: string) => void;
  onClearMappings: () => void;
  onClose: () => void;
}

export function MidiDialog({
  connected,
  inputs,
  mappings,
  learningTarget,
  error,
  onConnect,
  onDisconnect,
  onStartLearn,
  onRemoveMapping,
  onClearMappings,
  onClose,
}: MidiDialogProps) {
  const supported = isWebMidiSupported();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (learningTarget) onStartLearn(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [learningTarget, onStartLearn, onClose]);

  return (
    <DialogFrame
      title="MIDI Controller Setup"
      titleId="midi-dialog-title"
      widthClass="w-[560px]"
      icon={<Sliders className="h-4 w-4 text-vj-primary" />}
      onClose={onClose}
      footer={
        <>
          <span className="font-mono text-[11px] tabular-nums text-vj-text-muted">
            {mappings.length} mapping{mappings.length === 1 ? '' : 's'} saved
          </span>
          <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
            Done
          </button>
        </>
      }
    >
      <div className="space-y-4 text-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5">
          <div className="min-w-0">
            <div className="font-medium text-vj-text">
              {!supported
                ? 'Web MIDI unavailable in this browser'
                : connected
                ? `${inputs.length} MIDI input${inputs.length === 1 ? '' : 's'} connected`
                : 'Connect a MIDI pad or fader controller'}
            </div>
            {inputs.length > 0 && (
              <div className="mt-0.5 truncate font-mono text-[11px] text-vj-text-muted">
                {inputs.map((i) => i.name).join(', ')}
              </div>
            )}
          </div>
          {supported && (
            <button
              type="button"
              onClick={connected ? onDisconnect : onConnect}
              className={`vj-btn ${connected ? 'vj-btn-secondary' : 'vj-btn-primary'}`}
            >
              {connected ? 'Disconnect' : 'Enable MIDI'}
            </button>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-vj-danger-border bg-vj-danger-soft px-3.5 py-2.5 text-[12px] text-vj-danger-text"
          >
            {error}
          </div>
        )}

        {learningTarget && (
          <div className="rounded-md border border-vj-secondary-border bg-vj-secondary-soft px-3.5 py-2.5 text-[12px] text-vj-secondary-pale">
            Press a pad or move a knob/fader on your controller to bind{' '}
            <strong className="font-semibold text-vj-text">
              {MIDI_TARGETS.find((t) => t.target === learningTarget)?.label}
            </strong>
            . Press Esc to cancel.
          </div>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-vj-text-secondary">Action &amp; fader mappings</span>
            {mappings.length > 0 && (
              <button
                type="button"
                onClick={onClearMappings}
                className="text-[11px] font-medium text-vj-danger-text hover:underline cursor-pointer"
              >
                Clear all
              </button>
            )}
          </div>
          <div className="divide-y divide-vj-border overflow-hidden rounded-lg border border-vj-border bg-vj-canvas">
            {MIDI_TARGETS.map((item) => {
              const bound = mappings.find((m) => m.target === item.target);
              const isLearning = learningTarget === item.target;
              return (
                <div
                  key={item.target}
                  className="flex min-h-[44px] items-center justify-between gap-3 px-3.5 py-2 transition-colors hover:bg-vj-surface/70"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-vj-text">{item.label}</div>
                    <div className="font-mono text-[11px] tabular-nums text-vj-text-muted">
                      {bound
                        ? `${bound.type.toUpperCase()} Ch ${bound.channel} · #${bound.number}`
                        : 'Unmapped'}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!connected}
                      onClick={() => onStartLearn(isLearning ? null : item.target)}
                      className={`vj-btn vj-btn-sm ${
                        isLearning
                          ? 'border border-vj-secondary bg-vj-secondary text-vj-on-secondary font-semibold'
                          : 'vj-btn-secondary'
                      }`}
                    >
                      {isLearning ? 'Listening…' : 'Learn'}
                    </button>
                    {bound && (
                      <button
                        type="button"
                        onClick={() => onRemoveMapping(bound.id)}
                        aria-label={`Remove mapping for ${item.label}`}
                        className="vj-icon-btn vj-icon-btn-sm hover:bg-vj-danger-soft hover:text-vj-danger-text"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
