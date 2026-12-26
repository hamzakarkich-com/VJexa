import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Activity,
  Camera,
  Eye,
  EyeOff,
  Film,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Maximize2,
  Monitor,
  Music,
  OctagonX,
  QrCode,
  RefreshCw,
  Sliders,
  Trash2,
  Type,
  Upload,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import jsQR from 'jsqr';
import { PlaybackEngine } from '../engine/PlaybackEngine';
import { SceneCanvas } from './SceneCanvas';
import type {
  BlendMode,
  Clip,
  LayerState,
  TransitionType,
} from '../types';
import {
  ACCEPT_MEDIA_ATTR,
  APP_DISPLAY_VERSION,
  BLEND_MODES,
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_TEXT_CONFIG,
  DEFAULT_VISUALIZER_CONFIG,
  TRANSITION_TYPES,
  detectMediaType,
  normalizeTextConfig,
  stripExtension,
  uid,
} from '../lib/media';
import {
  REMOTE_DEFAULT_PORT,
  buildRemoteWsUrl,
  isValidRemotePreviewDataUrl,
  parseRemoteConnectionString,
  type RemoteCommand,
  type RemoteConnectionStatus,
  type RemoteServerMessage,
  type RemoteStateSnapshot,
} from '../lib/remoteProtocol';

type MobileTab = 'output' | 'layers' | 'decks' | 'media' | 'connect';
type MobileMode = 'standalone' | 'remote';

const STORAGE_REMOTE_HOST_KEY = 'vjexa_remote_last_host';
const STORAGE_REMOTE_PORT_KEY = 'vjexa_remote_last_port';

const TRANSITION_MS_PRESETS = [
  { label: 'Cut', value: 0 },
  { label: '250 ms', value: 250 },
  { label: '500 ms', value: 500 },
  { label: '1000 ms', value: 1000 },
  { label: '2000 ms', value: 2000 },
];

interface MobileStudioProps {
  onSwitchToDesktop?: () => void;
}

export function MobileStudio({ onSwitchToDesktop }: MobileStudioProps) {
  const [mode, setMode] = useState<MobileMode>('standalone');
  const [tab, setTab] = useState<MobileTab>('output');

  // Standalone PlaybackEngine
  const engine = useMemo(() => new PlaybackEngine(), []);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [localLayers, setLocalLayers] = useState<LayerState[]>([]);
  const [localClips, setLocalClips] = useState<Clip[]>([]);
  const [clipUrls, setClipUrls] = useState<Record<string, string>>({});
  const [blackout, setBlackout] = useState(false);
  const [flashActive, setFlashActive] = useState(false);
  const [masterMute, setMasterMute] = useState(false);
  const [masterOpacity, setMasterOpacity] = useState(100);
  const [masterVolume, setMasterVolume] = useState(100);
  const [parallel, setParallel] = useState(false);
  const [transitionType, setTransitionType] = useState<TransitionType>('crossfade');
  const [transitionMs, setTransitionMs] = useState(0);
  const [audioReact, setAudioReact] = useState(false);
  const [bpm, setBpm] = useState(120);
  const [textDraft, setTextDraft] = useState('VJexa Live');
  const [activeRemoteDeckId, setActiveRemoteDeckId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Remote WebSocket state
  const [remoteHost, setRemoteHost] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_REMOTE_HOST_KEY) || '';
    } catch {
      return '';
    }
  });
  const [remotePort, setRemotePort] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(STORAGE_REMOTE_PORT_KEY));
      return Number.isInteger(saved) && saved > 0 && saved <= 65535 ? saved : REMOTE_DEFAULT_PORT;
    } catch {
      return REMOTE_DEFAULT_PORT;
    }
  });
  const [remotePin, setRemotePin] = useState('');
  const [remoteLinkInput, setRemoteLinkInput] = useState('');
  const [showManualConnect, setShowManualConnect] = useState(false);
  const [qrScanning, setQrScanning] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [connStatus, setConnStatus] = useState<RemoteConnectionStatus>('disconnected');
  const [connError, setConnError] = useState<string | null>(null);
  const [remoteState, setRemoteState] = useState<RemoteStateSnapshot | null>(null);
  const [remotePreviewUrl, setRemotePreviewUrl] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const manualDisconnectRef = useRef(false);
  const everConnectedRef = useRef(false);
  const tapTimesRef = useRef<number[]>([]);
  const flashTimerRef = useRef<number | null>(null);
  const clipUrlsRef = useRef<Record<string, string>>({});
  const qrVideoRef = useRef<HTMLVideoElement | null>(null);
  const qrStreamRef = useRef<MediaStream | null>(null);
  const qrRafRef = useRef<number>(0);

  clipUrlsRef.current = clipUrls;

  // Bind PlaybackEngine host container and clock
  useEffect(() => {
    if (hostRef.current) {
      engine.setHostContainer(hostRef.current);
    }
    engine.setPerformanceMode('low-end');
    engine.setOutputConfig(1920, 1080, 'contain');
    engine.startClock();

    const syncLocal = () => {
      setLocalLayers(engine.getOrderedLayers());
      setBlackout(engine.getBlackout());
      setFlashActive(engine.getFlash());
      setMasterMute(engine.getMasterMute());
      setMasterOpacity(engine.getMasterOpacity());
      setMasterVolume(engine.getMasterVolume());
      setParallel(engine.getParallel());
      setTransitionType(engine.getTransitionType());
      setTransitionMs(engine.getFadeMs());
    };
    syncLocal();
    const unsub = engine.subscribe(syncLocal);

    // Keep screen awake during live mobile performances when supported
    let wakeLock: { release?: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release?: () => Promise<void> }> };
    };
    nav.wakeLock?.request('screen').then((sentinel) => {
      wakeLock = sentinel;
    }).catch(() => {});

    return () => {
      unsub();
      engine.stopClock();
      engine.dispose();
      Object.values(clipUrlsRef.current).forEach((url) => {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      });
      wakeLock?.release?.().catch(() => {});
    };
  }, [engine]);

  // Brief auto-clearing status toast
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2400);
  }, []);

  // Audio-reactive pulse loop when enabled in Standalone mode
  useEffect(() => {
    if (!audioReact || mode !== 'standalone') return;
    let rafId = 0;
    let active = true;
    const periodMs = Math.max(250, Math.round(60000 / Math.max(40, bpm)));
    const tick = (now: number) => {
      if (!active) return;
      const phase = (now % periodMs) / periodMs;
      const pulse = Math.pow(Math.max(0, 1 - phase * 2.2), 2);
      engine.setAudioPulse(pulse);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      engine.setAudioPulse(0);
    };
  }, [audioReact, bpm, engine, mode]);

  // Clean up WebSocket on unmount
  useEffect(() => {
    return () => {
      manualDisconnectRef.current = true;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      wsRef.current?.close();
    };
  }, []);

  const sendRemote = useCallback((command: RemoteCommand) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify({ type: 'COMMAND', command }));
      return true;
    } catch {
      return false;
    }
  }, []);

  const disconnectRemote = useCallback(() => {
    manualDisconnectRef.current = true;
    everConnectedRef.current = false;
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setConnStatus('disconnected');
    setConnError(null);
    setRemotePreviewUrl(null);
  }, []);

  const connectRemote = useCallback(
    (hostOverride?: string, portOverride?: number, pinOverride?: string) => {
      const targetHost = (hostOverride ?? remoteHost).trim();
      const targetPort = portOverride ?? remotePort;
      const targetPin = (pinOverride ?? remotePin).replace(/[^0-9]/g, '');

      if (!targetHost) {
        setConnError('Enter the desktop IP address from VJexa Settings.');
        setConnStatus('error');
        return;
      }
      if (!targetPin) {
        setConnError('Enter the 6-digit PIN shown on VJexa Desktop.');
        setConnStatus('auth-error');
        return;
      }

      manualDisconnectRef.current = false;
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }

      try {
        localStorage.setItem(STORAGE_REMOTE_HOST_KEY, targetHost);
        localStorage.setItem(STORAGE_REMOTE_PORT_KEY, String(targetPort));
      } catch {
        // ignore storage restrictions
      }

      setConnStatus('connecting');
      setConnError(null);

      const url = buildRemoteWsUrl(targetHost, targetPort, targetPin);
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch (err) {
        setConnStatus('error');
        setConnError(err instanceof Error ? err.message : 'Unable to connect to Desktop.');
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        everConnectedRef.current = true;
        setConnStatus('connected');
        setConnError(null);
        setMode('remote');
        sendRemote({ type: 'REQUEST_STATE' });
        showNotice('Connected to VJexa Desktop');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as RemoteServerMessage;
          if (msg.type === 'STATE' && msg.payload) {
            setRemoteState(msg.payload);
            setActiveRemoteDeckId((curr) =>
              curr && msg.payload.decks.some((d) => d.id === curr)
                ? curr
                : (msg.payload.activeDeckId ?? msg.payload.decks[0]?.id ?? null)
            );
          } else if (msg.type === 'PREVIEW_FRAME' && isValidRemotePreviewDataUrl(msg.dataUrl)) {
            setRemotePreviewUrl(msg.dataUrl);
          } else if (msg.type === 'AUTH_ERROR') {
            setConnStatus('auth-error');
            setConnError(msg.message || 'Invalid PIN.');
            manualDisconnectRef.current = true;
            ws.close();
          }
        } catch {
          // ignore malformed payload
        }
      };

      ws.onerror = () => {
        setConnStatus((curr) => (curr === 'auth-error' ? curr : 'error'));
        setConnError(
          `Could not reach ${targetHost}:${targetPort}. Check Wi-Fi, IP, and Windows Firewall.`
        );
      };

      ws.onclose = (ev) => {
        if (wsRef.current === ws) wsRef.current = null;
        if (ev.code === 4401) {
          everConnectedRef.current = false;
          setConnStatus('auth-error');
          setConnError('Invalid PIN. Check the code on VJexa Desktop.');
          manualDisconnectRef.current = true;
          return;
        }
        if (manualDisconnectRef.current) {
          setConnStatus((curr) => (curr === 'auth-error' ? curr : 'disconnected'));
          return;
        }
        if (!everConnectedRef.current) {
          setConnStatus((curr) => (curr === 'auth-error' ? curr : 'error'));
          return;
        }
        setConnStatus('disconnected');
        if (autoReconnect) {
          reconnectTimerRef.current = window.setTimeout(() => {
            if (!manualDisconnectRef.current) {
              connectRemote(targetHost, targetPort, targetPin);
            }
          }, 2500);
        }
      };
    },
    [autoReconnect, remoteHost, remotePin, remotePort, sendRemote, showNotice]
  );

  const handleApplyLinkString = () => {
    const parsed = parseRemoteConnectionString(remoteLinkInput, remotePort);
    if (!parsed) {
      setConnError('Paste the connection link copied from VJexa Desktop.');
      setConnStatus('error');
      return;
    }
    setRemoteHost(parsed.host);
    setRemotePort(parsed.port);
    if (parsed.pin) setRemotePin(parsed.pin);
    setRemoteLinkInput('');
    connectRemote(parsed.host, parsed.port, parsed.pin || remotePin);
  };

  const stopQrScanner = useCallback(() => {
    if (qrRafRef.current) {
      cancelAnimationFrame(qrRafRef.current);
      qrRafRef.current = 0;
    }
    if (qrStreamRef.current) {
      qrStreamRef.current.getTracks().forEach((track) => track.stop());
      qrStreamRef.current = null;
    }
    if (qrVideoRef.current) {
      qrVideoRef.current.srcObject = null;
    }
    setQrScanning(false);
  }, []);

  const startQrScanner = useCallback(async () => {
    setQrError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setQrError('Camera is not available on this device. Use the PIN & manual IP option below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      qrStreamRef.current = stream;
      setQrScanning(true);

      const scanCanvas = document.createElement('canvas');
      const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

      const tick = () => {
        const video = qrVideoRef.current;
        if (!qrStreamRef.current) return;
        if (video && video.readyState >= 2 && video.videoWidth > 0 && scanCtx) {
          if (video.srcObject !== qrStreamRef.current) {
            video.srcObject = qrStreamRef.current;
            void video.play().catch(() => {});
          }
          const w = Math.min(480, video.videoWidth);
          const h = Math.round((video.videoHeight / video.videoWidth) * w);
          if (scanCanvas.width !== w || scanCanvas.height !== h) {
            scanCanvas.width = w;
            scanCanvas.height = h;
          }
          scanCtx.drawImage(video, 0, 0, w, h);
          const img = scanCtx.getImageData(0, 0, w, h);
          const code = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
          if (code?.data) {
            const parsed = parseRemoteConnectionString(code.data, remotePort);
            if (parsed) {
              stopQrScanner();
              setRemoteHost(parsed.host);
              setRemotePort(parsed.port);
              const nextPin = parsed.pin || remotePin;
              if (parsed.pin) setRemotePin(parsed.pin);
              connectRemote(parsed.host, parsed.port, nextPin);
              return;
            }
          }
        }
        qrRafRef.current = requestAnimationFrame(tick);
      };

      // Attach stream as soon as the video element mounts
      window.setTimeout(() => {
        if (qrVideoRef.current && qrStreamRef.current) {
          qrVideoRef.current.srcObject = qrStreamRef.current;
          void qrVideoRef.current.play().catch(() => {});
        }
      }, 40);
      qrRafRef.current = requestAnimationFrame(tick);
    } catch {
      stopQrScanner();
      setQrError('Camera permission denied. Allow camera access or enter IP & PIN manually.');
    }
  }, [connectRemote, remotePin, remotePort, stopQrScanner]);

  useEffect(() => {
    if (!qrScanning) return;
    const video = qrVideoRef.current;
    const stream = qrStreamRef.current;
    if (video && stream) {
      video.srcObject = stream;
      void video.play().catch(() => {});
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopQrScanner();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [qrScanning, stopQrScanner]);

  useEffect(() => {
    if (tab !== 'connect' && qrScanning) {
      stopQrScanner();
    }
  }, [qrScanning, stopQrScanner, tab]);

  useEffect(() => {
    return () => {
      stopQrScanner();
    };
  }, [stopQrScanner]);

  // Unified control values depending on Standalone vs Remote mode
  const isRemote = mode === 'remote';
  const effectiveWidth = isRemote ? (remoteState?.outputWidth ?? 1920) : 1920;
  const effectiveHeight = isRemote ? (remoteState?.outputHeight ?? 1080) : 1080;
  const effectiveBlackout = isRemote ? (remoteState?.blackout ?? false) : blackout;
  const effectiveFlash = isRemote ? (remoteState?.flashActive ?? false) : flashActive;
  const effectiveMute = isRemote ? (remoteState?.masterMute ?? false) : masterMute;
  const effectiveOpacity = isRemote ? (remoteState?.masterOpacity ?? 100) : masterOpacity;
  const effectiveVolume = isRemote ? (remoteState?.masterVolume ?? 100) : masterVolume;
  const effectiveParallel = isRemote ? (remoteState?.parallel ?? false) : parallel;
  const effectiveTransitionType = isRemote
    ? (remoteState?.transitionType ?? 'crossfade')
    : transitionType;
  const effectiveTransitionMs = isRemote ? (remoteState?.transitionMs ?? 0) : transitionMs;
  const effectiveBpm = isRemote ? (remoteState?.bpm ?? bpm) : bpm;
  const effectiveAudioReact = isRemote ? (remoteState?.audioReactEnabled ?? false) : audioReact;

  const handleToggleBlackout = () => {
    const next = !effectiveBlackout;
    if (isRemote) {
      sendRemote({ type: 'SET_BLACKOUT', value: next });
    } else {
      engine.setBlackout(next);
    }
  };

  const handleFlashTap = () => {
    if (isRemote) {
      sendRemote({ type: 'SET_FLASH', value: true });
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        sendRemote({ type: 'SET_FLASH', value: false });
      }, 160);
    } else {
      engine.setFlash(true);
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        engine.setFlash(false);
      }, 160);
    }
  };

  const handleToggleMute = () => {
    const next = !effectiveMute;
    if (isRemote) {
      sendRemote({ type: 'SET_MASTER_MUTE', value: next });
    } else {
      engine.setMasterMute(next);
    }
  };

  const handleMasterOpacity = (value: number) => {
    if (isRemote) {
      sendRemote({ type: 'SET_MASTER_OPACITY', value });
    } else {
      engine.setMasterOpacity(value);
    }
  };

  const handleMasterVolume = (value: number) => {
    if (isRemote) {
      sendRemote({ type: 'SET_MASTER_VOLUME', value });
    } else {
      engine.setMasterVolume(value);
    }
  };

  const handleToggleParallel = () => {
    const next = !effectiveParallel;
    if (isRemote) {
      sendRemote({ type: 'SET_PARALLEL', value: next });
    } else {
      engine.setParallel(next);
    }
  };

  const handleTransitionType = (next: TransitionType) => {
    if (isRemote) {
      sendRemote({ type: 'SET_TRANSITION_TYPE', value: next });
    } else {
      engine.setTransitionType(next);
    }
  };

  const handleTransitionMs = (next: number) => {
    if (isRemote) {
      sendRemote({ type: 'SET_TRANSITION_MS', value: next });
    } else {
      engine.setFadeMs(next);
    }
  };

  const handleTapBpm = () => {
    if (isRemote) {
      sendRemote({ type: 'TAP_BPM' });
      return;
    }
    const now = performance.now();
    const history = tapTimesRef.current.filter((t) => now - t < 2500);
    history.push(now);
    tapTimesRef.current = history;
    if (history.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < history.length; i += 1) diffs.push(history[i] - history[i - 1]);
      const avg = diffs.reduce((sum, d) => sum + d, 0) / diffs.length;
      if (avg > 150) {
        setBpm(Math.min(240, Math.max(40, Math.round(60000 / avg))));
      }
    }
  };

  const handleToggleAudioReact = () => {
    const next = !effectiveAudioReact;
    if (isRemote) {
      sendRemote({ type: 'SET_AUDIO_REACT', value: next });
    } else {
      setAudioReact(next);
    }
  };

  const handleFullscreenPreview = () => {
    const el = previewWrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {
        showNotice('Fullscreen is not available on this screen');
      });
    }
  };

  // Standalone Media Actions
  const handleImportFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;
    const addedClips: Clip[] = [];
    const addedUrls: Record<string, string> = {};

    for (const file of files) {
      const mediaType = detectMediaType(file.name);
      if (!mediaType || mediaType === 'audio') continue;
      const id = uid();
      const url = URL.createObjectURL(file);
      const ext = file.name.includes('.') ? `.${file.name.split('.').pop()?.toLowerCase()}` : '';
      addedUrls[id] = url;
      addedClips.push({
        id,
        assetId: id,
        path: file.name,
        name: stripExtension(file.name) || file.name,
        folder: 'Mobile',
        mediaType,
        extension: ext,
        duration: mediaType === 'image' ? 'Image' : 'Video',
        durationSec: 0,
        volume: 100,
        opacity: 100,
        blendMode: 'normal',
        loop: true,
        mute: false,
        effects: { ...DEFAULT_LAYER_EFFECTS },
      });
    }

    if (addedClips.length > 0) {
      setClipUrls((prev) => ({ ...prev, ...addedUrls }));
      setLocalClips((prev) => [...prev, ...addedClips]);
      showNotice(`Imported ${addedClips.length} clip${addedClips.length > 1 ? 's' : ''}`);
      setTab('decks');
    }
    event.target.value = '';
  };

  const handleAddVisualizer = () => {
    engine.addVisualizerLayer('Audio Visualizer', { ...DEFAULT_VISUALIZER_CONFIG });
    showNotice('Added visualizer layer');
    setTab('layers');
  };

  const handleAddText = () => {
    const content = textDraft.trim() || 'VJexa Live';
    engine.addTextLayer(
      content.slice(0, 20),
      normalizeTextConfig({ ...DEFAULT_TEXT_CONFIG, text: content })
    );
    showNotice('Added text overlay');
    setTab('layers');
  };

  const handleAddCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      showNotice('Camera unavailable on this device');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      engine.addCameraLayer('Live Camera', stream);
      showNotice('Added live camera');
      setTab('layers');
    } catch {
      showNotice('Camera permission denied');
    }
  };

  const remoteDecks = remoteState?.decks ?? [];
  const activeRemoteDeck =
    remoteDecks.find((d) => d.id === activeRemoteDeckId) ?? remoteDecks[0] ?? null;

  const layersList = isRemote ? (remoteState?.layers ?? []) : localLayers;
  const outputStatusText = isRemote
    ? connStatus === 'connected'
      ? remoteState?.outputLive
        ? 'Live'
        : 'Standby'
      : 'Offline'
    : localLayers.some((l) => l.enabled)
      ? 'Active'
      : 'Standby';

  const statusColorClass =
    outputStatusText === 'Live' || outputStatusText === 'Active'
      ? 'text-vj-primary-text'
      : outputStatusText === 'Offline'
        ? 'text-vj-danger-text'
        : 'text-vj-text-muted';

  const connStatusLabel =
    connStatus === 'connected'
      ? 'Connected'
      : connStatus === 'connecting'
        ? 'Connecting…'
        : connStatus === 'auth-error'
          ? 'Wrong PIN'
          : connStatus === 'error'
            ? 'Offline'
            : 'Disconnected';

  return (
    <div
      className="flex h-dvh w-full flex-col overflow-hidden bg-vj-canvas text-vj-text select-none"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      {/* Hidden DOM host for Standalone media elements */}
      <div
        ref={hostRef}
        className="pointer-events-none fixed -left-[9999px] -top-[9999px] h-0 w-0 overflow-hidden"
        aria-hidden="true"
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_MEDIA_ATTR}
        onChange={handleImportFiles}
        className="hidden"
      />

      {/* Compact Top Bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-vj-border bg-vj-surface px-3.5">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/assets/logo.png"
            alt="VJexa"
            className="h-6 w-6 shrink-0 rounded-md object-contain"
          />
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="text-[14px] font-bold tracking-tight text-vj-text">VJexa</span>
            <span className="font-mono text-[10px] text-vj-text-muted">v{APP_DISPLAY_VERSION}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Mode Switch: Standalone <-> Remote */}
          <div className="flex rounded-lg border border-vj-border bg-vj-canvas p-0.5">
            <button
              type="button"
              onClick={() => setMode('standalone')}
              className={`h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'standalone'
                  ? 'bg-vj-primary text-vj-on-brand'
                  : 'text-vj-text-muted hover:text-vj-text'
              }`}
            >
              Local
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('remote');
                if (connStatus !== 'connected') setTab('connect');
              }}
              className={`flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'remote'
                  ? 'bg-vj-primary text-vj-on-brand'
                  : 'text-vj-text-muted hover:text-vj-text'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connStatus === 'connected'
                    ? 'bg-vj-success'
                    : connStatus === 'connecting'
                      ? 'bg-vj-secondary'
                      : 'bg-vj-text-faint'
                }`}
              />
              Remote
            </button>
          </div>

          {onSwitchToDesktop && (
            <button
              type="button"
              onClick={onSwitchToDesktop}
              title="Open Desktop Studio"
              className="flex h-8 w-8 items-center justify-center rounded-md border border-vj-border bg-vj-surface-elevated text-vj-text-secondary cursor-pointer hover:text-vj-text"
            >
              <Monitor className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Pinned Preview Monitor + Quick Performance Actions (Matches Desktop Sidebar Style) */}
      <section className="shrink-0 border-b border-vj-border bg-vj-surface px-3.5 pt-3 pb-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[13px] font-semibold text-vj-text">Preview Monitor</span>
          <span className="font-mono text-[11px] tabular-nums text-vj-text-muted">
            {effectiveWidth} × {effectiveHeight}
          </span>
        </div>

        <div
          ref={previewWrapRef}
          className="relative aspect-video w-full overflow-hidden rounded-lg border border-vj-border bg-black"
        >
          {isRemote ? (
            remotePreviewUrl ? (
              <img
                src={remotePreviewUrl}
                alt="Desktop Live Preview"
                className="h-full w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-4 text-center">
                {connStatus === 'connected' ? (
                  <>
                    <Monitor className="h-5 w-5 text-vj-primary" />
                    <span className="text-[11px] text-vj-text-secondary">
                      Connected to Desktop
                    </span>
                    <span className="text-[10px] text-vj-text-faint">
                      Waiting for live preview frames…
                    </span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-5 w-5 text-vj-text-faint" />
                    <span className="text-[11px] text-vj-text-muted">
                      Connect to Desktop in the Remote tab
                    </span>
                  </>
                )}
              </div>
            )
          ) : (
            <SceneCanvas
              engine={engine}
              width={640}
              height={360}
              fitMode="contain"
              previewFpsCap={30}
              maxWidth={960}
              maxHeight={540}
              className="h-full w-full"
            />
          )}

          {effectiveBlackout && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/85">
              <span className="rounded border border-vj-danger-border bg-vj-danger-soft px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-vj-danger-text">
                Blackout
              </span>
            </div>
          )}

          {effectiveFlash && (
            <div className="pointer-events-none absolute inset-0 bg-white/85" />
          )}

          {!isRemote && (
            <button
              type="button"
              onClick={handleFullscreenPreview}
              aria-label="Toggle fullscreen preview"
              className="absolute right-2 bottom-2 flex h-7 w-7 items-center justify-center rounded-md border border-white/15 bg-black/60 text-white/80 backdrop-blur-sm cursor-pointer hover:text-white"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 3 Large Touch Action Buttons: Blackout · Flash · Audio (Matches Desktop) */}
        <div className="mt-2.5 grid grid-cols-3 gap-2">
          <button
            type="button"
            aria-pressed={effectiveBlackout}
            onClick={handleToggleBlackout}
            className={`vj-btn h-11 rounded-lg text-[13px] font-semibold ${
              effectiveBlackout
                ? 'vj-btn-danger'
                : 'vj-btn-secondary hover:border-vj-danger hover:bg-vj-danger-soft'
            }`}
          >
            <span>{effectiveBlackout ? 'Restore' : 'Blackout'}</span>
          </button>

          <button
            type="button"
            aria-pressed={effectiveFlash}
            onClick={handleFlashTap}
            className={`vj-btn h-11 rounded-lg text-[13px] font-semibold ${
              effectiveFlash
                ? 'border border-white bg-white text-black'
                : 'vj-btn-secondary text-vj-secondary-text hover:border-vj-secondary'
            }`}
          >
            <Zap className="h-4 w-4" />
            <span>Flash</span>
          </button>

          <button
            type="button"
            aria-pressed={effectiveMute}
            onClick={handleToggleMute}
            className={`vj-btn h-11 rounded-lg text-[13px] font-semibold ${
              effectiveMute
                ? 'border border-vj-secondary bg-vj-secondary-soft text-vj-secondary-text'
                : 'vj-btn-secondary text-vj-text-secondary hover:border-vj-primary hover:text-vj-text'
            }`}
          >
            {effectiveMute ? (
              <VolumeX className="h-4 w-4" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
            <span>{effectiveMute ? 'Muted' : 'Audio'}</span>
          </button>
        </div>
      </section>

      {/* Scrollable Active Section */}
      <main className="flex-1 overflow-y-auto px-3.5 py-3">
        {notice && (
          <div className="mb-3 rounded-lg border border-vj-primary-border bg-vj-primary-soft px-3 py-2 text-[12px] text-vj-primary-text">
            {notice}
          </div>
        )}

        {/* OUTPUT CONTROLS (Mirrors user screenshot) */}
        {tab === 'output' && (
          <div className="rounded-lg border border-vj-border bg-vj-surface p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-vj-text">Output Controls</h2>
              <span className={`text-[12px] font-medium ${statusColorClass}`}>
                {outputStatusText}
              </span>
            </div>

            {/* Target / Status Row */}
            {isRemote ? (
              <div className="flex h-11 items-center justify-between rounded-lg border border-vj-border bg-vj-canvas px-3">
                <div className="flex items-center gap-2 min-w-0">
                  {connStatus === 'connected' ? (
                    <Wifi className="h-4 w-4 shrink-0 text-vj-primary" />
                  ) : (
                    <WifiOff className="h-4 w-4 shrink-0 text-vj-text-faint" />
                  )}
                  <span className="truncate font-mono text-[12px] text-vj-text-secondary">
                    {connStatus === 'connected'
                      ? `${remoteHost}:${remotePort}`
                      : 'Not connected'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    connStatus === 'connected' ? disconnectRemote() : setTab('connect')
                  }
                  className="text-[11px] font-semibold text-vj-primary-text cursor-pointer"
                >
                  {connStatus === 'connected' ? 'Disconnect' : 'Connect'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleFullscreenPreview}
                className="flex h-11 w-full items-center justify-between rounded-lg border border-vj-border bg-vj-canvas px-3 text-[13px] text-vj-text cursor-pointer active:bg-vj-surface-elevated"
              >
                <span className="flex items-center gap-2">
                  <Monitor className="h-4 w-4 text-vj-primary" />
                  <span>Phone Display ({effectiveWidth}×{effectiveHeight})</span>
                </span>
                <Maximize2 className="h-3.5 w-3.5 text-vj-text-muted" />
              </button>
            )}

            {/* Transition Duration + Single/Multi */}
            <div className="grid grid-cols-2 gap-2.5">
              <select
                aria-label="Transition duration"
                value={effectiveTransitionMs}
                onChange={(e) => handleTransitionMs(Number(e.target.value))}
                className="vj-select h-11 text-[13px]"
              >
                {TRANSITION_MS_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                aria-pressed={effectiveParallel}
                onClick={handleToggleParallel}
                className={`vj-btn h-11 w-full rounded-lg text-[13px] font-medium ${
                  effectiveParallel
                    ? 'border border-vj-primary bg-vj-primary-soft text-vj-text'
                    : 'vj-btn-secondary text-vj-text-secondary'
                }`}
              >
                <Layers className={`h-4 w-4 shrink-0 ${effectiveParallel ? 'text-vj-primary' : ''}`} />
                <span>{effectiveParallel ? 'Multi-layer' : 'Single'}</span>
              </button>
            </div>

            {/* Transition Type */}
            <select
              aria-label="Transition type"
              value={effectiveTransitionType}
              onChange={(e) => handleTransitionType(e.target.value as TransitionType)}
              className="vj-select h-11 text-[13px]"
            >
              {TRANSITION_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>

            {/* Tap BPM + Audio React */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleTapBpm}
                className="vj-btn vj-btn-secondary h-11 w-full rounded-lg font-mono text-[13px] tabular-nums hover:border-vj-secondary"
              >
                {effectiveBpm > 0 ? `${effectiveBpm} BPM` : 'Tap BPM'}
              </button>

              <button
                type="button"
                aria-pressed={effectiveAudioReact}
                onClick={handleToggleAudioReact}
                className={`vj-btn h-11 w-full rounded-lg text-[13px] font-semibold ${
                  effectiveAudioReact
                    ? 'border border-vj-primary bg-vj-primary-soft text-vj-primary-text'
                    : 'vj-btn-secondary text-vj-text-secondary'
                }`}
              >
                <Activity className="h-4 w-4 shrink-0" />
                <span>Audio React</span>
              </button>
            </div>

            {/* Master Opacity */}
            <div className="pt-1">
              <div className="mb-2 flex items-center justify-between text-[13px]">
                <span className="text-vj-text-secondary">Master opacity</span>
                <span className="font-mono tabular-nums text-vj-text">{effectiveOpacity}%</span>
              </div>
              <input
                type="range"
                aria-label="Master opacity"
                min={0}
                max={100}
                value={effectiveOpacity}
                onChange={(e) => handleMasterOpacity(Number(e.target.value))}
                className="vj-slider h-1.5"
              />
            </div>

            {/* Master Volume */}
            <div className="pt-1">
              <div className="mb-2 flex items-center justify-between text-[13px]">
                <span className="text-vj-text-secondary">Master volume</span>
                <span className="font-mono tabular-nums text-vj-text">
                  {effectiveMute ? 'Muted' : `${effectiveVolume}%`}
                </span>
              </div>
              <input
                type="range"
                aria-label="Master volume"
                min={0}
                max={100}
                value={effectiveVolume}
                onChange={(e) => handleMasterVolume(Number(e.target.value))}
                className="vj-slider h-1.5"
              />
            </div>
          </div>
        )}

        {/* LAYERS TAB */}
        {tab === 'layers' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-vj-text">
                Active Layers ({layersList.length})
              </h2>
              {layersList.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (isRemote) {
                      sendRemote({ type: 'STOP_ALL_LAYERS' });
                    } else {
                      engine.stopAll();
                    }
                  }}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-vj-danger-border bg-vj-danger-soft px-2.5 text-[11px] font-semibold text-vj-danger-text cursor-pointer"
                >
                  <OctagonX className="h-3.5 w-3.5" />
                  <span>Stop All</span>
                </button>
              )}
            </div>

            {layersList.length === 0 ? (
              <div className="rounded-lg border border-vj-border bg-vj-surface p-6 text-center">
                <Layers className="mx-auto mb-2 h-6 w-6 text-vj-text-faint" />
                <p className="text-[13px] font-medium text-vj-text-secondary">No active layers</p>
                <p className="mt-1 text-[11px] text-vj-text-muted">
                  {isRemote
                    ? 'Trigger a clip from the Decks tab to send it to Desktop.'
                    : 'Import media or add a visualizer / text layer from the Media tab.'}
                </p>
              </div>
            ) : (
              layersList.map((layer) => (
                <div
                  key={layer.id}
                  className="rounded-lg border border-vj-border bg-vj-surface p-3 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-vj-text">
                        {layer.name}
                      </div>
                      <div className="font-mono text-[10px] uppercase text-vj-text-muted">
                        {layer.mediaType} · {layer.blendMode}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={layer.enabled ? 'Hide layer' : 'Show layer'}
                        onClick={() => {
                          if (isRemote) {
                            sendRemote({
                              type: 'TOGGLE_LAYER',
                              layerId: layer.id,
                              enabled: !layer.enabled,
                            });
                          } else {
                            engine.updateLayer(layer.id, { enabled: !layer.enabled });
                          }
                        }}
                        className={`flex h-9 w-9 items-center justify-center rounded-lg border cursor-pointer ${
                          layer.enabled
                            ? 'border-vj-primary-border bg-vj-primary-soft text-vj-primary-text'
                            : 'border-vj-border bg-vj-canvas text-vj-text-faint'
                        }`}
                      >
                        {layer.enabled ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                      </button>

                      <button
                        type="button"
                        aria-label="Remove layer"
                        onClick={() => {
                          if (isRemote) {
                            sendRemote({ type: 'REMOVE_LAYER', layerId: layer.id });
                          } else {
                            engine.stopLayer(layer.id);
                          }
                        }}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-vj-border bg-vj-canvas text-vj-text-muted cursor-pointer hover:text-vj-danger-text"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 items-center">
                    <select
                      aria-label={`Blend mode for ${layer.name}`}
                      value={layer.blendMode}
                      onChange={(e) => {
                        const blendMode = e.target.value as BlendMode;
                        if (isRemote) {
                          sendRemote({ type: 'SET_LAYER_BLEND', layerId: layer.id, blendMode });
                        } else {
                          engine.updateLayer(layer.id, { blendMode });
                        }
                      }}
                      className="vj-select h-9 text-[12px]"
                    >
                      {BLEND_MODES.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>

                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px] text-vj-text-muted">
                        <span>Opacity</span>
                        <span className="font-mono tabular-nums text-vj-text">
                          {layer.opacity}%
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={`Opacity for ${layer.name}`}
                        min={0}
                        max={100}
                        value={layer.opacity}
                        onChange={(e) => {
                          const opacity = Number(e.target.value);
                          if (isRemote) {
                            sendRemote({
                              type: 'SET_LAYER_OPACITY',
                              layerId: layer.id,
                              opacity,
                            });
                          } else {
                            engine.updateLayer(layer.id, { opacity });
                          }
                        }}
                        className="vj-slider h-1.5"
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* DECKS TAB */}
        {tab === 'decks' && (
          <div className="space-y-3">
            {isRemote ? (
              <>
                {remoteDecks.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {remoteDecks.map((deck) => {
                      const active = activeRemoteDeck?.id === deck.id;
                      return (
                        <button
                          key={deck.id}
                          type="button"
                          onClick={() => setActiveRemoteDeckId(deck.id)}
                          className={`h-9 shrink-0 rounded-lg border px-3 text-[12px] font-medium cursor-pointer ${
                            active
                              ? 'border-vj-primary bg-vj-primary-soft text-vj-primary-text'
                              : 'border-vj-border bg-vj-surface text-vj-text-secondary'
                          }`}
                        >
                          {deck.name}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!activeRemoteDeck || activeRemoteDeck.clips.length === 0 ? (
                  <div className="rounded-lg border border-vj-border bg-vj-surface p-6 text-center">
                    <LayoutGrid className="mx-auto mb-2 h-6 w-6 text-vj-text-faint" />
                    <p className="text-[13px] font-medium text-vj-text-secondary">
                      {connStatus === 'connected'
                        ? 'No clips on this desktop deck'
                        : 'Connect to Desktop to load decks'}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {activeRemoteDeck.clips.map((clip) => (
                      <button
                        key={clip.id}
                        type="button"
                        onClick={() =>
                          sendRemote({
                            type: 'TRIGGER_CLIP',
                            deckId: activeRemoteDeck.id,
                            clipId: clip.id,
                          })
                        }
                        className={`relative flex aspect-video flex-col justify-end overflow-hidden rounded-lg border text-left transition-transform cursor-pointer active:scale-[0.98] ${
                          clip.active
                            ? 'border-vj-primary ring-1 ring-vj-primary'
                            : 'border-vj-border bg-vj-surface'
                        }`}
                      >
                        {clip.thumbnail && isValidRemotePreviewDataUrl(clip.thumbnail) ? (
                          <img
                            src={clip.thumbnail}
                            alt={clip.name}
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : (
                          <div className="absolute inset-0 flex items-center justify-center bg-vj-canvas">
                            {clip.mediaType === 'image' ? (
                              <ImageIcon className="h-5 w-5 text-vj-text-faint" />
                            ) : (
                              <Film className="h-5 w-5 text-vj-text-faint" />
                            )}
                          </div>
                        )}
                        <div className="relative bg-gradient-to-t from-black/90 via-black/50 to-transparent px-2 py-1.5">
                          <div className="truncate text-[11px] font-medium text-white">
                            {clip.name}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : localClips.length === 0 ? (
              <div className="rounded-lg border border-vj-border bg-vj-surface p-6 text-center space-y-3">
                <FolderPlus className="mx-auto h-7 w-7 text-vj-primary" />
                <div>
                  <p className="text-[13px] font-semibold text-vj-text">Your mobile deck is empty</p>
                  <p className="mt-1 text-[11px] text-vj-text-muted">
                    Import video loops or images from your phone to trigger them live.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="vj-btn vj-btn-primary h-10 px-4"
                >
                  <Upload className="h-4 w-4" />
                  <span>Import Media</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {localClips.map((clip) => {
                  const isActive = localLayers.some((l) => l.clipId === clip.id && l.enabled);
                  const url = clipUrls[clip.id] || '';
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      onClick={() => {
                        if (url) {
                          engine.triggerClip(clip, url, parallel);
                          showNotice(`Playing ${clip.name}`);
                        }
                      }}
                      className={`relative flex aspect-video flex-col justify-end overflow-hidden rounded-lg border text-left transition-transform cursor-pointer active:scale-[0.98] ${
                        isActive
                          ? 'border-vj-primary ring-1 ring-vj-primary'
                          : 'border-vj-border bg-vj-surface'
                      }`}
                    >
                      <div className="absolute inset-0 flex items-center justify-center bg-vj-canvas">
                        {clip.mediaType === 'image' && url ? (
                          <img src={url} alt={clip.name} className="h-full w-full object-cover" />
                        ) : (
                          <Film className="h-6 w-6 text-vj-text-faint" />
                        )}
                      </div>
                      <div className="relative bg-gradient-to-t from-black/90 via-black/45 to-transparent px-2 py-1.5">
                        <div className="truncate text-[11px] font-medium text-white">
                          {clip.name}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* MEDIA TAB */}
        {tab === 'media' && (
          <div className="space-y-3">
            {isRemote ? (
              <div className="rounded-lg border border-vj-border bg-vj-surface p-5 text-center space-y-2">
                <Monitor className="mx-auto h-6 w-6 text-vj-primary" />
                <p className="text-[13px] font-medium text-vj-text">Remote Mode Active</p>
                <p className="text-[11px] text-vj-text-muted">
                  Import media on VJexa Desktop, or switch to Local mode above to play files directly from this phone.
                </p>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-vj-primary-border bg-vj-primary-soft text-[13px] font-semibold text-vj-primary-text cursor-pointer"
                >
                  <Upload className="h-4 w-4" />
                  <span>Import Video / Image from Phone</span>
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleAddCamera}
                    className="flex h-14 flex-col items-center justify-center gap-1 rounded-lg border border-vj-border bg-vj-surface text-[12px] font-medium text-vj-text cursor-pointer active:bg-vj-surface-elevated"
                  >
                    <Camera className="h-4 w-4 text-vj-primary" />
                    <span>Live Camera</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleAddVisualizer}
                    className="flex h-14 flex-col items-center justify-center gap-1 rounded-lg border border-vj-border bg-vj-surface text-[12px] font-medium text-vj-text cursor-pointer active:bg-vj-surface-elevated"
                  >
                    <Music className="h-4 w-4 text-vj-secondary" />
                    <span>Audio Visualizer</span>
                  </button>
                </div>

                <div className="rounded-lg border border-vj-border bg-vj-surface p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-vj-text">
                    <Type className="h-4 w-4 text-vj-primary" />
                    <span>Text Overlay</span>
                  </div>
                  <input
                    type="text"
                    value={textDraft}
                    onChange={(e) => setTextDraft(e.target.value)}
                    placeholder="Artist name or event title"
                    className="vj-input h-10 text-[13px]"
                  />
                  <button
                    type="button"
                    onClick={handleAddText}
                    className="vj-btn vj-btn-secondary h-10 w-full"
                  >
                    Add Text Layer
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* CONNECT TAB (QR Code + PIN primary, Manual IP collapsible) */}
        {tab === 'connect' && (
          <div className="space-y-3">
            <div className="rounded-lg border border-vj-border bg-vj-surface p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {connStatus === 'connected' ? (
                    <Wifi className="h-4 w-4 text-vj-success-text" />
                  ) : (
                    <WifiOff className="h-4 w-4 text-vj-text-muted" />
                  )}
                  <h2 className="text-[14px] font-semibold text-vj-text">Connect to Desktop</h2>
                </div>
                <span
                  className={`font-mono text-[11px] uppercase ${
                    connStatus === 'connected'
                      ? 'text-vj-success-text'
                      : connStatus === 'connecting'
                        ? 'text-vj-secondary-text'
                        : connStatus === 'auth-error' || connStatus === 'error'
                          ? 'text-vj-danger-text'
                          : 'text-vj-text-faint'
                  }`}
                >
                  {connStatusLabel}
                </span>
              </div>

              {connStatus !== 'connected' && (
                <button
                  type="button"
                  onClick={qrScanning ? stopQrScanner : startQrScanner}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-vj-primary-border bg-vj-primary-soft text-[13px] font-semibold text-vj-primary-text cursor-pointer active:opacity-90"
                >
                  <QrCode className="h-4.5 w-4.5" />
                  <span>{qrScanning ? 'Scanning QR Code…' : 'Scan Desktop QR Code'}</span>
                </button>
              )}

              {qrError && (
                <div className="rounded-lg border border-vj-danger-border bg-vj-danger-soft px-3 py-2 text-[11px] text-vj-danger-text">
                  {qrError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-[11px] text-vj-text-secondary">
                  6-Digit PIN
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={8}
                  value={remotePin}
                  onChange={(e) => setRemotePin(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="482913"
                  className="vj-input h-11 font-mono text-[16px] tracking-[0.25em] text-center"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowManualConnect((v) => !v)}
                className="text-[11px] font-medium text-vj-text-muted underline-offset-2 hover:text-vj-text cursor-pointer"
              >
                {showManualConnect ? 'Hide manual IP / link' : 'Use manual IP / link instead'}
              </button>

              {showManualConnect && (
                <div className="space-y-2.5 rounded-lg border border-vj-border bg-vj-canvas p-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-vj-text-secondary">
                      Quick Link (copy from Desktop)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={remoteLinkInput}
                        onChange={(e) => setRemoteLinkInput(e.target.value)}
                        placeholder="Paste link from VJexa Desktop"
                        className="vj-input h-9 flex-1 font-mono text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={handleApplyLinkString}
                        className="vj-btn vj-btn-secondary h-9 px-3"
                      >
                        Use
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="mb-1 block text-[11px] text-vj-text-secondary">
                        Desktop IP
                      </label>
                      <input
                        type="text"
                        value={remoteHost}
                        onChange={(e) => setRemoteHost(e.target.value)}
                        placeholder="192.168.1.15"
                        className="vj-input h-9 font-mono text-[12px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-vj-text-secondary">Port</label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={remotePort}
                        onChange={(e) => setRemotePort(Number(e.target.value) || REMOTE_DEFAULT_PORT)}
                        className="vj-input h-9 font-mono text-[12px]"
                      />
                    </div>
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-[12px] text-vj-text-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                  className="vj-check"
                />
                <span>Auto-reconnect if Wi-Fi drops</span>
              </label>

              {connError && (
                <div className="rounded-lg border border-vj-danger-border bg-vj-danger-soft px-3 py-2 text-[11px] text-vj-danger-text">
                  {connError}
                </div>
              )}

              {connStatus === 'connected' ? (
                <button
                  type="button"
                  onClick={disconnectRemote}
                  className="vj-btn vj-btn-secondary h-11 w-full text-vj-danger-text"
                >
                  <WifiOff className="h-4 w-4" />
                  <span>Disconnect</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => connectRemote()}
                  disabled={connStatus === 'connecting'}
                  className="vj-btn vj-btn-primary h-11 w-full"
                >
                  {connStatus === 'connecting' ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <Wifi className="h-4 w-4" />
                  )}
                  <span>
                    {connStatus === 'connecting' ? 'Connecting…' : 'Connect to Desktop'}
                  </span>
                </button>
              )}
            </div>

            <div className="rounded-lg border border-vj-border bg-vj-surface p-3.5 text-[11px] leading-relaxed text-vj-text-muted space-y-1.5">
              <div className="text-[12px] font-semibold text-vj-text-secondary">
                How to connect
              </div>
              <p>1. Open VJexa Desktop → Settings → Mobile Remote → Start Server.</p>
              <p>2. Tap Scan Desktop QR Code (or enter the IP and 6-digit PIN).</p>
              <p>3. Keep both devices on the same Wi-Fi network or hotspot.</p>
            </div>
          </div>
        )}
      </main>

      {/* Bottom Touch Navigation Bar */}
      <nav
        aria-label="Mobile Studio navigation"
        className="grid shrink-0 grid-cols-5 border-t border-vj-border bg-vj-surface"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {(
          [
            { id: 'output', label: 'Output', icon: Sliders },
            { id: 'layers', label: 'Layers', icon: Layers },
            { id: 'decks', label: 'Decks', icon: LayoutGrid },
            { id: 'media', label: 'Media', icon: FolderPlus },
            { id: 'connect', label: 'Remote', icon: Wifi },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex h-14 flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                active ? 'text-vj-primary-text' : 'text-vj-text-muted hover:text-vj-text'
              }`}
            >
              <Icon className="h-4.5 w-4.5" />
              <span className="text-[10px] font-medium">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Full-Screen QR Code Camera Scanner Overlay (Zero Scrollbar) */}
      {qrScanning && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Scan Desktop QR Code"
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-black"
        >
          <video
            ref={qrVideoRef}
            playsInline
            autoPlay
            muted
            className="absolute inset-0 h-full w-full object-cover"
          />

          {/* Top Bar */}
          <div
            className="relative z-10 flex items-center justify-between px-4 pb-3"
            style={{ paddingTop: 'calc(env(safe-area-inset-top) + 12px)' }}
          >
            <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/65 px-3 py-1.5 backdrop-blur-sm">
              <QrCode className="h-4 w-4 text-vj-primary" />
              <span className="text-[13px] font-semibold text-white">Scan Desktop QR Code</span>
            </div>
            <button
              type="button"
              onClick={stopQrScanner}
              aria-label="Close QR scanner"
              className="flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/70 text-white backdrop-blur-sm cursor-pointer active:scale-95"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Centered Scan Frame */}
          <div className="pointer-events-none relative z-10 flex flex-1 items-center justify-center p-6">
            <div className="h-64 w-64 max-h-[68vw] max-w-[68vw] rounded-xl border-2 border-vj-primary shadow-[0_0_0_9999px_rgba(0,0,0,0.58)]" />
          </div>

          {/* Bottom Safe-Area Hint */}
          <div
            className="relative z-10 flex flex-col items-center gap-3 px-6 pt-3 text-center"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 20px)' }}
          >
            <p className="text-[13px] font-medium text-white/95 drop-shadow">
              Point camera at the QR Code in VJexa Desktop Settings
            </p>
            <button
              type="button"
              onClick={stopQrScanner}
              className="vj-btn vj-btn-secondary h-10 px-5 border-white/20 bg-black/65 text-white backdrop-blur-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
