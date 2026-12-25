import { useEffect, useRef, useState } from 'react';
import { Activity, Sliders, Trash2, Type, Video } from 'lucide-react';
import type { TextLayerConfig, VisualizerConfig, VisualizerMode, VisualizerSource } from '../types';
import {
  DEFAULT_TEXT_CONFIG,
  DEFAULT_VISUALIZER_CONFIG,
  normalizeTextConfig,
  normalizeVisualizerConfig,
} from '../lib/media';
import {
  MIDI_TARGETS,
  type MidiActionTarget,
  type MidiInputInfo,
  type MidiMapping,
  isWebMidiSupported,
} from '../lib/midi';
import { DialogFrame } from './ui/DialogFrame';
import { formatMediaAccessError } from './PermissionDialog';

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
  onRequestPermission?: () => Promise<boolean>;
  onClose: () => void;
}

export function CameraLayerDialog({
  onAddCamera,
  onRequestPermission,
  onClose,
}: CameraLayerDialogProps) {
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
      if (onRequestPermission) {
        const allowed = await onRequestPermission();
        if (!allowed) {
          if (mountedRef.current) {
            setError(
              'Camera access denied. Allow it when prompted, change it in Settings → Preferences, or check Windows Privacy Settings → Camera.'
            );
          }
          return;
        }
      }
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
        setError(formatMediaAccessError('camera', err));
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

/* ============================================================================
 * Real-Time Audio Visualizer Dialog
 * ========================================================================== */

interface VisualizerLayerDialogProps {
  title?: string;
  initialName?: string;
  initialConfig?: Partial<VisualizerConfig>;
  allowSourceSwitch?: boolean;
  onConfirm: (name: string, config: VisualizerConfig) => void;
  onClose: () => void;
}

const VISUALIZER_MODES: Array<{ value: VisualizerMode; label: string }> = [
  { value: 'bars', label: 'Spectrum Bars' },
  { value: 'mirror-bars', label: 'Mirror Bars' },
  { value: 'waveform', label: 'Waveform' },
  { value: 'circle', label: 'Radial Circle' },
];

export function VisualizerLayerDialog({
  title = 'Add Audio Visualizer',
  initialName = 'Live Audio Waves',
  initialConfig,
  allowSourceSwitch = false,
  onConfirm,
  onClose,
}: VisualizerLayerDialogProps) {
  const [name, setName] = useState(initialName);
  const [cfg, setCfg] = useState<VisualizerConfig>(() =>
    normalizeVisualizerConfig(initialConfig ?? { ...DEFAULT_VISUALIZER_CONFIG, source: 'mic' })
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const submit = () => {
    const normalized = normalizeVisualizerConfig(cfg);
    onConfirm(name.trim() || 'Audio Visualizer', normalized);
    onClose();
  };

  return (
    <DialogFrame
      title={title}
      titleId="visualizer-dialog-title"
      widthClass="w-[460px]"
      icon={<Activity className="h-4 w-4 text-vj-primary" />}
      onClose={onClose}
      footer={
        <>
          <span className="text-[11px] text-vj-text-muted">
            {cfg.source === 'mic'
              ? 'Uses live mic / line-in (never sent to speakers)'
              : 'Synced directly to playing audio clip'}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="vj-btn vj-btn-secondary vj-btn-lg">
              Cancel
            </button>
            <button type="button" onClick={submit} className="vj-btn vj-btn-primary vj-btn-lg">
              {initialConfig ? 'Update' : 'Add Visualizer'}
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-4 text-[12px]">
        <div>
          <label htmlFor="viz-layer-name" className="mb-1.5 block font-medium text-vj-text-secondary">
            Layer name
          </label>
          <input
            id="viz-layer-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="vj-input vj-input-lg text-[13px]"
          />
        </div>

        <div className={`grid grid-cols-1 gap-3 ${allowSourceSwitch ? 'sm:grid-cols-2' : ''}`}>
          <div>
            <label htmlFor="viz-layer-mode" className="mb-1.5 block font-medium text-vj-text-secondary">
              Style
            </label>
            <select
              id="viz-layer-mode"
              value={cfg.mode}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, mode: e.target.value as VisualizerMode }))
              }
              className="vj-select vj-select-lg"
            >
              {VISUALIZER_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          {allowSourceSwitch && (
            <div>
              <label htmlFor="viz-layer-source" className="mb-1.5 block font-medium text-vj-text-secondary">
                Input source
              </label>
              <select
                id="viz-layer-source"
                value={cfg.source}
                onChange={(e) =>
                  setCfg((prev) => ({ ...prev, source: e.target.value as VisualizerSource }))
                }
                className="vj-select vj-select-lg"
              >
                <option value="mic">Microphone / Line-In</option>
                <option value="clip">Music Clip</option>
              </select>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex h-9 items-center justify-between gap-2 rounded-md border border-vj-border bg-vj-canvas px-3 text-vj-text-secondary cursor-pointer hover:border-vj-border-strong">
            <span>Primary color</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tabular-nums text-vj-text-muted">
                {cfg.primaryColor}
              </span>
              <input
                type="color"
                value={cfg.primaryColor}
                onChange={(e) => setCfg((prev) => ({ ...prev, primaryColor: e.target.value }))}
                className="vj-color-input"
              />
            </span>
          </label>
          <label className="flex h-9 items-center justify-between gap-2 rounded-md border border-vj-border bg-vj-canvas px-3 text-vj-text-secondary cursor-pointer hover:border-vj-border-strong">
            <span>Secondary color</span>
            <span className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tabular-nums text-vj-text-muted">
                {cfg.secondaryColor}
              </span>
              <input
                type="color"
                value={cfg.secondaryColor}
                onChange={(e) => setCfg((prev) => ({ ...prev, secondaryColor: e.target.value }))}
                className="vj-color-input"
              />
            </span>
          </label>
        </div>

        <div className="space-y-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="viz-sensitivity" className="text-vj-text-secondary">
                Sensitivity
              </label>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">
                {cfg.sensitivity.toFixed(2)}×
              </span>
            </div>
            <input
              id="viz-sensitivity"
              type="range"
              min={0.2}
              max={3.0}
              step={0.05}
              value={cfg.sensitivity}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, sensitivity: Number(e.target.value) }))
              }
              className="vj-slider"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="viz-smoothing" className="text-vj-text-secondary">
                Smoothing
              </label>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">
                {Math.round(cfg.smoothing * 100)}%
              </span>
            </div>
            <input
              id="viz-smoothing"
              type="range"
              min={0.1}
              max={0.95}
              step={0.01}
              value={cfg.smoothing}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, smoothing: Number(e.target.value) }))
              }
              className="vj-slider"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="viz-thickness" className="text-vj-text-secondary">
                Thickness
              </label>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">
                {cfg.thickness} px
              </span>
            </div>
            <input
              id="viz-thickness"
              type="range"
              min={1}
              max={8}
              step={1}
              value={cfg.thickness}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, thickness: Number(e.target.value) }))
              }
              className="vj-slider"
            />
          </div>

          <label className="flex items-center gap-2.5 pt-1 text-vj-text cursor-pointer select-none">
            <input
              type="checkbox"
              checked={cfg.glow}
              onChange={(e) => setCfg((prev) => ({ ...prev, glow: e.target.checked }))}
              className="vj-check shrink-0"
            />
            <span>Enable neon glow effect</span>
          </label>
        </div>

        <div className="space-y-3 rounded-lg border border-vj-border bg-vj-canvas p-3.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-vj-text-secondary">Position &amp; size</span>
            <button
              type="button"
              onClick={() => setCfg((prev) => ({ ...prev, offsetX: 0, offsetY: 0, scale: 1 }))}
              className="text-[11px] font-medium text-vj-primary hover:underline cursor-pointer"
            >
              Reset
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor="viz-offset-x" className="text-vj-text-secondary">
                  Position X
                </label>
                <span className="font-mono text-[11px] tabular-nums text-vj-text">
                  {(cfg.offsetX ?? 0) > 0 ? `+${cfg.offsetX}` : (cfg.offsetX ?? 0)}%
                </span>
              </div>
              <input
                id="viz-offset-x"
                type="range"
                min={-100}
                max={100}
                step={1}
                value={cfg.offsetX ?? 0}
                onChange={(e) =>
                  setCfg((prev) => ({ ...prev, offsetX: Number(e.target.value) }))
                }
                className="vj-slider"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor="viz-offset-y" className="text-vj-text-secondary">
                  Position Y
                </label>
                <span className="font-mono text-[11px] tabular-nums text-vj-text">
                  {(cfg.offsetY ?? 0) > 0 ? `+${cfg.offsetY}` : (cfg.offsetY ?? 0)}%
                </span>
              </div>
              <input
                id="viz-offset-y"
                type="range"
                min={-100}
                max={100}
                step={1}
                value={cfg.offsetY ?? 0}
                onChange={(e) =>
                  setCfg((prev) => ({ ...prev, offsetY: Number(e.target.value) }))
                }
                className="vj-slider"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor="viz-scale" className="text-vj-text-secondary">
                Size / Scale
              </label>
              <span className="font-mono text-[11px] tabular-nums text-vj-text">
                {Math.round((cfg.scale ?? 1) * 100)}%
              </span>
            </div>
            <input
              id="viz-scale"
              type="range"
              min={0.2}
              max={2.5}
              step={0.05}
              value={cfg.scale ?? 1}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, scale: Number(e.target.value) }))
              }
              className="vj-slider"
            />
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
