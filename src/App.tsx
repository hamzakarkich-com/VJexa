import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Activity,
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FilePlus2,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Monitor,
  MonitorOff,
  Music,
  OctagonX,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Settings,
  Sliders,
  Square,
  Star,
  Trash2,
  Type,
  Undo2,
  Upload,
  Video,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  AudioModConfig,
  AudioModSource,
  AutosaveRecord,
  AvailableUpdateInfo,
  BlendMode,
  Clip,
  ColorTag,
  Deck,
  GridSize,
  LayerEffects,
  LayerState,
  MediaAsset,
  MonitorInfo,
  OutputMetricsPayload,
  OutputSettings,
  ProjectData,
  ProjectTemplate,
  RecentProject,
  RemoteAnnouncement,
  RemoteConfig,
  ShortcutActionName,
  TransitionType,
  UpdatePreferences,
  UpdateStatus,
  UpdaterStatusInfo,
} from './types';
import {
  ACCEPT_MEDIA_ATTR,
  APP_DISPLAY_VERSION,
  APP_VERSION,
  BLEND_MODES,
  DEFAULT_AUDIO_MOD,
  DEFAULT_LAYER_EFFECTS,
  DEFAULT_TEXT_CONFIG,
  DEFAULT_VISUALIZER_CONFIG,
  PROJECT_TEMPLATES,
  TRANSITION_TYPES,
  assetToClip,
  clearAutosave,
  computeModePreferHw,
  createDeck,
  detectMediaType,
  downloadJsonFile,
  formatBytes,
  formatProjectDisplayName,
  formatTimeMs,
  formatTimeSec,
  getExtension,
  getFileName,
  getFolderName,
  hasActiveAudioMod,
  hasActiveColorEffects,
  hasActiveTransform,
  loadAutosave,
  loadLocalPreferences,
  loadRecentProjects,
  normalizeAudioMod,
  normalizeComputeMode,
  normalizeLayerEffects,
  normalizePermissions,
  normalizeSpeed,
  normalizeTextConfig,
  normalizeVisualizerConfig,
  parseProjectJson,
  probeAndThumbnail,
  removeRecentProject,
  resolveValidDeckId,
  sanitizeOutputSettings,
  saveAutosave,
  saveLocalPreferences,
  saveRecentProject,
  serializeProject,
  snapshotProjectState,
  stripExtension,
  uid,
} from './lib/media';
import {
  DEFAULT_OUTPUT_MAPPING,
  MAX_OUTPUT_SLICES,
  createDefaultOutputSlice,
  isIdentityOutputMapping,
  normalizeOutputMapping,
  type OutputMappingConfig,
  type OutputSliceConfig,
} from './lib/outputMapping';
import {
  eventToKeyString,
  loadShortcuts,
  normalizeKeyString,
  RESERVED_KEYS,
  resolveEventKey,
  saveShortcuts,
} from './lib/shortcuts';
import {
  executePermissionDecisionFlow,
  isOutputWindow,
  isTauriRuntime,
  nativeBroadcastRemotePreview,
  nativeBroadcastRemoteState,
  nativeCheckFilesExist,
  nativeCloseOutputWindow,
  nativeEngineControl,
  nativeEngineOpen,
  nativeGenerateThumbnail,
  nativeGetRemoteServerStatus,
  nativeGetRendererStatus,
  nativeListMonitors,
  nativeLoadPreferences,
  nativeLoadProjectFile,
  nativeOpenOutputWindow,
  nativePickMediaFiles,
  nativePickMediaFolder,
  nativePickOpenProjectPath,
  nativePickSaveProjectPath,
  nativeProbeMedia,
  nativeRendererCloseOutput,
  nativeExpandMediaPaths,
  nativeRendererOpenOutput,
  nativeRendererSetBlackout,
  nativeRendererSetEffects,
  nativeRendererSetFit,
  nativeRendererSetFlash,
  nativeAudioControl,
  nativeAudioOpen,
  nativeAudioStop,
  nativeAudioVisualizerFrame,
  nativeRendererSetOutputMapping,
  nativeRendererSyncClock,
  nativeRendererSyncTextLayers,
  nativeRendererSyncVisualizers,
  nativeResolveMediaPermissionRequest,
  nativeSavePreferences,
  nativeSaveProjectFile,
  nativeScanMediaFolder,
  nativeSetComputeMode,
  nativeSetMediaPermissionPolicy,
  nativeSetPreferredMediaBackend,
  nativeStopMultiLayers,
  nativeSyncMultiLayers,
  resolveLocalMediaUrl,
  subscribeMediaPermissionRequests,
  subscribeNativeFileDrop,
  subscribeRemoteCommands,
  subscribeSceneSync,
} from './lib/tauriBridge';
import {
  REMOTE_PROTOCOL_VERSION,
  sanitizeRemoteCommand,
  type RemoteStateSnapshot,
} from './lib/remoteProtocol';
import {
  D3d11IpcQueue,
  VISUALIZER_SYNC_INTERVAL_LOW_END_MS,
  VISUALIZER_SYNC_INTERVAL_MS,
  buildD3d11EffectsPayload,
  buildNativeMultiLayerState,
  buildNativeTextPayloads,
  buildNativeTextSyncSignature,
  buildNativeVisualizerPayloads,
  classifyD3d11HealthStatus,
  computeEffectiveFade,
  createD3d11SyncCache,
  effectsEqual,
  hasVisibleTextLayer,
  planD3d11Sync,
  shouldSendVisualizerSync,
  shouldUseNativeMultiLayer,
  type D3d11SyncCache,
} from './lib/d3d11Sync';
import {
  createNativeAudioSyncState,
  planNativeAudioSync,
  type NativeAudioSyncState,
} from './lib/nativeAudioSync';
import {
  hasNonNativeD3d11ImageLayer,
  hasVisibleAudioLayer,
  isNativeD3d11StaticImageLayer,
} from './lib/imageOutput';
import { resolvePerformanceProfile, resolvePreviewConfig } from './lib/performance';
import { PlaybackEngine } from './engine/PlaybackEngine';
import { SceneCanvas } from './components/SceneCanvas';
import { DeckClipCard, MediaLibraryRow } from './components/StudioListItems';
import { RemoteOutputWindow } from './components/RemoteOutputWindow';
import { SettingsDialog } from './components/SettingsDialog';
import {
  ContextMenu,
  DeckTabContextMenu,
  GlobalTextContextMenuHost,
  MediaItemContextMenu,
  WorkspaceContextMenu,
} from './components/ContextMenu';
import { ConfirmDialog, TemplatesDialog, TextInputDialog } from './components/Dialogs';
import { AnnouncementBar } from './components/UpdateCenter';
import {
  CameraLayerDialog,
  MidiDialog,
  TextInspectorControls,
  VisualizerInspectorControls,
} from './components/StudioPanels';
import {
  PermissionDialog,
  evaluateStoredPermission,
  formatMediaAccessError,
  resolvePermissionAction,
  type MediaPermissionKind,
} from './components/PermissionDialog';
import {
  AudioInputDialog,
  type AudioInputDialogSelection,
} from './components/AudioInputDialog';
import {
  AudioReactiveEngine,
  DEFAULT_AUDIO_INPUT_DEVICE_ID,
  TapBpmTracker,
  buildVisualizerSyncFrame,
  describeAudioInputError,
  normalizeAudioSensitivity,
} from './lib/audioReactive';
import {
  MIDI_TARGETS,
  MidiController,
  type MidiActionTarget,
  type MidiInputInfo,
  type MidiMapping,
  loadMidiMappings,
  saveMidiMappings,
} from './lib/midi';
import {
  DEFAULT_MAX_ZIP_BYTES,
  createZipBlob,
  preflightZipExport,
  sanitizeArchiveFilename,
  triggerBlobDownload,
} from './lib/zipExport';
import { OutputTransitionController } from './lib/outputController';
import {
  dismissAnnouncementId,
  filterActiveAnnouncements,
  loadCachedRemoteConfig,
  loadDismissedAnnouncements,
} from './lib/remoteConfig';
import {
  AUTO_CHECK_INTERVAL_MS,
  checkForUpdates,
  downloadAndInstallUpdate,
  getNativeUpdaterStatus,
  loadUpdatePreferences,
  saveUpdatePreferences,
  snoozeUpdateVersion,
  type DownloadProgress,
} from './lib/updater';
import type { Update as TauriUpdate } from '@tauri-apps/plugin-updater';

const TRANSITIONS = [
  { label: 'Cut', ms: 0 },
  { label: 'Fade 0.25 s', ms: 250 },
  { label: 'Fade 0.5 s', ms: 500 },
  { label: 'Fade 1.0 s', ms: 1000 },
  { label: 'Fade 2.0 s', ms: 2000 },
  { label: 'Fade 3.0 s', ms: 3000 },
];

const GRID_COLUMNS: Record<GridSize, string> = {
  compact: 'grid-cols-[repeat(auto-fill,minmax(152px,1fr))]',
  normal: 'grid-cols-[repeat(auto-fill,minmax(184px,1fr))]',
  large: 'grid-cols-[repeat(auto-fill,minmax(236px,1fr))]',
};

type PendingDialog =
  | {
      kind: 'confirm';
      title: string;
      message: string;
      confirmLabel?: string;
      cancelLabel?: string;
      danger?: boolean;
      onConfirm: () => void;
    }
  | {
      kind: 'input';
      title: string;
      label: string;
      initialValue: string;
      onConfirm: (value: string) => void;
    }
  | {
      kind: 'notice';
      title: string;
      message: string;
      relinkPath?: string;
    }
  | null;

interface ContextMenuState {
  x: number;
  y: number;
  clip: Clip;
  deckId: string;
}

function VJexaStudio() {
  const engineRef = useRef<PlaybackEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new PlaybackEngine();
  }
  const engine = engineRef.current;

  const initialDeck = useMemo(() => createDeck('Deck 1'), []);
  const initialSettings = useMemo(() => loadLocalPreferences(), []);

  const [projectName, setProjectName] = useState('Untitled Show.json');
  const [projectPath, setProjectPath] = useState<string | undefined>(undefined);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [decks, setDecks] = useState<Deck[]>([initialDeck]);
  const [activeDeckId, setActiveDeckId] = useState(initialDeck.id);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LayerState[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);

  const [settings, setSettings] = useState<OutputSettings>(initialSettings);
  const [shortcuts, setShortcuts] = useState<Record<ShortcutActionName, string>>(() =>
    loadShortcuts()
  );
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>(() => loadRecentProjects());
  const [recoveryCandidate, setRecoveryCandidate] = useState<AutosaveRecord | null>(() =>
    loadAutosave()
  );
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [parallel, setParallel] = useState(false);
  const [fadeMs, setFadeMs] = useState<number>(initialSettings.defaultTransitionMs);
  const [transitionType, setTransitionType] = useState<TransitionType>('crossfade');
  const [blackout, setBlackout] = useState(false);
  const [flashActive, setFlashActive] = useState(false);
  const [masterOpacity, setMasterOpacity] = useState(100);
  const [masterVolume, setMasterVolume] = useState(100);
  const [masterMute, setMasterMute] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [nativeOutputActive, setNativeOutputActive] = useState(false);
  const [d3d11OutputActive, setD3d11OutputActive] = useState(false);
  const [d3d11VisualizerReady, setD3d11VisualizerReady] = useState(false);
  const [d3d11TextReady, setD3d11TextReady] = useState(false);

  // Audio-reactive, BPM, MIDI & overlay tool states
  const [bpm, setBpm] = useState(0);
  const [audioReactOn, setAudioReactOn] = useState(false);
  const [audioEnergy, setAudioEnergy] = useState(0);
  const [activeAudioLabel, setActiveAudioLabel] = useState<string | null>(null);
  const [audioInputPrompt, setAudioInputPrompt] = useState<{
    warningMessage: string | null;
  } | null>(null);
  const [showTransform, setShowTransform] = useState(false);
  const [showEffects, setShowEffects] = useState(false);
  const [showAudioMod, setShowAudioMod] = useState(false);
  const [showOutputMapping, setShowOutputMapping] = useState(false);
  const [showTextSettings, setShowTextSettings] = useState(true);
  const [showVisualizerSettings, setShowVisualizerSettings] = useState(true);
  const [cameraDialogOpen, setCameraDialogOpen] = useState(false);
  const [pendingPermission, setPendingPermission] = useState<{
    kind: MediaPermissionKind;
    resolve: (allowed: boolean) => void;
    nativeRequestId?: number;
  } | null>(null);
  const [midiDialogOpen, setMidiDialogOpen] = useState(false);
  const [midiConnected, setMidiConnected] = useState(false);
  const [midiInputs, setMidiInputs] = useState<MidiInputInfo[]>([]);
  const [midiMappings, setMidiMappings] = useState<MidiMapping[]>(() => loadMidiMappings());
  const [midiLearningTarget, setMidiLearningTarget] = useState<MidiActionTarget | null>(null);
  const [midiError, setMidiError] = useState<string | null>(null);

  // Undo / Redo history for deck & clip edits
  const [undoStack, setUndoStack] = useState<Deck[][]>([]);
  const [redoStack, setRedoStack] = useState<Deck[][]>([]);
  const skipHistoryRef = useRef(false);
  const prevDecksSnapshotRef = useRef<Deck[] | null>(null);

  // Filters & navigation
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'all' | 'video' | 'image' | 'audio'>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('__ALL__');
  const [cleanSnapshot, setCleanSnapshot] = useState(() =>
    snapshotProjectState([], [initialDeck], initialSettings, {
      parallel: false,
      masterOpacity: 100,
      masterVolume: 100,
      masterMute: false,
      fadeMs: initialSettings.defaultTransitionMs,
    })
  );

  // UI state
  const [statusMsg, setStatusMsg] = useState('Ready');
  const [pendingImports, setPendingImports] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'output' | 'shortcuts' | 'preferences' | 'engine' | 'updates'>('output');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [workspaceContextMenu, setWorkspaceContextMenu] = useState<{ x: number; y: number } | null>(
    null
  );
  const [mediaContextMenu, setMediaContextMenu] = useState<{
    x: number;
    y: number;
    asset: MediaAsset;
  } | null>(null);
  const [deckContextMenu, setDeckContextMenu] = useState<{
    x: number;
    y: number;
    deck: Deck;
  } | null>(null);
  const [dialog, setDialog] = useState<PendingDialog>(null);
  const [internalDrag, setInternalDrag] = useState<{
    kind: 'asset' | 'clip';
    id: string;
    label: string;
    x: number;
    y: number;
    overDeck: boolean;
    overClipId: string | null;
  } | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [seekDraftMs, setSeekDraftMs] = useState<number | null>(null);
  const [showLibrary, setShowLibrary] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 768
  );
  const [showInspector, setShowInspector] = useState(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 768
  );

  // Update & remote announcement state
  const [updatePrefs, setUpdatePrefs] = useState<UpdatePreferences>(() => loadUpdatePreferences());
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>('idle');
  const [updateMessage, setUpdateMessage] = useState<string>('');
  const [availableUpdate, setAvailableUpdate] = useState<AvailableUpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<DownloadProgress | null>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatusInfo | null>(null);
  const [remoteConfig, setRemoteConfig] = useState<RemoteConfig | null>(() => loadCachedRemoteConfig());
  const [dismissedAnnouncementIds, setDismissedAnnouncementIds] = useState<string[]>(() =>
    loadDismissedAnnouncements()
  );

  // Refs
  const rawUpdateRef = useRef<TauriUpdate | null>(null);
  const updatingRef = useRef(false);
  const outputControllerRef = useRef<OutputTransitionController>(new OutputTransitionController());
  const outputOpenRef = useRef(false);
  const nativeOutputActiveRef = useRef(false);
  const d3d11OutputActiveRef = useRef(false);
  const d3d11VisualizerReadyRef = useRef(false);
  const d3d11VisualizerLastSentAtRef = useRef(0);
  const d3d11VisualizerHadLayersRef = useRef(false);
  const d3d11VisualizerInFlightRef = useRef(false);
  const d3d11TextReadyRef = useRef(false);
  const d3d11TextErrorRef = useRef<string | null>(null);
  const d3d11TextSigRef = useRef('');
  const d3d11TextHadLayersRef = useRef(false);
  const blackoutRef = useRef(blackout);
  blackoutRef.current = blackout;
  const masterOpacityRef = useRef(masterOpacity);
  masterOpacityRef.current = masterOpacity;
  const transitionTypeRef = useRef(transitionType);
  transitionTypeRef.current = transitionType;
  const nativeAudioSyncRef = useRef<NativeAudioSyncState>(createNativeAudioSyncState());
  const nativeAudioBusyRef = useRef(false);
  const nativeAudioPendingRef = useRef(false);
  const [nativeAudioTick, setNativeAudioTick] = useState(0);
  const outputMetricsRef = useRef<OutputMetricsPayload | null>(null);
  const d3d11ImageFallbackRef = useRef(false);
  const settingsRef = useRef<OutputSettings>(initialSettings);
  settingsRef.current = settings;
  const pendingPermissionRef = useRef<{
    kind: MediaPermissionKind;
    resolve: (allowed: boolean) => void;
    nativeRequestId?: number;
  } | null>(null);
  const pendingAudioInputRef = useRef<{
    resolve: (started: boolean) => void;
  } | null>(null);
  const d3d11SyncCacheRef = useRef<D3d11SyncCache>(createD3d11SyncCache());
  const d3d11IpcQueueRef = useRef<D3d11IpcQueue>(new D3d11IpcQueue());
  const d3d11MultiLayerSigRef = useRef<string>('');
  const exportInProgressRef = useRef(false);
  const exportAbortRef = useRef<AbortController | null>(null);
  const loadTokenRef = useRef(0);
  const monitorsRef = useRef<MonitorInfo[]>([]);
  const layersRef = useRef<LayerState[]>([]);
  const mediaUrlMapRef = useRef<Map<string, string>>(new Map());
  const hiddenHostRef = useRef<HTMLDivElement | null>(null);
  const outputOverlayRef = useRef<HTMLDivElement | null>(null);
  const importFilesRef = useRef<HTMLInputElement | null>(null);
  const importFolderRef = useRef<HTMLInputElement | null>(null);
  const openProjectRef = useRef<HTMLInputElement | null>(null);
  const relinkFileRef = useRef<HTMLInputElement | null>(null);
  const relinkTargetPathRef = useRef<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const tapBpmRef = useRef<TapBpmTracker>(new TapBpmTracker());
  const audioReactRef = useRef<AudioReactiveEngine>(new AudioReactiveEngine());
  const midiRef = useRef<MidiController>(new MidiController());

  useEffect(() => {
    nativeOutputActiveRef.current = nativeOutputActive;
  }, [nativeOutputActive]);

  useEffect(() => {
    d3d11OutputActiveRef.current = d3d11OutputActive;
  }, [d3d11OutputActive]);

  useEffect(() => {
    d3d11VisualizerReadyRef.current = d3d11VisualizerReady;
  }, [d3d11VisualizerReady]);

  useEffect(() => {
    d3d11TextReadyRef.current = d3d11TextReady;
  }, [d3d11TextReady]);

  useEffect(() => {
    outputOpenRef.current = outputOpen;
  }, [outputOpen]);

  useEffect(() => {
    monitorsRef.current = monitors;
  }, [monitors]);

  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);

  const revokeAllBlobUrls = useCallback(() => {
    mediaUrlMapRef.current.forEach((u) => {
      if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    });
    mediaUrlMapRef.current.clear();
  }, []);

  const showStatus = useCallback((msg: string, durationMs = 4500) => {
    setStatusMsg(msg);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    if (durationMs > 0) {
      statusTimerRef.current = window.setTimeout(() => {
        setStatusMsg('Ready');
        statusTimerRef.current = null;
      }, durationMs);
    }
  }, []);

  // Track deck/clip edits cleanly for Undo / Redo (max 30 states)
  useEffect(() => {
    if (prevDecksSnapshotRef.current === null) {
      prevDecksSnapshotRef.current = decks;
      return;
    }
    if (skipHistoryRef.current) {
      skipHistoryRef.current = false;
      prevDecksSnapshotRef.current = decks;
      return;
    }
    const prev = prevDecksSnapshotRef.current;
    prevDecksSnapshotRef.current = decks;
    setUndoStack((s) => [...s.slice(-29), prev]);
    setRedoStack([]);
  }, [decks]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const target = undoStack[undoStack.length - 1];
    skipHistoryRef.current = true;
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-29), decks]);
    setDecks(target);
    setActiveDeckId((cur) => resolveValidDeckId(target, cur));
    showStatus('Undid last deck edit', 2200);
  }, [undoStack, decks, showStatus]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const target = redoStack[redoStack.length - 1];
    skipHistoryRef.current = true;
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-29), decks]);
    setDecks(target);
    setActiveDeckId((cur) => resolveValidDeckId(target, cur));
    showStatus('Redid deck edit', 2200);
  }, [redoStack, decks, showStatus]);

  // Resolve any pending custom permission dialog request on unmount
  useEffect(() => {
    return () => {
      if (pendingPermissionRef.current) {
        const pending = pendingPermissionRef.current;
        pendingPermissionRef.current = null;
        if (pending.nativeRequestId !== undefined) {
          void nativeResolveMediaPermissionRequest(pending.nativeRequestId, false, false);
        }
        pending.resolve(false);
      }
    };
  }, []);

  const requestMediaPermission = useCallback(
    async (kind: MediaPermissionKind): Promise<boolean> => {
      const currentPerms = normalizePermissions(settingsRef.current.permissions);
      const decision = evaluateStoredPermission(currentPerms[kind]);
      if (decision === 'allow') {
        await nativeSetMediaPermissionPolicy(kind, 'allow');
        return true;
      }
      if (decision === 'deny') {
        await nativeSetMediaPermissionPolicy(kind, 'deny');
        showStatus(
          kind === 'mic'
            ? 'Microphone access is blocked in Settings → Preferences'
            : kind === 'midi'
              ? 'MIDI controller access is blocked in Settings → Preferences'
              : 'Camera access is blocked in Settings → Preferences',
          5000
        );
        return false;
      }
      if (pendingPermissionRef.current) {
        pendingPermissionRef.current.resolve(false);
        pendingPermissionRef.current = null;
      }
      return new Promise<boolean>((resolve) => {
        const entry = { kind, resolve };
        pendingPermissionRef.current = entry;
        setPendingPermission(entry);
      });
    },
    [showStatus]
  );

  const settlePermissionDialog = useCallback(
    async (decision: 'accept' | 'deny', remember: boolean) => {
      const pending = pendingPermissionRef.current;
      pendingPermissionRef.current = null;
      setPendingPermission(null);
      if (!pending) return;
      if (remember) {
        const prev = settingsRef.current;
        const perms = normalizePermissions(prev.permissions);
        const nextChoice = resolvePermissionAction(decision, true, perms[pending.kind]);
        const nextSettings: OutputSettings = sanitizeOutputSettings({
          ...prev,
          permissions: { ...perms, [pending.kind]: nextChoice },
        });
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
        saveLocalPreferences(nextSettings);
        void nativeSavePreferences(nextSettings);
      }
      await executePermissionDecisionFlow({
        kind: pending.kind,
        allow: decision === 'accept',
        remember,
        nativeRequestId: pending.nativeRequestId,
        setPolicy: nativeSetMediaPermissionPolicy,
        resolveNativeRequest: nativeResolveMediaPermissionRequest,
        onProceed: pending.resolve,
      });
    },
    []
  );

  // Audio-reactive live sampling loop (also drives mic-backed visualizer layers)
  useEffect(() => {
    const audio = audioReactRef.current;
    audio.setOnTrackEnded(() => {
      setAudioReactOn(false);
      setActiveAudioLabel(null);
      showStatus('Audio input disconnected — select a device to resume Live Mic', 4500);
    });
    if (!audioReactOn) {
      audio.stop();
      setActiveAudioLabel(null);
      engine.setAudioPulse(0);
      engine.setMicVisualizerFrame(null);
      setAudioEnergy(0);
      return;
    }
    let raf = 0;
    let active = true;
    const tick = () => {
      if (!active) return;
      const spectrum = audio.sampleSpectrum();
      setAudioEnergy(spectrum.energy);
      engine.setAudioPulse(spectrum.energy);
      engine.setMicVisualizerFrame(buildVisualizerSyncFrame(spectrum));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      active = false;
      cancelAnimationFrame(raf);
      audio.setOnTrackEnded(null);
      engine.setAudioPulse(0);
      engine.setMicVisualizerFrame(null);
    };
  }, [audioReactOn, engine, showStatus]);

  const openAudioInputPrompt = useCallback((warningMessage: string | null = null): Promise<boolean> => {
    if (pendingAudioInputRef.current) {
      pendingAudioInputRef.current.resolve(false);
      pendingAudioInputRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      pendingAudioInputRef.current = { resolve };
      setAudioInputPrompt({ warningMessage });
    });
  }, []);

  const handleAudioInputCancel = useCallback(() => {
    setAudioInputPrompt(null);
    const pending = pendingAudioInputRef.current;
    pendingAudioInputRef.current = null;
    pending?.resolve(false);
  }, []);

  const handleAudioInputConfirm = useCallback(
    async (selection: AudioInputDialogSelection) => {
      const prev = settingsRef.current;
      const nextSettings: OutputSettings = sanitizeOutputSettings({
        ...prev,
        audioInputDeviceId: selection.deviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID,
        audioInputSensitivity: normalizeAudioSensitivity(selection.sensitivity),
        askAudioDeviceOnStart: !selection.rememberChoice,
      });
      settingsRef.current = nextSettings;
      setSettings(nextSettings);
      saveLocalPreferences(nextSettings);
      void nativeSavePreferences(nextSettings);

      try {
        const res = await audioReactRef.current.start({
          deviceId: nextSettings.audioInputDeviceId,
          sensitivity: nextSettings.audioInputSensitivity,
        });
        setAudioInputPrompt(null);
        setActiveAudioLabel(res.label);
        setAudioReactOn(true);
        showStatus(
          res.usedFallback && nextSettings.audioInputDeviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID
            ? `Saved device unavailable — listening on ${res.label}`
            : `Audio-reactive listening (${res.label})`,
          3500
        );
        const pending = pendingAudioInputRef.current;
        pendingAudioInputRef.current = null;
        pending?.resolve(true);
      } catch (err) {
        setAudioInputPrompt({ warningMessage: describeAudioInputError(err) });
      }
    },
    [showStatus]
  );

  const startMicAudioReact = useCallback(async (): Promise<boolean> => {
    const allowed = await requestMediaPermission('mic');
    if (!allowed) return false;

    const currentSettings = settingsRef.current;
    const askOnStart = currentSettings.askAudioDeviceOnStart !== false;
    const savedDeviceId =
      currentSettings.audioInputDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID;
    const savedSensitivity = normalizeAudioSensitivity(
      currentSettings.audioInputSensitivity
    );

    if (askOnStart) {
      return openAudioInputPrompt(null);
    }

    try {
      const res = await audioReactRef.current.start({
        deviceId: savedDeviceId,
        sensitivity: savedSensitivity,
      });
      if (res.usedFallback && savedDeviceId !== DEFAULT_AUDIO_INPUT_DEVICE_ID) {
        audioReactRef.current.stop();
        return openAudioInputPrompt(
          'Your saved audio input device was not found or was unplugged. Choose another device to continue.'
        );
      }
      setActiveAudioLabel(res.label);
      setAudioReactOn(true);
      showStatus(`Audio-reactive listening (${res.label})`, 3000);
      return true;
    } catch (err) {
      return openAudioInputPrompt(describeAudioInputError(err));
    }
  }, [openAudioInputPrompt, requestMediaPermission, showStatus]);

  const toggleAudioReact = useCallback(async () => {
    if (audioReactOn) {
      setAudioReactOn(false);
      setActiveAudioLabel(null);
      showStatus('Audio-reactive disabled', 2000);
      return;
    }
    await startMicAudioReact();
  }, [audioReactOn, startMicAudioReact, showStatus]);

  const handleTapBpm = useCallback(() => {
    const next = tapBpmRef.current.tap();
    setBpm(next);
    if (next > 0) showStatus(`BPM: ${next}`, 2000);
  }, [showStatus]);

  const addLiveTextLayer = useCallback(() => {
    const name = 'Text Overlay';
    const config = normalizeTextConfig(DEFAULT_TEXT_CONFIG);
    const created = engine.addTextLayer(name, config);
    setSelectedLayerId(created.id);
    setShowInspector(true);
    setShowTextSettings(true);
    showStatus(`Added live text layer "${name}"`, 2200);
  }, [engine, showStatus]);

  const addLiveVisualizer = useCallback(() => {
    const name = 'Live Audio Waves';
    const config = normalizeVisualizerConfig({ ...DEFAULT_VISUALIZER_CONFIG, source: 'mic' });
    const created = engine.addVisualizerLayer(name, config);
    setSelectedLayerId(created.id);
    setShowInspector(true);
    setShowVisualizerSettings(true);
    if (!audioReactOn) {
      void startMicAudioReact().then((started) => {
        if (!started) {
          showStatus(
            `Added visualizer "${name}" — allow microphone to animate live input`,
            5000
          );
        }
      });
    } else {
      showStatus(`Added live visualizer "${name}"`, 2500);
    }
  }, [audioReactOn, engine, showStatus, startMicAudioReact]);

  // Clean up audio, MIDI, and pending native update handle on unmount
  useEffect(() => {
    const audio = audioReactRef.current;
    const midi = midiRef.current;
    return () => {
      audio.setOnTrackEnded(null);
      audio.stop();
      midi.disconnect();
      if (pendingAudioInputRef.current) {
        pendingAudioInputRef.current.resolve(false);
        pendingAudioInputRef.current = null;
      }
      if (rawUpdateRef.current) {
        void rawUpdateRef.current.close().catch(() => {});
        rawUpdateRef.current = null;
      }
    };
  }, []);

  // Wire PlaybackEngine lifecycle
  useEffect(() => {
    engine.setHostContainer(hiddenHostRef.current);
    engine.setErrorHandler((msg) => showStatus(msg, 7000));
    engine.setOutputConfig(settings.width, settings.height, settings.fitMode);
    engine.setOutputMapping(settings.outputMapping);
    engine.setPerformanceMode(settings.performanceMode ?? 'auto');
    engine.setMaxLayers(settings.maxLayers);
    engine.setFadeMs(fadeMs);
    engine.setParallel(parallel);
    engine.setMasterVolume(masterVolume);
    engine.startClock();

    const unsub = engine.subscribe(() => {
      const nextLayers = engine.getLayers();
      setLayers(nextLayers);
      setBlackout(engine.getBlackout());
      setMasterOpacity(engine.getMasterOpacity());
      setMasterVolume(engine.getMasterVolume());
      setMasterMute(engine.getMasterMute());
      setParallel(engine.getParallel());
      setSelectedLayerId((cur) => {
        if (cur && nextLayers.some((l) => l.id === cur)) return cur;
        return nextLayers.length > 0 ? nextLayers[nextLayers.length - 1].id : null;
      });
    });

    const unsubSync = subscribeSceneSync((msg) => {
      if (msg.type === 'REQUEST_SNAPSHOT') {
        engine.pushSyncSnapshot(true);
      } else if (msg.type === 'OUTPUT_METRICS' && msg.outputMetrics) {
        outputMetricsRef.current = msg.outputMetrics;
      } else if (msg.type === 'OUTPUT_CLOSED') {
        outputMetricsRef.current = null;
        const wasD3d11 = d3d11OutputActiveRef.current;
        outputControllerRef.current.clearPending();
        d3d11IpcQueueRef.current.invalidate();
        nativeOutputActiveRef.current = false;
        d3d11OutputActiveRef.current = false;
        d3d11VisualizerReadyRef.current = false;
        d3d11VisualizerHadLayersRef.current = false;
        d3d11VisualizerLastSentAtRef.current = 0;
        d3d11TextReadyRef.current = false;
        d3d11TextErrorRef.current = null;
        d3d11TextSigRef.current = '';
        d3d11TextHadLayersRef.current = false;
        d3d11ImageFallbackRef.current = false;
        d3d11SyncCacheRef.current = createD3d11SyncCache();
        d3d11MultiLayerSigRef.current = '';
        outputOpenRef.current = false;
        setNativeOutputActive(false);
        setD3d11OutputActive(false);
        setD3d11VisualizerReady(false);
        setD3d11TextReady(false);
        setOutputOpen(false);
        if (wasD3d11) {
          void d3d11IpcQueueRef.current.enqueueForce(async () => {
            await nativeRendererSyncVisualizers([]);
            await nativeRendererSyncTextLayers([]);
            await nativeStopMultiLayers();
            await nativeEngineControl({ type: 'stop' });
            await nativeSetPreferredMediaBackend('webview2-html5');
          });
        }
        showStatus('Output window closed', 2500);
      }
    });

    return () => {
      unsub();
      unsubSync();
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  // Revoke object URLs, abort pending ZIP export, and clear status timer on unmount
  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
      }
      if (d3d11OutputActiveRef.current) {
        d3d11IpcQueueRef.current.invalidate();
        void d3d11IpcQueueRef.current.enqueueForce(async () => {
          await nativeRendererCloseOutput().catch(() => {});
          await nativeStopMultiLayers();
          await nativeEngineControl({ type: 'stop' });
          await nativeSetPreferredMediaBackend('webview2-html5');
        });
      }
      revokeAllBlobUrls();
    };
  }, [revokeAllBlobUrls]);

  // Lightweight health monitor while experimental D3D11 Output is open:
  // - External window close (Alt+F4 / Task Manager): reset UI state cleanly without reopening WebView2.
  // - Fatal GPU device/swapchain loss: fall back cleanly to WebView2 Output instead of a black screen.
  useEffect(() => {
    if (!d3d11OutputActive) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (
        cancelled ||
        !d3d11OutputActiveRef.current ||
        d3d11ImageFallbackRef.current ||
        outputControllerRef.current.isBusy()
      ) {
        return;
      }
      void nativeGetRendererStatus()
        .then(async (rStatus) => {
          if (
            cancelled ||
            !d3d11OutputActiveRef.current ||
            d3d11ImageFallbackRef.current ||
            outputControllerRef.current.isBusy()
          ) {
            return;
          }
          const health = classifyD3d11HealthStatus(rStatus);
          if (health === 'healthy') {
            const nextVizReady = Boolean(rStatus?.visualizerShaderReady);
            if (nextVizReady !== d3d11VisualizerReadyRef.current) {
              d3d11VisualizerReadyRef.current = nextVizReady;
              setD3d11VisualizerReady(nextVizReady);
            }
            const nextTextReady = Boolean(rStatus?.textRasterizerReady);
            d3d11TextErrorRef.current = rStatus?.textError ?? null;
            if (nextTextReady !== d3d11TextReadyRef.current) {
              d3d11TextReadyRef.current = nextTextReady;
              setD3d11TextReady(nextTextReady);
            }
            return;
          }

          d3d11ImageFallbackRef.current = true;
          d3d11IpcQueueRef.current.invalidate();
          try {
            await d3d11IpcQueueRef.current.enqueueForce(async () => {
              await nativeRendererSyncVisualizers([]).catch(() => {});
              await nativeRendererSyncTextLayers([]).catch(() => {});
              await nativeRendererCloseOutput().catch(() => {});
              await nativeStopMultiLayers().catch(() => {});
              await nativeEngineControl({ type: 'stop' }).catch(() => {});
              await nativeSetPreferredMediaBackend('webview2-html5').catch(() => {});
            });
            d3d11SyncCacheRef.current = createD3d11SyncCache();
            d3d11MultiLayerSigRef.current = '';
            d3d11OutputActiveRef.current = false;
            d3d11VisualizerReadyRef.current = false;
            d3d11VisualizerHadLayersRef.current = false;
            d3d11VisualizerLastSentAtRef.current = 0;
            d3d11TextReadyRef.current = false;
            d3d11TextErrorRef.current = null;
            d3d11TextSigRef.current = '';
            d3d11TextHadLayersRef.current = false;
            setD3d11OutputActive(false);
            setD3d11VisualizerReady(false);
            setD3d11TextReady(false);

            if (health === 'closed-externally') {
              outputMetricsRef.current = null;
              outputControllerRef.current.clearPending();
              nativeOutputActiveRef.current = false;
              outputOpenRef.current = false;
              setNativeOutputActive(false);
              setOutputOpen(false);
              showStatus('Direct3D 11 Output closed', 2500);
              return;
            }

            const opened = await nativeOpenOutputWindow(
              settingsRef.current.selectedMonitorId,
              settingsRef.current.width,
              settingsRef.current.height,
              true,
              settingsRef.current.outputAlwaysOnTop !== false
            );
            if (opened) {
              nativeOutputActiveRef.current = true;
              outputOpenRef.current = true;
              setNativeOutputActive(true);
              setOutputOpen(true);
              engine.pushSyncSnapshot(true);
              showStatus(
                `Direct3D 11 stopped (${rStatus?.lastError ?? 'device lost'}) — switched to WebView2 Output`,
                6500
              );
            } else {
              nativeOutputActiveRef.current = false;
              outputOpenRef.current = false;
              setNativeOutputActive(false);
              setOutputOpen(false);
              showStatus(
                `Direct3D 11 stopped (${rStatus?.lastError ?? 'device lost'}) — output closed`,
                6500
              );
            }
          } finally {
            d3d11ImageFallbackRef.current = false;
          }
        })
        .catch(() => {});
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [d3d11OutputActive, engine, showStatus]);

  // Sync active video layer, effects, blackout, scaling mode, and master audio clock
  // to native D3D11 output with strict IPC deduplication (no spam on positionMs ticks).
  useEffect(() => {
    if (!d3d11OutputActive) {
      d3d11SyncCacheRef.current = createD3d11SyncCache();
      d3d11MultiLayerSigRef.current = '';
      return;
    }

    // Native D3D11 renders video layers and local static image layers (png/jpg/webp/bmp).
    // When an audio visualizer or non-native image (e.g. animated .gif) becomes visible,
    // cleanly switch to WebView2 Output instead of showing a blank/black screen.
    const triggerWebViewFallback = (reasonLabel: string) => {
      if (d3d11ImageFallbackRef.current) return;
      d3d11ImageFallbackRef.current = true;
      d3d11IpcQueueRef.current.invalidate();
      const targetMonitorId = settings.selectedMonitorId;
      const outW = settings.width;
      const outH = settings.height;
      void (async () => {
        try {
          await d3d11IpcQueueRef.current.enqueueForce(async () => {
            await nativeRendererSyncVisualizers([]).catch(() => {});
            await nativeRendererSyncTextLayers([]).catch(() => {});
            await nativeRendererCloseOutput().catch(() => {});
            await nativeStopMultiLayers().catch(() => {});
            await nativeEngineControl({ type: 'stop' }).catch(() => {});
            await nativeSetPreferredMediaBackend('webview2-html5').catch(() => {});
          });
          d3d11SyncCacheRef.current = createD3d11SyncCache();
          d3d11MultiLayerSigRef.current = '';
          d3d11OutputActiveRef.current = false;
          d3d11VisualizerReadyRef.current = false;
          d3d11VisualizerHadLayersRef.current = false;
          d3d11VisualizerLastSentAtRef.current = 0;
          d3d11TextReadyRef.current = false;
          d3d11TextErrorRef.current = null;
          d3d11TextSigRef.current = '';
          d3d11TextHadLayersRef.current = false;
          setD3d11OutputActive(false);
          setD3d11VisualizerReady(false);
          setD3d11TextReady(false);
          const opened = await nativeOpenOutputWindow(
            targetMonitorId,
            outW,
            outH,
            true,
            settingsRef.current.outputAlwaysOnTop !== false
          );
          if (opened) {
            nativeOutputActiveRef.current = true;
            outputOpenRef.current = true;
            setNativeOutputActive(true);
            setOutputOpen(true);
            engine.pushSyncSnapshot(true);
            window.setTimeout(() => {
              if (nativeOutputActiveRef.current) engine.pushSyncSnapshot(true);
            }, 250);
            showStatus(
              `Direct3D 11 does not support ${reasonLabel} — switched to WebView2 Output`,
              6000
            );
          } else {
            nativeOutputActiveRef.current = false;
            outputOpenRef.current = false;
            setNativeOutputActive(false);
            setOutputOpen(false);
            showStatus(
              `Direct3D 11 does not support ${reasonLabel} — could not open WebView2 Output`,
              6000
            );
          }
        } finally {
          d3d11ImageFallbackRef.current = false;
        }
      })();
    };

    const nonNativeImageVisible = hasNonNativeD3d11ImageLayer(layers);
    const audioVisible = hasVisibleAudioLayer(layers);
    const textVisible = hasVisibleTextLayer(layers);
    if (
      nonNativeImageVisible ||
      (audioVisible && !d3d11VisualizerReady) ||
      (textVisible && !d3d11TextReady)
    ) {
      triggerWebViewFallback(
        nonNativeImageVisible
          ? 'animated or non-local image layers yet'
          : audioVisible && !d3d11VisualizerReady
            ? 'audio visualizer shader initialization on this GPU'
            : d3d11TextErrorRef.current || 'DirectWrite text rasterization on this system'
      );
      return;
    }

    const activeVideoLayers = [...layers]
      .filter((l) => l.enabled && l.mediaType === 'video' && Boolean(l.path))
      .sort((a, b) => a.zIndex - b.zIndex);
    const activeNativeImageLayers = [...layers]
      .filter((l) => l.enabled && isNativeD3d11StaticImageLayer(l))
      .sort((a, b) => a.zIndex - b.zIndex);
    const activeNativeLayers = [...activeVideoLayers, ...activeNativeImageLayers].sort(
      (a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id)
    );

    const liveAudioFrame = engine.getAudioModSignalFrame();
    const liveAudioPulse = engine.getAudioPulse();

    // Multi-layer native path: route 2+ video layers, any scene containing native
    // static image layers, OR a single video with a visualizer/text overlay at/below
    // its zIndex through SourceDecoderPool + D3D11 compositor so all layers blend in
    // exact z-order without forcing overlays on top of the video.
    if (shouldUseNativeMultiLayer(activeVideoLayers, activeNativeImageLayers, layers)) {
      const queue = d3d11IpcQueueRef.current;
      const epoch = queue.currentEpoch();
      const sig = JSON.stringify({
        blackout,
        masterOpacity,
        masterVolume,
        masterMute,
        transitionType,
        audioPulse: Math.round(liveAudioPulse * 50),
        width: settings.width,
        height: settings.height,
        fitMode: settings.fitMode,
        layers: activeNativeLayers.map((l) => {
          const fx = normalizeLayerEffects(l.effects);
          const am = hasActiveAudioMod(l.audioMod) ? normalizeAudioMod(l.audioMod) : null;
          return [
            l.id,
            l.mediaType,
            l.path,
            l.zIndex,
            l.playing,
            l.loop,
            Math.round((l.speed ?? 1) * 100),
            Math.round(l.opacity * 100),
            Math.round(l.fadeFactor * 1000),
            l.blendMode,
            Math.round((fx.offsetX ?? 0) * 10),
            Math.round((fx.offsetY ?? 0) * 10),
            Math.round((fx.scaleX ?? 1) * 100),
            Math.round((fx.scaleY ?? 1) * 100),
            Math.round((fx.rotationDeg ?? 0) * 10),
            fx.brightness,
            fx.contrast,
            fx.saturation,
            fx.hue,
            fx.hueShiftDeg ?? 0,
            fx.vignette ?? 0,
            fx.rgbSplit ?? 0,
            fx.invert ? 1 : 0,
            fx.mirror ? 1 : 0,
            am
              ? `${am.source}:${am.opacityAmount}:${am.scaleAmount}:${am.rotationDegAmount}:${am.hueShiftDegAmount}:${am.rgbSplitAmount}:${Math.round((liveAudioFrame?.bass ?? 0) * 50)}:${Math.round((liveAudioFrame?.mid ?? 0) * 50)}:${Math.round((liveAudioFrame?.high ?? 0) * 50)}:${Math.round((liveAudioFrame?.energy ?? 0) * 50)}:${Math.round((liveAudioFrame?.beat ?? 0) * 50)}`
              : '',
          ];
        }),
      });
      if (sig !== d3d11MultiLayerSigRef.current) {
        const wasSingleLayer = d3d11SyncCacheRef.current.media !== null;
        d3d11MultiLayerSigRef.current = sig;
        d3d11SyncCacheRef.current = createD3d11SyncCache();
        void queue.enqueue(async () => {
          if (wasSingleLayer) {
            await nativeEngineControl({ type: 'stop' });
          }
          if (d3d11TextReadyRef.current) {
            const textPayloads = buildNativeTextPayloads(layers, {
              blackout,
              masterOpacity,
              audioFrame: liveAudioFrame,
              transitionType,
            });
            const textSig = buildNativeTextSyncSignature(textPayloads);
            if (textSig !== d3d11TextSigRef.current) {
              d3d11TextSigRef.current = textSig;
              d3d11TextHadLayersRef.current = textPayloads.length > 0;
              await nativeRendererSyncTextLayers(textPayloads);
            }
          }
          const poolStatus = await nativeSyncMultiLayers({
            layers: activeNativeLayers.map((l) =>
              buildNativeMultiLayerState(l, liveAudioFrame, liveAudioPulse, transitionType)
            ),
            blackout,
            master_opacity: masterOpacity,
            master_volume: masterVolume,
            master_mute: masterMute,
            output_width: settings.width,
            output_height: settings.height,
            fit_mode: settings.fitMode === 'cover' ? 'cover' : 'contain',
          });
          if (
            poolStatus?.requires_webview2_overlay &&
            epoch === queue.currentEpoch() &&
            d3d11OutputActiveRef.current
          ) {
            triggerWebViewFallback(poolStatus.fallback_reason || 'one or more active layers');
          }
        }, epoch);
      }
      return;
    }

    // Leaving multi-layer mode: shut down pooled decoders before falling back to single-layer path.
    if (d3d11MultiLayerSigRef.current !== '') {
      d3d11MultiLayerSigRef.current = '';
      const queue = d3d11IpcQueueRef.current;
      void queue.enqueue(() => nativeStopMultiLayers(), queue.currentEpoch());
    }

    const topVideo = activeVideoLayers[activeVideoLayers.length - 1];

    const effOpacity = topVideo
      ? Math.max(
          0,
          Math.min(
            1,
            (topVideo.opacity / 100) *
              (masterOpacity / 100) *
              computeEffectiveFade(topVideo.fadeFactor, transitionType)
          )
        )
      : 0;
    const plan = planD3d11Sync(
      d3d11SyncCacheRef.current,
      {
        blackout,
        fitCover: settings.fitMode === 'cover',
        effects: buildD3d11EffectsPayload(
          topVideo,
          effOpacity,
          liveAudioFrame,
          liveAudioPulse,
          transitionType
        ),
        topVideo: topVideo
          ? {
              path: topVideo.path,
              playing: topVideo.playing,
              loop: topVideo.loop,
              speed: topVideo.speed ?? 1,
              positionMs: topVideo.positionMs,
              seekSeq: engine.getLayerSeekSeq(topVideo.id),
            }
          : null,
      },
      typeof performance !== 'undefined' ? performance.now() : Date.now()
    );
    d3d11SyncCacheRef.current = plan.nextCache;

    const queue = d3d11IpcQueueRef.current;
    const epoch = queue.currentEpoch();
    const preferHw = computeModePreferHw(settings.computeMode);

    if (plan.setBlackout !== null) {
      const nextBlackout = plan.setBlackout;
      void queue.enqueue(() => nativeRendererSetBlackout(nextBlackout), epoch);
    }
    if (plan.setFitCover !== null) {
      const nextCover = plan.setFitCover;
      void queue.enqueue(() => nativeRendererSetFit(nextCover), epoch);
    }
    if (plan.setEffects) {
      const nextEffects = plan.setEffects;
      void queue.enqueue(() => nativeRendererSetEffects(nextEffects), epoch);
    }
    if (plan.stopMedia) {
      void queue.enqueue(() => nativeEngineControl({ type: 'stop' }), epoch);
      return;
    }
    if (plan.openMedia) {
      const openReq = plan.openMedia;
      void queue.enqueue(async () => {
        const ok = await nativeEngineOpen(
          openReq.path,
          preferHw,
          openReq.autoplay,
          openReq.loopEnabled,
          openReq.startMs
        );
        if (ok && Math.abs(openReq.speed - 1) > 0.001) {
          await nativeEngineControl({ type: 'set_speed', speed: openReq.speed });
        }
      }, epoch);
      return;
    }
    if (plan.setLoop !== null) {
      const nextLoop = plan.setLoop;
      void queue.enqueue(() => nativeEngineControl({ type: 'set_loop', enabled: nextLoop }), epoch);
    }
    if (plan.setSpeed !== null) {
      const nextSpeed = plan.setSpeed;
      void queue.enqueue(() => nativeEngineControl({ type: 'set_speed', speed: nextSpeed }), epoch);
    }
    if (plan.setPlaying !== null) {
      const cmdType = plan.setPlaying ? 'play' : 'pause';
      void queue.enqueue(() => nativeEngineControl({ type: cmdType }), epoch);
    }
    if (plan.seekMs !== null) {
      const nextPos = plan.seekMs;
      void queue.enqueue(() => nativeEngineControl({ type: 'seek', position_ms: nextPos }), epoch);
    } else if (plan.syncClock) {
      const nextClock = plan.syncClock;
      void queue.enqueue(
        () => nativeRendererSyncClock(nextClock.positionMs, nextClock.playing, nextClock.speed),
        epoch
      );
    }
  }, [
    d3d11OutputActive,
    d3d11VisualizerReady,
    d3d11TextReady,
    layers,
    blackout,
    masterOpacity,
    masterVolume,
    masterMute,
    transitionType,
    settings.fitMode,
    settings.computeMode,
    settings.selectedMonitorId,
    settings.width,
    settings.height,
    engine,
    showStatus,
  ]);

  // Sync full-screen Flash overlay (0.92 white alpha) to the native D3D11 presenter.
  useEffect(() => {
    if (!d3d11OutputActive) return;
    const queue = d3d11IpcQueueRef.current;
    const epoch = queue.currentEpoch();
    void queue.enqueue(() => nativeRendererSetFlash(flashActive), epoch);
  }, [d3d11OutputActive, flashActive]);

  // Sync 4-corner output mapping to the native D3D11 presenter independently of decoder pool sync.
  useEffect(() => {
    if (!d3d11OutputActive) return;
    const mapping = normalizeOutputMapping(settings.outputMapping);
    void nativeRendererSetOutputMapping(mapping);
  }, [d3d11OutputActive, settings.outputMapping]);

  const hasActiveNativeVisualizer = hasVisibleAudioLayer(layers);
  const masterOutputHidden = blackout || masterOpacity <= 0.1;

  // Stream compact audio visualizer frames (~30 Hz standard, ~25 Hz low-end) directly
  // into the native D3D11 instanced visualizer pass while active and shader-ready.
  // Depends on boolean activity flags (not `layers`) so per-frame mic/audio-react
  // updates never tear down the interval timer before it fires.
  useEffect(() => {
    if (!d3d11OutputActive || !d3d11VisualizerReady) {
      if (d3d11VisualizerHadLayersRef.current && d3d11OutputActiveRef.current) {
        d3d11VisualizerHadLayersRef.current = false;
        d3d11VisualizerLastSentAtRef.current = 0;
        void nativeRendererSyncVisualizers([]);
      }
      return;
    }

    const lowEndTier = resolvePerformanceProfile(settings.performanceMode).tier === 'low-end';
    const intervalMs = lowEndTier
      ? VISUALIZER_SYNC_INTERVAL_LOW_END_MS
      : VISUALIZER_SYNC_INTERVAL_MS;
    let cancelled = false;

    const pushFrames = (bypassThrottle: boolean) => {
      if (
        cancelled ||
        d3d11VisualizerInFlightRef.current ||
        !d3d11OutputActiveRef.current ||
        !d3d11VisualizerReadyRef.current
      ) {
        return;
      }
      const currentLayers = engine.getLayers();
      const payloads = buildNativeVisualizerPayloads(
        currentLayers,
        engine.getVisualizerFrames(),
        {
          blackout: blackoutRef.current,
          masterOpacity: masterOpacityRef.current,
          audioFrame: engine.getAudioModSignalFrame(),
          transitionType: transitionTypeRef.current,
        }
      );
      if (payloads.length === 0) {
        if (d3d11VisualizerHadLayersRef.current || bypassThrottle) {
          d3d11VisualizerHadLayersRef.current = false;
          d3d11VisualizerLastSentAtRef.current = 0;
          d3d11VisualizerInFlightRef.current = true;
          void nativeRendererSyncVisualizers([]).finally(() => {
            d3d11VisualizerInFlightRef.current = false;
          });
        }
        return;
      }
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (
        !bypassThrottle &&
        !shouldSendVisualizerSync(d3d11VisualizerLastSentAtRef.current, nowMs, lowEndTier)
      ) {
        return;
      }
      d3d11VisualizerLastSentAtRef.current = nowMs;
      d3d11VisualizerHadLayersRef.current = true;
      d3d11VisualizerInFlightRef.current = true;
      void nativeRendererSyncVisualizers(payloads)
        .then((ok) => {
          if (!ok) {
            d3d11VisualizerHadLayersRef.current = false;
          }
        })
        .finally(() => {
          d3d11VisualizerInFlightRef.current = false;
        });
    };

    pushFrames(true);
    if (!hasActiveNativeVisualizer || masterOutputHidden) {
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setInterval(() => {
      pushFrames(false);
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    d3d11OutputActive,
    d3d11VisualizerReady,
    hasActiveNativeVisualizer,
    masterOutputHidden,
    settings.performanceMode,
    engine,
  ]);

  const hasActiveNativeAudioMod = layers.some(
    (l) =>
      l.enabled &&
      hasActiveAudioMod(l.audioMod) &&
      ((l.mediaType === 'video' && Boolean(l.path)) || isNativeD3d11StaticImageLayer(l))
  );

  // Stream live Audio React modulation (~30 Hz standard, ~25 Hz low-end) to native D3D11
  // for both multi-layer (video + static image) and single-video output paths.
  useEffect(() => {
    if (!d3d11OutputActive || blackout || !hasActiveNativeAudioMod) return;

    const lowEndTier = resolvePerformanceProfile(settings.performanceMode).tier === 'low-end';
    const intervalMs = lowEndTier
      ? VISUALIZER_SYNC_INTERVAL_LOW_END_MS
      : VISUALIZER_SYNC_INTERVAL_MS;
    let inFlight = false;
    let cancelled = false;
    const queue = d3d11IpcQueueRef.current;

    const pushAudioMod = () => {
      if (cancelled || inFlight || !d3d11OutputActiveRef.current) return;
      const epoch = queue.currentEpoch();
      const liveAudioFrame = engine.getAudioModSignalFrame();
      const liveAudioPulse = engine.getAudioPulse();
      const currentTransition = transitionTypeRef.current;
      const currentLayers = engine.getLayers();
      const activeVideoLayers = currentLayers
        .filter((l) => l.enabled && l.mediaType === 'video' && Boolean(l.path))
        .sort((a, b) => a.zIndex - b.zIndex);
      const activeNativeImageLayers = currentLayers
        .filter((l) => l.enabled && isNativeD3d11StaticImageLayer(l))
        .sort((a, b) => a.zIndex - b.zIndex);
      const activeNativeLayers = [...activeVideoLayers, ...activeNativeImageLayers].sort(
        (a, b) => a.zIndex - b.zIndex || a.id.localeCompare(b.id)
      );
      if (!activeNativeLayers.some((l) => hasActiveAudioMod(l.audioMod))) return;

      if (shouldUseNativeMultiLayer(activeVideoLayers, activeNativeImageLayers, currentLayers)) {
        const sig = JSON.stringify({
          blackout,
          masterOpacity,
          masterVolume,
          masterMute,
          transitionType: currentTransition,
          audioPulse: Math.round(liveAudioPulse * 50),
          width: settings.width,
          height: settings.height,
          fitMode: settings.fitMode,
          layers: activeNativeLayers.map((l) => {
            const fx = normalizeLayerEffects(l.effects);
            const am = hasActiveAudioMod(l.audioMod) ? normalizeAudioMod(l.audioMod) : null;
            return [
              l.id,
              l.mediaType,
              l.path,
              l.zIndex,
              l.playing,
              l.loop,
              Math.round((l.speed ?? 1) * 100),
              Math.round(l.opacity * 100),
              Math.round(l.fadeFactor * 1000),
              l.blendMode,
              Math.round((fx.offsetX ?? 0) * 10),
              Math.round((fx.offsetY ?? 0) * 10),
              Math.round((fx.scaleX ?? 1) * 100),
              Math.round((fx.scaleY ?? 1) * 100),
              Math.round((fx.rotationDeg ?? 0) * 10),
              fx.brightness,
              fx.contrast,
              fx.saturation,
              fx.hue,
              fx.hueShiftDeg ?? 0,
              fx.vignette ?? 0,
              fx.rgbSplit ?? 0,
              fx.invert ? 1 : 0,
              fx.mirror ? 1 : 0,
              am
                ? `${am.source}:${am.opacityAmount}:${am.scaleAmount}:${am.rotationDegAmount}:${am.hueShiftDegAmount}:${am.rgbSplitAmount}:${Math.round((liveAudioFrame?.bass ?? 0) * 50)}:${Math.round((liveAudioFrame?.mid ?? 0) * 50)}:${Math.round((liveAudioFrame?.high ?? 0) * 50)}:${Math.round((liveAudioFrame?.energy ?? 0) * 50)}:${Math.round((liveAudioFrame?.beat ?? 0) * 50)}`
                : '',
            ];
          }),
        });
        if (sig === d3d11MultiLayerSigRef.current) return;
        d3d11MultiLayerSigRef.current = sig;
        inFlight = true;
        void queue
          .enqueue(async () => {
            if (!d3d11OutputActiveRef.current || epoch !== queue.currentEpoch()) return;
            await nativeSyncMultiLayers({
              layers: activeNativeLayers.map((l) =>
                buildNativeMultiLayerState(l, liveAudioFrame, liveAudioPulse, currentTransition)
              ),
              blackout,
              master_opacity: masterOpacity,
              master_volume: masterVolume,
              master_mute: masterMute,
              output_width: settings.width,
              output_height: settings.height,
              fit_mode: settings.fitMode === 'cover' ? 'cover' : 'contain',
            });
          }, epoch)
          .finally(() => {
            inFlight = false;
          });
        return;
      }

      const topVideo = activeVideoLayers[activeVideoLayers.length - 1];
      if (!topVideo || !hasActiveAudioMod(topVideo.audioMod)) return;
      const effOpacity = Math.max(
        0,
        Math.min(
          1,
          (topVideo.opacity / 100) *
            (masterOpacity / 100) *
            computeEffectiveFade(topVideo.fadeFactor, currentTransition)
        )
      );
      const nextEffects = buildD3d11EffectsPayload(
        topVideo,
        effOpacity,
        liveAudioFrame,
        liveAudioPulse,
        currentTransition
      );
      if (
        d3d11SyncCacheRef.current.effects &&
        effectsEqual(d3d11SyncCacheRef.current.effects, nextEffects)
      ) {
        return;
      }
      d3d11SyncCacheRef.current = { ...d3d11SyncCacheRef.current, effects: nextEffects };
      inFlight = true;
      void queue
        .enqueue(() => nativeRendererSetEffects(nextEffects), epoch)
        .finally(() => {
          inFlight = false;
        });
    };

    const timer = window.setInterval(pushAudioMod, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    d3d11OutputActive,
    blackout,
    hasActiveNativeAudioMod,
    masterOpacity,
    masterVolume,
    masterMute,
    settings.width,
    settings.height,
    settings.fitMode,
    settings.performanceMode,
    engine,
  ]);

  // Sync live DirectWrite text layers into the native D3D11 presenter whenever text
  // layers are added, edited, reordered, hidden, resized, blacked out, or removed.
  useEffect(() => {
    const queue = d3d11IpcQueueRef.current;
    const epoch = queue.currentEpoch();
    if (!d3d11OutputActive || !d3d11TextReady) {
      if (d3d11TextHadLayersRef.current && d3d11OutputActiveRef.current) {
        d3d11TextHadLayersRef.current = false;
        d3d11TextSigRef.current = '';
        void queue.enqueue(() => nativeRendererSyncTextLayers([]), epoch);
      }
      return;
    }
    const payloads = buildNativeTextPayloads(layers, {
      blackout,
      masterOpacity,
      audioFrame: engine.getAudioModSignalFrame(),
      transitionType,
    });
    const sig = buildNativeTextSyncSignature(payloads);
    if (sig === d3d11TextSigRef.current) return;
    if (payloads.length === 0 && !d3d11TextHadLayersRef.current) {
      d3d11TextSigRef.current = '';
      return;
    }
    d3d11TextSigRef.current = sig;
    d3d11TextHadLayersRef.current = payloads.length > 0;
    void queue.enqueue(async () => {
      if (!d3d11OutputActiveRef.current || epoch !== queue.currentEpoch()) return;
      const ok = await nativeRendererSyncTextLayers(payloads);
      if (!ok && payloads.length > 0) {
        d3d11TextErrorRef.current = 'DirectWrite text sync failed';
        d3d11TextReadyRef.current = false;
        setD3d11TextReady(false);
        showStatus(
          'DirectWrite text sync failed — switching text overlay to WebView2 fallback',
          4500
        );
      }
    }, epoch);
  }, [
    d3d11OutputActive,
    d3d11TextReady,
    layers,
    blackout,
    masterOpacity,
    transitionType,
    engine,
    showStatus,
  ]);

  // Route local audio playback through native WASAPI/Symphonia on Windows desktop
  // when Direct3D 11 engine is selected, preventing double audio by suppressing the
  // WebView2 `<audio>` element ONLY while native audio is confirmed active.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const nativeEnabled = settings.outputEngine === 'd3d11';
    const syncState = nativeAudioSyncRef.current;
    const plan = planNativeAudioSync(
      syncState,
      layers,
      { masterVolume, masterMute, blackout },
      nativeEnabled,
      (id) => engine.getLayerSeekSeq(id)
    );

    // Always apply anti-double-playback guard strictly according to confirmed native state.
    engine.setNativeAudioSuppressedLayer(plan.suppressedWebviewLayerId);

    if (plan.kind === 'noop') {
      return;
    }
    if (nativeAudioBusyRef.current) {
      nativeAudioPendingRef.current = true;
      return;
    }

    if (plan.kind === 'stop') {
      const prevLayerId = syncState.activeLayerId;
      nativeAudioBusyRef.current = true;
      syncState.activeLayerId = null;
      syncState.activePath = null;
      syncState.lastSeekSeq = 0;
      syncState.lastPlaying = null;
      syncState.lastLoop = null;
      syncState.lastMixSig = '';
      engine.setNativeAudioSuppressedLayer(null);
      if (prevLayerId) engine.setExternalVisualizerFrame(prevLayerId, null);
      void nativeAudioStop().finally(() => {
        nativeAudioBusyRef.current = false;
        if (nativeAudioPendingRef.current) {
          nativeAudioPendingRef.current = false;
          setNativeAudioTick((t) => t + 1);
        }
      });
      return;
    }

    if (plan.kind === 'open' && plan.open && plan.targetLayerId && plan.targetPath) {
      const { targetLayerId, targetPath, open } = plan;
      const layerSeekSeq = engine.getLayerSeekSeq(targetLayerId);
      nativeAudioBusyRef.current = true;
      void nativeAudioOpen(open.path, open.autoplay, open.loopEnabled, open.startMs)
        .then(async (status) => {
          if (status && status.available && !status.lastError) {
            await nativeAudioControl({
              playing: open.mix.playing,
              loopEnabled: open.mix.loopEnabled,
              layerVolume: open.mix.layerVolume,
              layerMute: open.mix.layerMute,
              masterVolume: open.mix.masterVolume,
              masterMute: open.mix.masterMute,
              blackout: open.mix.blackout,
            });
            syncState.activeLayerId = targetLayerId;
            syncState.activePath = targetPath;
            syncState.lastSeekSeq = layerSeekSeq;
            syncState.lastPlaying = open.mix.playing;
            syncState.lastLoop = open.mix.loopEnabled;
            syncState.lastMixSig = [
              open.mix.playing ? 1 : 0,
              open.mix.loopEnabled ? 1 : 0,
              Math.round(open.mix.layerVolume * 10),
              open.mix.layerMute ? 1 : 0,
              Math.round(open.mix.masterVolume * 10),
              open.mix.masterMute ? 1 : 0,
              open.mix.blackout ? 1 : 0,
            ].join('|');
            syncState.failedPathKey = null;
            engine.setNativeAudioSuppressedLayer(targetLayerId);
          } else {
            syncState.activeLayerId = null;
            syncState.activePath = null;
            syncState.failedPathKey = `${targetLayerId}::${targetPath}`;
            engine.setNativeAudioSuppressedLayer(null);
            engine.setExternalVisualizerFrame(targetLayerId, null);
          }
        })
        .catch(() => {
          syncState.activeLayerId = null;
          syncState.activePath = null;
          syncState.failedPathKey = `${targetLayerId}::${targetPath}`;
          engine.setNativeAudioSuppressedLayer(null);
          engine.setExternalVisualizerFrame(targetLayerId, null);
        })
        .finally(() => {
          nativeAudioBusyRef.current = false;
          if (nativeAudioPendingRef.current) {
            nativeAudioPendingRef.current = false;
            setNativeAudioTick((t) => t + 1);
          }
        });
      return;
    }

    if (plan.kind === 'control' && plan.control && plan.targetLayerId) {
      const cmd = plan.control;
      const targetLayerId = plan.targetLayerId;
      const layerSeekSeq = engine.getLayerSeekSeq(targetLayerId);
      nativeAudioBusyRef.current = true;
      void nativeAudioControl(cmd)
        .then((status) => {
          if (status && status.available && !status.lastError) {
            syncState.lastSeekSeq = layerSeekSeq;
            syncState.lastPlaying = cmd.playing;
            syncState.lastLoop = cmd.loopEnabled;
            syncState.lastMixSig = [
              cmd.playing ? 1 : 0,
              cmd.loopEnabled ? 1 : 0,
              Math.round(cmd.layerVolume * 10),
              cmd.layerMute ? 1 : 0,
              Math.round(cmd.masterVolume * 10),
              cmd.masterMute ? 1 : 0,
              cmd.blackout ? 1 : 0,
            ].join('|');
          } else {
            syncState.activeLayerId = null;
            syncState.activePath = null;
            engine.setNativeAudioSuppressedLayer(null);
            engine.setExternalVisualizerFrame(targetLayerId, null);
          }
        })
        .catch(() => {
          syncState.activeLayerId = null;
          syncState.activePath = null;
          engine.setNativeAudioSuppressedLayer(null);
          engine.setExternalVisualizerFrame(targetLayerId, null);
        })
        .finally(() => {
          nativeAudioBusyRef.current = false;
          if (nativeAudioPendingRef.current) {
            nativeAudioPendingRef.current = false;
            setNativeAudioTick((t) => t + 1);
          }
        });
    }
  }, [layers, masterVolume, masterMute, blackout, settings.outputEngine, engine, nativeAudioTick]);

  // Poll compact FFT visualizer frames from native WASAPI audio while a native track is active.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const lowEndTier = resolvePerformanceProfile(settings.performanceMode).tier === 'low-end';
    const intervalMs = lowEndTier
      ? VISUALIZER_SYNC_INTERVAL_LOW_END_MS
      : VISUALIZER_SYNC_INTERVAL_MS;
    let inFlight = false;
    const timer = window.setInterval(() => {
      const activeId = nativeAudioSyncRef.current.activeLayerId;
      if (!activeId || inFlight || !nativeAudioSyncRef.current.lastPlaying) return;
      const needsAudioFft = layersRef.current.some(
        (l) =>
          l.enabled &&
          ((l.mediaType === 'audio' && l.visualizerConfig?.source !== 'mic') ||
            hasActiveAudioMod(l.audioMod))
      );
      if (!needsAudioFft) return;
      inFlight = true;
      void nativeAudioVisualizerFrame()
        .then((frame) => {
          if (frame && nativeAudioSyncRef.current.activeLayerId === activeId) {
            engine.setExternalVisualizerFrame(activeId, frame);
          }
        })
        .finally(() => {
          inFlight = false;
        });
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [settings.performanceMode, engine]);

  // Stop native WASAPI audio cleanly on window unload / component unmount.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const cleanupAudio = () => {
      const prevId = nativeAudioSyncRef.current.activeLayerId;
      nativeAudioSyncRef.current = createNativeAudioSyncState();
      engine.setNativeAudioSuppressedLayer(null);
      if (prevId) engine.setExternalVisualizerFrame(prevId, null);
      void nativeAudioStop();
    };
    window.addEventListener('beforeunload', cleanupAudio);
    return () => {
      window.removeEventListener('beforeunload', cleanupAudio);
      cleanupAudio();
    };
  }, [engine]);

  // Sync fullscreenchange listener so exiting browser fullscreen via browser UI updates state
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && !nativeOutputActiveRef.current) {
        outputOpenRef.current = false;
        setOutputOpen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Load monitors and native preferences on mount
  useEffect(() => {
    let active = true;
    nativeListMonitors().then((list) => {
      if (!active) return;
      setMonitors(list);
      if (list.length > 0) {
        setSettings((prev) => {
          const exists = list.some((m) => m.id === prev.selectedMonitorId);
          if (exists) return prev;
          const secondary = list.find((m) => !m.isPrimary) ?? list[0];
          return { ...prev, selectedMonitorId: secondary.id };
        });
      }
    });

    let unsubNativePerm = () => {};
    if (isTauriRuntime()) {
      const initialPerms = normalizePermissions(settingsRef.current.permissions);
      void nativeSetMediaPermissionPolicy('camera', initialPerms.camera);
      void nativeSetMediaPermissionPolicy('mic', initialPerms.mic);
      void nativeSetMediaPermissionPolicy('midi', initialPerms.midi);

      nativeLoadPreferences().then((rawPrefs) => {
        if (active && rawPrefs) {
          const prefs = sanitizeOutputSettings(rawPrefs);
          const available = monitorsRef.current;
          const resolvedMonitorId =
            available.length > 0 && !available.some((m) => m.id === prefs.selectedMonitorId)
              ? (available.find((m) => !m.isPrimary) ?? available[0]).id
              : prefs.selectedMonitorId;
          const finalPrefs =
            resolvedMonitorId !== prefs.selectedMonitorId
              ? { ...prefs, selectedMonitorId: resolvedMonitorId }
              : prefs;
          setSettings(finalPrefs);
          setFadeMs(finalPrefs.defaultTransitionMs);
          engine.setOutputConfig(finalPrefs.width, finalPrefs.height, finalPrefs.fitMode);
          engine.setOutputMapping(finalPrefs.outputMapping);
          engine.setPerformanceMode(finalPrefs.performanceMode ?? 'auto');
          engine.setMaxLayers(finalPrefs.maxLayers);
          engine.setFadeMs(finalPrefs.defaultTransitionMs);
          saveLocalPreferences(finalPrefs);
          const syncedPerms = normalizePermissions(finalPrefs.permissions);
          void nativeSetMediaPermissionPolicy('camera', syncedPerms.camera);
          void nativeSetMediaPermissionPolicy('mic', syncedPerms.mic);
          void nativeSetMediaPermissionPolicy('midi', syncedPerms.midi);
        }
      });

      unsubNativePerm = subscribeMediaPermissionRequests((req) => {
        if (!active) return;
        const prev = pendingPermissionRef.current;
        if (prev) {
          if (prev.nativeRequestId !== undefined) {
            void nativeResolveMediaPermissionRequest(prev.nativeRequestId, false, false);
          }
          prev.resolve(false);
          pendingPermissionRef.current = null;
        }
        const entry = {
          kind: req.kind,
          nativeRequestId: req.id,
          resolve: () => {},
        };
        pendingPermissionRef.current = entry;
        setPendingPermission(entry);
      });
    }

    return () => {
      active = false;
      unsubNativePerm();
    };
  }, [engine]);

  // Run update check & fetch remote announcements
  const runUpdateCheck = useCallback(async (manual = false) => {
    setUpdateStatus('checking');
    setUpdateMessage('Checking HTTPS release endpoint and announcements...');
    try {
      const result = await checkForUpdates();
      const prevRaw = rawUpdateRef.current;
      if (prevRaw && prevRaw !== result.rawUpdate) {
        void prevRaw.close().catch(() => {});
      }
      rawUpdateRef.current = result.rawUpdate ?? null;
      setUpdateStatus(result.status);
      setUpdateMessage(result.message);
      setAvailableUpdate(result.availableUpdate);
      setUpdaterStatus(result.updaterStatus);
      if (result.remoteConfig) {
        setRemoteConfig(result.remoteConfig);
      }
      setUpdatePrefs((prev) => {
        const next = { ...prev, lastCheckedAt: result.checkedAt };
        saveUpdatePreferences(next);
        return next;
      });
      if (manual) {
        showStatus(result.message, 4500);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Update check failed';
      setUpdateStatus('error');
      setUpdateMessage(msg);
      if (manual) showStatus(msg, 4500);
    }
  }, [showStatus]);

  const performInstallUpdate = useCallback(async () => {
    if (updatingRef.current) return;
    const raw = rawUpdateRef.current;
    if (!raw) {
      setUpdateStatus('error');
      setUpdateMessage('No verified desktop update package is queued. Please check for updates again.');
      return;
    }
    updatingRef.current = true;
    setUpdateStatus('downloading');
    setUpdateProgress({ downloadedBytes: 0, totalBytes: null, percent: null, stage: 'downloading' });
    setUpdateMessage('Downloading signed update package...');
    try {
      await downloadAndInstallUpdate(raw, (progress) => {
        setUpdateProgress(progress);
        setUpdateStatus(progress.stage);
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setUpdateStatus('error');
      setUpdateProgress(null);
      setUpdateMessage(`Update failed (no user data was modified): ${detail}`);
      showStatus(`Update failed: ${detail}`, 7000);
    } finally {
      updatingRef.current = false;
    }
  }, [showStatus]);

  const handleUpdateNow = useCallback(() => {
    if (!availableUpdate?.canInstallInApp) return;
    const isLive = outputOpen || engine.getLayers().some((l) => l.playing);
    if (isLive) {
      setDialog({
        kind: 'confirm',
        title: 'Install update during live session?',
        message: `Updating to v${availableUpdate.version} will close active output and restart VJexa. Your projects, settings, and media paths will be preserved.`,
        confirmLabel: 'Install & Restart',
        danger: true,
        onConfirm: () => {
          void performInstallUpdate();
        },
      });
      return;
    }
    void performInstallUpdate();
  }, [availableUpdate, outputOpen, engine, performInstallUpdate]);

  const handleToggleAutoCheck = useCallback((enabled: boolean) => {
    setUpdatePrefs((prev) => {
      const next = { ...prev, autoCheckUpdates: enabled };
      saveUpdatePreferences(next);
      return next;
    });
  }, []);

  const handleRemindLater = useCallback(() => {
    if (!availableUpdate || !availableUpdate.allowSkip) return;
    const next = snoozeUpdateVersion(availableUpdate.version, 24);
    setUpdatePrefs(next);
    showStatus(`Reminder snoozed for v${availableUpdate.version} (24 hours)`, 3000);
  }, [availableUpdate, showStatus]);

  const activeAnnouncements = useMemo<RemoteAnnouncement[]>(
    () => filterActiveAnnouncements(remoteConfig, APP_DISPLAY_VERSION, dismissedAnnouncementIds),
    [remoteConfig, dismissedAnnouncementIds]
  );

  useEffect(() => {
    if (APP_DISPLAY_VERSION !== APP_VERSION) {
      document.title = `VJexa ${APP_DISPLAY_VERSION}`;
    }
  }, []);

  // Initial updater status + startup & periodic update checks
  useEffect(() => {
    let active = true;
    getNativeUpdaterStatus().then((info) => {
      if (active) setUpdaterStatus(info);
    });

    if (!updatePrefs.autoCheckUpdates) return () => { active = false; };

    const startupTimer = window.setTimeout(() => {
      if (active) void runUpdateCheck(false);
    }, 4000);
    const interval = window.setInterval(() => {
      if (active) void runUpdateCheck(false);
    }, AUTO_CHECK_INTERVAL_MS);

    return () => {
      active = false;
      window.clearTimeout(startupTimer);
      window.clearInterval(interval);
    };
  }, [updatePrefs.autoCheckUpdates, runUpdateCheck]);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === activeDeckId) ?? decks[0],
    [decks, activeDeckId]
  );

  const selectedLayer = useMemo(
    () => layers.find((l) => l.id === selectedLayerId) ?? null,
    [layers, selectedLayerId]
  );

  const isDirty = useMemo(
    () =>
      snapshotProjectState(media, decks, settings, {
        parallel,
        masterOpacity,
        masterVolume,
        masterMute,
        fadeMs,
      }) !== cleanSnapshot,
    [media, decks, settings, parallel, masterOpacity, masterVolume, masterMute, fadeMs, cleanSnapshot]
  );

  // Warn before accidentally closing window with unsaved changes
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isDirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  // Autosave dirty project state every 10 seconds when enabled.
  // Reads layers via layersRef so 180ms playback clock ticks do not reset the debounce indefinitely.
  useEffect(() => {
    if (!settings.autosaveEnabled || !isDirty) return;
    const id = window.setTimeout(() => {
      const data = serializeProject(
        projectName,
        media,
        decks,
        layersRef.current,
        parallel,
        masterOpacity,
        masterVolume,
        masterMute,
        fadeMs,
        settings
      );
      saveAutosave({
        savedAt: new Date().toISOString(),
        projectName,
        projectPath,
        data,
      });
    }, 10000);
    return () => window.clearTimeout(id);
  }, [
    settings,
    isDirty,
    projectName,
    projectPath,
    media,
    decks,
    parallel,
    masterOpacity,
    masterVolume,
    masterMute,
    fadeMs,
  ]);

  // Derived availability map from media state (avoids stale ref reads in render)
  const availabilityByPath = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const m of media) {
      map.set(m.path, Boolean(m.available && m.url));
    }
    return map;
  }, [media]);

  const folderList = useMemo(() => {
    const set = new Set<string>();
    for (const m of media) set.add(m.folder);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [media]);

  const filteredMedia = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    return media.filter((m) => {
      if (selectedFolder === '__FAV__' && !m.fav) return false;
      if (selectedFolder !== '__ALL__' && selectedFolder !== '__FAV__' && m.folder !== selectedFolder) {
        return false;
      }
      if (mediaTypeFilter !== 'all' && m.mediaType !== mediaTypeFilter) return false;
      if (q && !m.name.toLowerCase().includes(q) && !m.folder.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [media, sidebarSearch, selectedFolder, mediaTypeFilter]);

  const updateAssetMetadata = useCallback(
    (
      path: string,
      info: {
        thumbnail?: string;
        duration?: string;
        durationSec?: number;
        width?: number;
        height?: number;
        codec?: string;
        hasAudio?: boolean;
      }
    ) => {
      setMedia((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          if (m.path !== path) return m;
          changed = true;
          return {
            ...m,
            thumbnail: info.thumbnail || m.thumbnail,
            duration: info.duration || m.duration,
            durationSec: info.durationSec ?? m.durationSec,
            width: info.width ?? m.width,
            height: info.height ?? m.height,
            codec: info.codec ?? m.codec,
            hasAudio: info.hasAudio ?? m.hasAudio,
            available: true,
          };
        });
        return changed ? next : prev;
      });
      setDecks((prev) => {
        let changed = false;
        const next = prev.map((d) => {
          let deckChanged = false;
          const clips = d.clips.map((c) => {
            if (c.path !== path) return c;
            deckChanged = true;
            changed = true;
            return {
              ...c,
              thumbnail: info.thumbnail || c.thumbnail,
              duration: info.duration || c.duration,
              durationSec: info.durationSec ?? c.durationSec,
              width: info.width ?? c.width,
              height: info.height ?? c.height,
              codec: info.codec ?? c.codec,
              hasAudio: info.hasAudio ?? c.hasAudio,
            };
          });
          return deckChanged ? { ...d, clips } : d;
        });
        if (!changed) return prev;
        skipHistoryRef.current = true;
        return next;
      });
    },
    []
  );

  // Backfill missing video/image thumbnails whenever PlaybackEngine decodes a frame
  useEffect(() => {
    engine.setThumbnailHandler((path, thumbnail) => {
      if (thumbnail) {
        updateAssetMetadata(path, { thumbnail });
      }
    });
  }, [engine, updateAssetMetadata]);

  // Import native disk paths (Tauri v2 Windows desktop)
  const importNativePaths = useCallback(
    async (paths: string[], targetDeckId?: string, createNewDeckName?: string) => {
      if (paths.length === 0) return;
      const importToken = loadTokenRef.current;
      // Dynamically allowlist valid imported media files (e.g. images picked via dialog)
      // in Tauri v2's narrowed assetProtocol scope before creating asset.localhost URLs.
      if (isTauriRuntime()) {
        await nativeCheckFilesExist(paths);
        if (importToken !== loadTokenRef.current) return;
      }
      let deckId = targetDeckId ?? activeDeckId;
      if (createNewDeckName) {
        const created = createDeck(createNewDeckName);
        setDecks((prev) => [...prev, created]);
        setActiveDeckId(created.id);
        deckId = created.id;
      }

      const addedAssets: MediaAsset[] = [];
      let skipped = 0;
      for (const filePath of paths) {
        const mediaType = detectMediaType(filePath);
        if (!mediaType) {
          skipped += 1;
          continue;
        }
        const prevUrl = mediaUrlMapRef.current.get(filePath);
        if (prevUrl && prevUrl.startsWith('blob:')) URL.revokeObjectURL(prevUrl);
        const url = resolveLocalMediaUrl(filePath);
        mediaUrlMapRef.current.set(filePath, url);
        addedAssets.push({
          id: uid(),
          path: filePath,
          name: stripExtension(getFileName(filePath)),
          folder: getFolderName(filePath),
          mediaType,
          extension: getExtension(filePath),
          duration: mediaType === 'image' ? 'Still' : '',
          durationSec: 0,
          thumbnail: mediaType === 'image' ? url : undefined,
          url,
          available: true,
          fav: false,
        });
      }

      if (addedAssets.length === 0) {
        if (skipped > 0) showStatus(`Skipped ${skipped} unsupported file(s)`, 4500);
        return;
      }

      setMedia((prev) => {
        const map = new Map(prev.map((m) => [m.path, m]));
        for (const a of addedAssets) map.set(a.path, a);
        return [...map.values()];
      });
      const newClips = addedAssets.map((a) => assetToClip(a));
      setDecks((prev) => {
        const resolvedId = resolveValidDeckId(prev, deckId);
        return prev.map((d) =>
          d.id === resolvedId ? { ...d, clips: [...d.clips, ...newClips] } : d
        );
      });

      let remaining = addedAssets.length;
      setPendingImports((n) => n + addedAssets.length);
      showStatus(`Importing ${addedAssets.length} file(s)...`, 0);

      for (const asset of addedAssets) {
        try {
          let thumb = asset.thumbnail || '';
          let duration = asset.duration;
          let durationSec = 0;
          let width: number | undefined;
          let height: number | undefined;
          let codec: string | undefined;
          let hasAudio: boolean | undefined;

          if (asset.mediaType === 'video' || asset.mediaType === 'audio') {
            const probe = await nativeProbeMedia(asset.path);
            if (probe) {
              width = probe.width || undefined;
              height = probe.height || undefined;
              durationSec = probe.duration_sec || 0;
              duration = durationSec > 0 ? formatTimeSec(durationSec) : '';
              codec = probe.codec;
              hasAudio = probe.has_audio;
            }
            if (asset.mediaType === 'video') {
              const nativeThumb = await nativeGenerateThumbnail(asset.path);
              if (nativeThumb) thumb = nativeThumb;
            }
          }

          if (!thumb && asset.mediaType !== 'audio' && asset.url) {
            const fallback = await probeAndThumbnail(asset.url, asset.mediaType);
            thumb = fallback.thumbnail || thumb;
            duration = duration || fallback.duration;
            durationSec = durationSec || fallback.durationSec;
            width = width ?? fallback.width;
            height = height ?? fallback.height;
          } else if (asset.mediaType === 'audio' && !durationSec && asset.url) {
            const fallback = await probeAndThumbnail(asset.url, asset.mediaType);
            duration = duration || fallback.duration;
            durationSec = durationSec || fallback.durationSec;
          }

          if (loadTokenRef.current === importToken) {
            updateAssetMetadata(asset.path, {
              thumbnail: thumb,
              duration,
              durationSec,
              width,
              height,
              codec,
              hasAudio,
            });
          }
        } catch {
          // Keep initial asset entry if native probe/thumbnail fails for this file
        } finally {
          remaining -= 1;
          setPendingImports((n) => Math.max(0, n - 1));
          if (remaining === 0) {
            showStatus(
              skipped > 0
                ? `Imported ${addedAssets.length} file(s) · skipped ${skipped} unsupported`
                : `Imported ${addedAssets.length} file(s)`,
              4500
            );
          }
        }
      }
    },
    [activeDeckId, showStatus, updateAssetMetadata]
  );

  // Import browser File objects (web preview / drag-and-drop)
  const importFiles = useCallback(
    (files: File[], targetDeckId?: string, createNewDeckName?: string) => {
      if (files.length === 0) return;
      const importToken = loadTokenRef.current;

      let deckId = targetDeckId ?? activeDeckId;
      if (createNewDeckName) {
        const created = createDeck(createNewDeckName);
        setDecks((prev) => [...prev, created]);
        setActiveDeckId(created.id);
        deckId = created.id;
      }

      const addedAssets: MediaAsset[] = [];
      let skipped = 0;

      for (const file of files) {
        const relPath = file.webkitRelativePath || file.name;
        const mediaType = detectMediaType(file.name);
        if (!mediaType) {
          skipped += 1;
          continue;
        }

        const prevUrl = mediaUrlMapRef.current.get(relPath);
        if (prevUrl && prevUrl.startsWith('blob:')) URL.revokeObjectURL(prevUrl);
        const url = URL.createObjectURL(file);
        mediaUrlMapRef.current.set(relPath, url);

        const asset: MediaAsset = {
          id: uid(),
          path: relPath,
          name: stripExtension(getFileName(file.name)),
          folder: getFolderName(relPath),
          mediaType,
          extension: getExtension(file.name),
          sizeBytes: file.size,
          duration: mediaType === 'image' ? 'Still' : '',
          durationSec: 0,
          thumbnail: mediaType === 'image' ? url : undefined,
          url,
          available: true,
          fav: false,
        };
        addedAssets.push(asset);
      }

      if (addedAssets.length > 0) {
        setMedia((prev) => {
          const map = new Map(prev.map((m) => [m.path, m]));
          for (const a of addedAssets) map.set(a.path, a);
          return [...map.values()];
        });

        const newClips = addedAssets.map((a) => assetToClip(a));
        setDecks((prev) => {
          const resolvedId = resolveValidDeckId(prev, deckId);
          return prev.map((d) =>
            d.id === resolvedId ? { ...d, clips: [...d.clips, ...newClips] } : d
          );
        });

        let remaining = addedAssets.length;
        setPendingImports((n) => n + addedAssets.length);
        showStatus(`Importing ${addedAssets.length} file(s)...`, 0);

        for (const asset of addedAssets) {
          if (!asset.url) {
            remaining -= 1;
            setPendingImports((n) => Math.max(0, n - 1));
            if (remaining === 0) {
              showStatus(
                skipped > 0
                  ? `Imported ${addedAssets.length} file(s) · skipped ${skipped} unsupported`
                  : `Imported ${addedAssets.length} file(s)`,
                4500
              );
            }
            continue;
          }
          probeAndThumbnail(asset.url, asset.mediaType)
            .then((info) => {
              if (loadTokenRef.current === importToken) {
                updateAssetMetadata(asset.path, info);
              }
              return info.error;
            })
            .catch((err) => (err instanceof Error ? err.message : 'Failed to read media'))
            .then((errorMsg) => {
              remaining -= 1;
              setPendingImports((n) => Math.max(0, n - 1));
              if (remaining === 0) {
                showStatus(
                  errorMsg
                    ? `Imported with warning: ${errorMsg}`
                    : skipped > 0
                    ? `Imported ${addedAssets.length} file(s) · skipped ${skipped} unsupported`
                    : `Imported ${addedAssets.length} file(s)`,
                  4500
                );
              }
            });
        }
      } else if (skipped > 0) {
        showStatus(`Skipped ${skipped} unsupported file(s)`, 5000);
      }
    },
    [activeDeckId, showStatus, updateAssetMetadata]
  );

  const handleImportFilesClick = useCallback(async () => {
    if (isTauriRuntime()) {
      const picked = await nativePickMediaFiles();
      if (picked && picked.length > 0) {
        void importNativePaths(picked);
      }
      return;
    }
    importFilesRef.current?.click();
  }, [importNativePaths]);

  const handleImportFolderClick = useCallback(async () => {
    if (isTauriRuntime()) {
      const folderPath = await nativePickMediaFolder();
      if (!folderPath) return;
      try {
        const entries = await nativeScanMediaFolder(folderPath);
        if (entries.length === 0) {
          showStatus('No supported media files found in folder', 4000);
          return;
        }
        void importNativePaths(
          entries.map((e) => e.path),
          undefined,
          getFileName(folderPath)
        );
      } catch (err) {
        showStatus(
          err instanceof Error ? `Folder scan failed: ${err.message}` : 'Folder scan failed',
          5000
        );
      }
      return;
    }
    importFolderRef.current?.click();
  }, [importNativePaths, showStatus]);

  const handleRelinkFile = useCallback(
    (file: File, targetPath: string) => {
      const mediaType = detectMediaType(file.name);
      if (!mediaType) {
        showStatus('Unsupported media file format', 4500);
        return;
      }
      const prevUrl = mediaUrlMapRef.current.get(targetPath);
      if (prevUrl && prevUrl.startsWith('blob:')) URL.revokeObjectURL(prevUrl);
      const url = URL.createObjectURL(file);
      mediaUrlMapRef.current.set(targetPath, url);

      setMedia((prev) =>
        prev.map((m) =>
          m.path === targetPath
            ? { ...m, url, available: true, thumbnail: mediaType === 'image' ? url : m.thumbnail }
            : m
        )
      );
      if (mediaType === 'image') {
        updateAssetMetadata(targetPath, { thumbnail: url });
      }

      probeAndThumbnail(url, mediaType).then((info) => {
        updateAssetMetadata(targetPath, info);
      });
      showStatus(`Relinked ${getFileName(targetPath)}`, 3500);
    },
    [showStatus, updateAssetMetadata]
  );

  const promptRelink = useCallback((path: string) => {
    relinkTargetPathRef.current = path;
    relinkFileRef.current?.click();
  }, []);

  const triggerClip = useCallback(
    (clip: Clip, forceNewLayer = false) => {
      const url = mediaUrlMapRef.current.get(clip.path);
      if (!url) {
        setDialog({
          kind: 'notice',
          title: 'Missing media file',
          message: `Could not locate:\n${clip.path}\n\nSelect the file from your computer to relink it to this project.`,
          relinkPath: clip.path,
        });
        return;
      }
      const created = engine.triggerClip(clip, url, forceNewLayer);
      setSelectedLayerId(created.id);
    },
    [engine]
  );

  const addAssetToDeck = useCallback(
    (asset: MediaAsset, targetDeckId?: string) => {
      const deckId = targetDeckId ?? activeDeckId;
      const clip = assetToClip(asset);
      setDecks((prev) => {
        const resolvedId = resolveValidDeckId(prev, deckId);
        return prev.map((d) => (d.id === resolvedId ? { ...d, clips: [...d.clips, clip] } : d));
      });
      showStatus(`Added "${asset.name}" to deck`, 2500);
    },
    [activeDeckId, showStatus]
  );

  // Mobile Remote (WebSocket): build & broadcast live state snapshot + execute validated commands
  const remoteStateRef = useRef<RemoteStateSnapshot | null>(null);
  const remoteStateSnapshot = useMemo<RemoteStateSnapshot>(
    () => ({
      protocol: REMOTE_PROTOCOL_VERSION,
      appVersion: APP_DISPLAY_VERSION,
      outputWidth: settings.width,
      outputHeight: settings.height,
      fitMode: settings.fitMode,
      blackout,
      flashActive,
      masterMute,
      masterOpacity,
      masterVolume,
      parallel,
      transitionType,
      transitionMs: fadeMs,
      bpm,
      audioReactEnabled: audioReactOn,
      outputLive: outputOpen || nativeOutputActive || d3d11OutputActive,
      activeDeckId,
      layers: layers.map((l) => ({
        id: l.id,
        name: l.name,
        mediaType: l.mediaType,
        enabled: l.enabled,
        playing: l.playing,
        opacity: l.opacity,
        blendMode: l.blendMode,
        zIndex: l.zIndex,
      })),
      decks: decks.map((d) => ({
        id: d.id,
        name: d.name,
        clips: d.clips.map((c) => ({
          id: c.id,
          name: c.name,
          deckId: d.id,
          mediaType: c.mediaType,
          thumbnail: c.thumbnail && c.thumbnail.length < 32_000 ? c.thumbnail : undefined,
          active: layers.some((l) => l.clipId === c.id && l.enabled),
        })),
      })),
    }),
    [
      activeDeckId,
      audioReactOn,
      blackout,
      bpm,
      d3d11OutputActive,
      decks,
      fadeMs,
      flashActive,
      layers,
      masterMute,
      masterOpacity,
      masterVolume,
      nativeOutputActive,
      outputOpen,
      parallel,
      settings.fitMode,
      settings.height,
      settings.width,
      transitionType,
    ]
  );
  remoteStateRef.current = remoteStateSnapshot;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setTimeout(() => {
      void nativeBroadcastRemoteState(remoteStateSnapshot);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [remoteStateSnapshot]);

  // Stream compact 480x270 JPEG preview frames only while a remote phone is connected
  const settingsFitModeRef = useRef(settings.fitMode);
  settingsFitModeRef.current = settings.fitMode;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let hasClients = false;
    const previewCanvas = document.createElement('canvas');
    previewCanvas.width = 480;
    previewCanvas.height = 270;

    const pollStatus = async () => {
      const st = await nativeGetRemoteServerStatus();
      if (!disposed) hasClients = Boolean(st?.running && st.clientCount > 0);
    };
    void pollStatus();
    const statusTimer = window.setInterval(() => {
      void pollStatus();
    }, 2500);

    const frameTimer = window.setInterval(() => {
      if (disposed || !hasClients || document.visibilityState === 'hidden') return;
      try {
        engine.renderToCanvas(previewCanvas, {
          width: 480,
          height: 270,
          fitMode: settingsFitModeRef.current,
        });
        const dataUrl = previewCanvas.toDataURL('image/jpeg', 0.55);
        if (dataUrl.length < 480_000) {
          void nativeBroadcastRemotePreview(dataUrl, 480, 270);
        }
      } catch {
        // ignore transient canvas capture error
      }
    }, 150);

    return () => {
      disposed = true;
      window.clearInterval(statusTimer);
      window.clearInterval(frameTimer);
    };
  }, [engine]);

  const remoteDecksRef = useRef(decks);
  remoteDecksRef.current = decks;
  const remoteTriggerClipRef = useRef(triggerClip);
  remoteTriggerClipRef.current = triggerClip;
  const remoteTapBpmRef = useRef(handleTapBpm);
  remoteTapBpmRef.current = handleTapBpm;
  const remoteStartMicRef = useRef(startMicAudioReact);
  remoteStartMicRef.current = startMicAudioReact;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    return subscribeRemoteCommands((raw) => {
      const cmd = sanitizeRemoteCommand(raw);
      if (!cmd) return;
      switch (cmd.type) {
        case 'REQUEST_STATE':
          if (remoteStateRef.current) {
            void nativeBroadcastRemoteState(remoteStateRef.current);
          }
          break;
        case 'SET_BLACKOUT':
          engine.setBlackout(cmd.value);
          break;
        case 'SET_FLASH':
          engine.setFlash(cmd.value);
          break;
        case 'SET_MASTER_MUTE':
          engine.setMasterMute(cmd.value);
          break;
        case 'SET_MASTER_OPACITY':
          engine.setMasterOpacity(cmd.value);
          break;
        case 'SET_MASTER_VOLUME':
          engine.setMasterVolume(cmd.value);
          break;
        case 'SET_PARALLEL':
          engine.setParallel(cmd.value);
          break;
        case 'SET_TRANSITION_TYPE':
          engine.setTransitionType(cmd.value);
          break;
        case 'SET_TRANSITION_MS':
          setFadeMs(cmd.value);
          engine.setFadeMs(cmd.value);
          break;
        case 'SET_FIT_MODE':
          setSettings((prev) => ({ ...prev, fitMode: cmd.value }));
          break;
        case 'SET_AUDIO_REACT':
          if (cmd.value) {
            void remoteStartMicRef.current();
          } else {
            audioReactRef.current.stop();
            setAudioReactOn(false);
            engine.setAudioPulse(0);
          }
          break;
        case 'TAP_BPM':
          remoteTapBpmRef.current();
          break;
        case 'TRIGGER_CLIP': {
          const deck = remoteDecksRef.current.find((d) => d.id === cmd.deckId);
          const clip = deck?.clips.find((c) => c.id === cmd.clipId);
          if (clip) {
            remoteTriggerClipRef.current(clip, engine.getParallel());
          }
          break;
        }
        case 'STOP_ALL_LAYERS':
          engine.stopAll();
          break;
        case 'TOGGLE_LAYER':
          engine.updateLayer(cmd.layerId, { enabled: cmd.enabled });
          break;
        case 'SET_LAYER_OPACITY':
          engine.updateLayer(cmd.layerId, { opacity: cmd.opacity });
          break;
        case 'SET_LAYER_BLEND':
          engine.updateLayer(cmd.layerId, { blendMode: cmd.blendMode });
          break;
        case 'REMOVE_LAYER':
          engine.stopLayer(cmd.layerId);
          break;
        case 'PING':
          break;
      }
    });
  }, [engine]);

  const addDeck = useCallback((name?: string) => {
    const next = createDeck(name || `Deck ${decks.length + 1}`);
    setDecks((prev) => [...prev, next]);
    setActiveDeckId(next.id);
  }, [decks.length]);

  const deleteDeckById = useCallback(
    (targetDeckId: string) => {
      if (decks.length < 2) {
        showStatus('At least one deck must remain', 3000);
        return;
      }
      const remove = () => {
        const target = decks.find((d) => d.id === targetDeckId);
        target?.clips.forEach((c) => engine.stopByClipId(c.id));
        const idx = decks.findIndex((d) => d.id === targetDeckId);
        const remaining = decks.filter((d) => d.id !== targetDeckId);
        setDecks((prev) => prev.filter((d) => d.id !== targetDeckId));
        if (activeDeckId === targetDeckId) {
          const nextActive = remaining[Math.max(0, idx - 1)] ?? remaining[0];
          if (nextActive) setActiveDeckId(nextActive.id);
        }
      };

      if (settings.confirmDeletes) {
        setDialog({
          kind: 'confirm',
          title: 'Delete deck',
          message: 'Remove this deck and all its clip slots? Imported media files stay in the library.',
          confirmLabel: 'Delete',
          danger: true,
          onConfirm: remove,
        });
      } else {
        remove();
      }
    },
    [decks, activeDeckId, engine, settings.confirmDeletes, showStatus]
  );

  const deleteDeck = useCallback(() => {
    deleteDeckById(activeDeckId);
  }, [deleteDeckById, activeDeckId]);

  const removeClip = useCallback(
    (deckId: string, clipId: string) => {
      const remove = () => {
        engine.stopByClipId(clipId);
        setDecks((prev) =>
          prev.map((d) =>
            d.id === deckId ? { ...d, clips: d.clips.filter((c) => c.id !== clipId) } : d
          )
        );
        if (selectedClipId === clipId) setSelectedClipId(null);
      };

      if (settings.confirmDeletes) {
        setDialog({
          kind: 'confirm',
          title: 'Remove clip',
          message: 'Remove this clip slot from the deck?',
          confirmLabel: 'Remove',
          danger: true,
          onConfirm: remove,
        });
      } else {
        remove();
      }
    },
    [engine, selectedClipId, settings.confirmDeletes]
  );

  const confirmDiscardIfDirty = useCallback(
    (proceed: () => void) => {
      if (!isDirty) {
        proceed();
        return;
      }
      setDialog({
        kind: 'confirm',
        title: 'Unsaved changes',
        message: 'Discard unsaved changes to the current project?',
        confirmLabel: 'Discard',
        danger: true,
        onConfirm: proceed,
      });
    },
    [isDirty]
  );

  const applyProjectData = useCallback(
    async (data: ProjectData, fileName: string, filePath?: string) => {
      const token = ++loadTokenRef.current;
      engine.stopAll();

      const tauri = isTauriRuntime();
      let existenceMap: Record<string, boolean> = {};
      if (tauri && data.media.length > 0) {
        existenceMap = await nativeCheckFilesExist(data.media.map((m) => m.path));
      }
      if (token !== loadTokenRef.current) return;

      // Revoke blob URLs from the previous project that are not reused by the incoming project
      const nextPaths = new Set(data.media.map((m) => m.path));
      for (const [oldPath, oldUrl] of [...mediaUrlMapRef.current.entries()]) {
        if (!nextPaths.has(oldPath)) {
          if (oldUrl.startsWith('blob:')) URL.revokeObjectURL(oldUrl);
          mediaUrlMapRef.current.delete(oldPath);
        }
      }

      const loadedMedia: MediaAsset[] = data.media.map((m) => {
        const existingBlob = mediaUrlMapRef.current.get(m.path);
        const nativeExists = tauri && existenceMap[m.path] === true;
        const resolvedUrl = existingBlob ?? (nativeExists ? resolveLocalMediaUrl(m.path) : undefined);
        if (resolvedUrl && !existingBlob) {
          mediaUrlMapRef.current.set(m.path, resolvedUrl);
        }
        return {
          ...m,
          url: resolvedUrl,
          available: Boolean(resolvedUrl),
          thumbnail: m.mediaType === 'image' && resolvedUrl ? resolvedUrl : undefined,
        };
      });

      const loadedDecks: Deck[] = data.decks.map((d) => ({
        id: d.id,
        name: d.name,
        clips: d.clips.map((c) => ({
          ...c,
          blendMode: c.blendMode ?? 'normal',
          thumbnail:
            c.mediaType === 'image' ? mediaUrlMapRef.current.get(c.path) : undefined,
        })),
      }));

      const nextFade = data.fadeMs ?? data.settings.defaultTransitionMs;
      const nextMasterVolume = data.masterVolume ?? 100;

      setProjectName(fileName);
      setProjectPath(filePath);
      setMedia(loadedMedia);
      skipHistoryRef.current = true;
      setUndoStack([]);
      setRedoStack([]);
      setDecks(loadedDecks);
      setActiveDeckId(loadedDecks[0].id);
      setSelectedClipId(null);
      setSelectedFolder('__ALL__');
      setSettings(data.settings);
      setFadeMs(nextFade);
      setParallel(data.parallel);
      setMasterOpacity(data.masterOpacity);
      setMasterVolume(nextMasterVolume);
      setMasterMute(data.masterMute);

      engine.setOutputConfig(data.settings.width, data.settings.height, data.settings.fitMode);
      engine.setOutputMapping(data.settings.outputMapping);
      engine.setPerformanceMode(data.settings.performanceMode ?? 'auto');
      engine.setMaxLayers(data.settings.maxLayers);
      engine.setFadeMs(nextFade);
      engine.setParallel(data.parallel);
      engine.setMasterOpacity(data.masterOpacity);
      engine.setMasterVolume(nextMasterVolume);
      engine.setMasterMute(data.masterMute);
      if (Array.isArray(data.layers) && data.layers.length > 0) {
        engine.restoreLayersPaused(data.layers, loadedMedia);
      }
      setSelectedLayerId(null);

      setCleanSnapshot(
        snapshotProjectState(loadedMedia, loadedDecks, data.settings, {
          parallel: data.parallel,
          masterOpacity: data.masterOpacity,
          masterVolume: nextMasterVolume,
          masterMute: data.masterMute,
          fadeMs: nextFade,
        })
      );

      const updatedRecent = saveRecentProject({
        name: fileName,
        path: filePath,
        savedAt: new Date().toISOString(),
        deckCount: loadedDecks.length,
        clipCount: loadedDecks.reduce((acc, d) => acc + d.clips.length, 0),
      });
      setRecentProjects(updatedRecent);

      const missingCount = loadedMedia.filter((m) => !m.available).length;
      showStatus(
        missingCount > 0
          ? `Opened ${fileName} · ${missingCount} file(s) need relinking`
          : `Opened ${fileName}`,
        5500
      );

      // Regenerate thumbnails for all available media when reopening a project or autosave
      const toThumb = loadedMedia.filter((m) => m.available && m.url);
      if (toThumb.length > 0) {
        void (async () => {
          for (const asset of toThumb) {
            if (token !== loadTokenRef.current) return;
            if (!asset.url) continue;
            try {
              let thumb = asset.thumbnail || '';
              let duration = asset.duration;
              let durationSec = asset.durationSec || 0;
              let width = asset.width;
              let height = asset.height;
              let codec = asset.codec;
              let hasAudio = asset.hasAudio;

              if (tauri && (asset.mediaType === 'video' || asset.mediaType === 'audio')) {
                const probe = await nativeProbeMedia(asset.path);
                if (token !== loadTokenRef.current) return;
                if (probe) {
                  width = probe.width || width;
                  height = probe.height || height;
                  durationSec = probe.duration_sec || durationSec;
                  duration = durationSec > 0 ? formatTimeSec(durationSec) : duration;
                  codec = probe.codec ?? codec;
                  hasAudio = probe.has_audio ?? hasAudio;
                }
                if (asset.mediaType === 'video') {
                  const nativeThumb = await nativeGenerateThumbnail(asset.path);
                  if (token !== loadTokenRef.current) return;
                  if (nativeThumb) thumb = nativeThumb;
                }
              }

              if (
                asset.mediaType !== 'audio' &&
                (!thumb || (asset.mediaType === 'image' && thumb === asset.url))
              ) {
                const info = await probeAndThumbnail(asset.url, asset.mediaType);
                if (token !== loadTokenRef.current) return;
                thumb = info.thumbnail || thumb;
                duration = duration || info.duration;
                durationSec = durationSec || info.durationSec;
                width = width ?? info.width;
                height = height ?? info.height;
              } else if (asset.mediaType === 'audio' && !durationSec) {
                const info = await probeAndThumbnail(asset.url, asset.mediaType);
                if (token !== loadTokenRef.current) return;
                duration = duration || info.duration;
                durationSec = durationSec || info.durationSec;
              }

              if ((thumb || asset.mediaType === 'audio') && token === loadTokenRef.current) {
                updateAssetMetadata(asset.path, {
                  thumbnail: thumb || undefined,
                  duration,
                  durationSec,
                  width,
                  height,
                  codec,
                  hasAudio,
                });
              }
            } catch {
              // Ignore individual background thumbnail failures
            }
          }
        })();
      }
    },
    [engine, showStatus, updateAssetMetadata]
  );

  const createFromTemplate = useCallback(
    (template: ProjectTemplate) => {
      confirmDiscardIfDirty(() => {
        engine.stopAll();
        revokeAllBlobUrls();
        const createdDecks = template.deckNames.map((name) => createDeck(name));
        const nextSettings: OutputSettings = {
          ...settings,
          defaultTransitionMs: template.defaultTransitionMs,
        };
        setProjectName(`${template.name}.json`);
        setProjectPath(undefined);
        setMedia([]);
        skipHistoryRef.current = true;
        setUndoStack([]);
        setRedoStack([]);
        setDecks(createdDecks);
        setActiveDeckId(createdDecks[0].id);
        setSelectedClipId(null);
        setSelectedFolder('__ALL__');
        setParallel(template.parallel);
        setFadeMs(template.defaultTransitionMs);
        setSettings(nextSettings);
        engine.setParallel(template.parallel);
        engine.setFadeMs(template.defaultTransitionMs);
        clearAutosave();
        setRecoveryCandidate(null);
        setCleanSnapshot(
          snapshotProjectState([], createdDecks, nextSettings, {
            parallel: template.parallel,
            masterOpacity,
            masterVolume,
            masterMute,
            fadeMs: template.defaultTransitionMs,
          })
        );
        setTemplatesOpen(false);
        showStatus(`Created project from "${template.name}"`, 3000);
      });
    },
    [
      confirmDiscardIfDirty,
      engine,
      revokeAllBlobUrls,
      settings,
      masterOpacity,
      masterVolume,
      masterMute,
      showStatus,
    ]
  );

  const newProject = useCallback(() => {
    setTemplatesOpen(true);
  }, []);

  const saveProject = useCallback(
    (askName = false) => {
      const finalizeSave = async (fileName: string, targetPath?: string) => {
        const safeName = /\.json$/i.test(fileName.trim())
          ? fileName.trim()
          : `${fileName.trim() || 'Untitled Show'}.json`;
        const data = serializeProject(
          safeName,
          media,
          decks,
          layers,
          parallel,
          masterOpacity,
          masterVolume,
          masterMute,
          fadeMs,
          settings
        );

        let savedPath = targetPath;
        if (isTauriRuntime()) {
          if (!savedPath || askName) {
            const picked = await nativePickSaveProjectPath(savedPath ?? safeName);
            if (!picked) return;
            savedPath = picked;
          }
          try {
            await nativeSaveProjectFile(savedPath, data);
          } catch (err) {
            setDialog({
              kind: 'notice',
              title: 'Save failed',
              message: err instanceof Error ? err.message : 'Could not write project file.',
            });
            return;
          }
        } else {
          downloadJsonFile(data, safeName);
        }

        const displayName = savedPath ? getFileName(savedPath) : safeName;
        setProjectName(displayName);
        setProjectPath(savedPath);
        clearAutosave();
        setRecoveryCandidate(null);
        setCleanSnapshot(
          snapshotProjectState(media, decks, settings, {
            parallel,
            masterOpacity,
            masterVolume,
            masterMute,
            fadeMs,
          })
        );
        setRecentProjects(
          saveRecentProject({
            name: displayName,
            path: savedPath,
            savedAt: new Date().toISOString(),
            deckCount: decks.length,
            clipCount: decks.reduce((acc, d) => acc + d.clips.length, 0),
          })
        );
        showStatus(`Saved ${formatProjectDisplayName(displayName)}`, 3500);
      };

      if (isTauriRuntime()) {
        void finalizeSave(projectName, projectPath);
        return;
      }

      if (askName) {
        setDialog({
          kind: 'input',
          title: 'Save project as',
          label: 'Project name',
          initialValue: formatProjectDisplayName(projectName),
          onConfirm: (name) => void finalizeSave(name),
        });
      } else {
        void finalizeSave(projectName);
      }
    },
    [
      media,
      decks,
      layers,
      parallel,
      masterOpacity,
      masterVolume,
      masterMute,
      fadeMs,
      settings,
      projectName,
      projectPath,
      showStatus,
    ]
  );

  const openProject = useCallback(() => {
    confirmDiscardIfDirty(async () => {
      if (isTauriRuntime()) {
        const filePath = await nativePickOpenProjectPath();
        if (!filePath) return;
        try {
          const text = await nativeLoadProjectFile(filePath);
          if (!text) return;
          const data = parseProjectJson(text);
          await applyProjectData(data, getFileName(filePath), filePath);
        } catch (err) {
          setDialog({
            kind: 'notice',
            title: 'Could not open project',
            message: err instanceof Error ? err.message : 'Invalid JSON project file.',
          });
        }
        return;
      }
      openProjectRef.current?.click();
    });
  }, [confirmDiscardIfDirty, applyProjectData]);

  const handleOpenRecent = useCallback(
    (recent: RecentProject) => {
      if (isTauriRuntime() && recent.path) {
        confirmDiscardIfDirty(async () => {
          try {
            const text = await nativeLoadProjectFile(recent.path!);
            if (!text) throw new Error('File returned empty contents.');
            const data = parseProjectJson(text);
            setTemplatesOpen(false);
            await applyProjectData(data, recent.name, recent.path);
          } catch (err) {
            setDialog({
              kind: 'notice',
              title: 'Could not open recent project',
              message: err instanceof Error ? err.message : 'File may have been moved or deleted.',
            });
          }
        });
        return;
      }
      setTemplatesOpen(false);
      openProject();
    },
    [confirmDiscardIfDirty, applyProjectData, openProject]
  );

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const data = parseProjectJson(text);
        await applyProjectData(data, file.name);
      } catch (err) {
        setDialog({
          kind: 'notice',
          title: 'Could not open project',
          message: err instanceof Error ? err.message : 'Invalid JSON project file.',
        });
      }
    },
    [applyProjectData]
  );

  const performOpenOutput = useCallback(async (): Promise<boolean> => {
    if (isTauriRuntime()) {
      let targetMonitorId = settings.selectedMonitorId;
      let fellBackToPrimary = false;
      try {
        // Refresh display topology before opening so disconnected monitors are detected immediately
        const liveMonitors = await nativeListMonitors();
        if (liveMonitors.length > 0) {
          setMonitors(liveMonitors);
          monitorsRef.current = liveMonitors;
          if (!liveMonitors.some((m) => m.id === targetMonitorId)) {
            const fallback = liveMonitors.find((m) => !m.isPrimary) ?? liveMonitors[0];
            targetMonitorId = fallback.id;
            fellBackToPrimary = true;
            setSettings((prev) =>
              prev.selectedMonitorId === targetMonitorId
                ? prev
                : { ...prev, selectedMonitorId: targetMonitorId }
            );
          }
        }
      } catch {
        // Proceed with last known monitor id; Rust falls back to primary if missing
      }

      // Try experimental native Direct3D 11 output when explicitly selected; fall back cleanly
      // to WebView2 on any failure, non-native images, or when audio visualizer shader init fails.
      let d3d11FallbackReason: string | null = null;
      const activeLayers = engine.getLayers();
      const nonNativeImageVisible = hasNonNativeD3d11ImageLayer(activeLayers);
      const audioLayerVisible = hasVisibleAudioLayer(activeLayers);
      const textLayerVisible = hasVisibleTextLayer(activeLayers);
      if (settings.outputEngine === 'd3d11' && nonNativeImageVisible) {
        d3d11FallbackReason = 'animated or non-local image layers use WebView2 Output';
      } else if (settings.outputEngine === 'd3d11') {
        try {
          await nativeSetPreferredMediaBackend('native-ffmpeg-d3d11');
          await nativeRendererOpenOutput(
            targetMonitorId,
            settings.width,
            settings.height,
            true,
            settings.outputAlwaysOnTop !== false
          );
          // Poll briefly (up to ~1.2s) for cold GPU driver / DirectWrite initialization
          // before declaring failure and falling back to WebView2.
          let rStatus = await nativeGetRendererStatus();
          for (let attempt = 0; attempt < 20; attempt += 1) {
            if (
              !rStatus ||
              !rStatus.d3d11Compiled ||
              rStatus.lastError ||
              (rStatus.deviceCreated && rStatus.swapchainActive)
            ) {
              break;
            }
            await new Promise((resolve) => window.setTimeout(resolve, 60));
            rStatus = await nativeGetRendererStatus();
          }
          const vizReady = Boolean(rStatus?.visualizerShaderReady);
          const textReady = Boolean(rStatus?.textRasterizerReady);
          d3d11TextErrorRef.current = rStatus?.textError ?? null;
          if (
            rStatus?.d3d11Compiled &&
            rStatus.deviceCreated &&
            rStatus.swapchainActive &&
            !rStatus.lastError &&
            (!audioLayerVisible || vizReady) &&
            (!textLayerVisible || textReady)
          ) {
            d3d11SyncCacheRef.current = createD3d11SyncCache();
            d3d11MultiLayerSigRef.current = '';
            d3d11IpcQueueRef.current.invalidate();
            d3d11OutputActiveRef.current = true;
            d3d11VisualizerReadyRef.current = vizReady;
            d3d11VisualizerHadLayersRef.current = false;
            d3d11VisualizerLastSentAtRef.current = 0;
            d3d11TextReadyRef.current = textReady;
            d3d11TextSigRef.current = '';
            d3d11TextHadLayersRef.current = false;
            nativeOutputActiveRef.current = true;
            outputOpenRef.current = true;
            setD3d11OutputActive(true);
            setD3d11VisualizerReady(vizReady);
            setD3d11TextReady(textReady);
            setNativeOutputActive(true);
            setOutputOpen(true);
            const adapterLabel = rStatus.adapterName ?? 'GPU';
            const modeLabel = rStatus.isHardwareAdapter ? 'Hardware' : 'WARP';
            const hasCamera = activeLayers.some((l) => l.mediaType === 'camera' && l.enabled);
            showStatus(
              `Native Direct3D 11 output active (${adapterLabel}, ${modeLabel})${fellBackToPrimary ? ' — moved to available display' : ''}${hasCamera ? ' — note: live camera layers display in Preview only' : ''}`,
              hasCamera ? 6000 : 5000
            );
            return true;
          }
          d3d11FallbackReason =
            rStatus?.lastError ||
            (audioLayerVisible && !vizReady
              ? rStatus?.visualizerError ||
                'audio visualizer shaders failed to initialize on this GPU'
              : textLayerVisible && !textReady
                ? rStatus?.textError || 'DirectWrite text rasterizer unavailable on this system'
                : rStatus && !rStatus.d3d11Compiled
                  ? 'Native Direct3D 11 is only available on Windows builds'
                  : 'Direct3D 11 swapchain failed to initialize');
          await nativeRendererSyncVisualizers([]);
          await nativeRendererSyncTextLayers([]);
          await nativeRendererCloseOutput().catch(() => {});
          await nativeSetPreferredMediaBackend('webview2-html5');
        } catch (err) {
          d3d11FallbackReason =
            err instanceof Error ? err.message : 'Direct3D 11 initialization error';
          await nativeRendererSyncTextLayers([]).catch(() => {});
          await nativeRendererCloseOutput().catch(() => {});
          await nativeSetPreferredMediaBackend('webview2-html5');
        }
      }

      try {
        const opened = await nativeOpenOutputWindow(
          targetMonitorId,
          settings.width,
          settings.height,
          true,
          settings.outputAlwaysOnTop !== false
        );
        if (opened) {
          d3d11OutputActiveRef.current = false;
          d3d11VisualizerReadyRef.current = false;
          d3d11TextReadyRef.current = false;
          d3d11TextErrorRef.current = null;
          d3d11TextSigRef.current = '';
          d3d11TextHadLayersRef.current = false;
          setD3d11OutputActive(false);
          setD3d11VisualizerReady(false);
          setD3d11TextReady(false);
          nativeOutputActiveRef.current = true;
          outputOpenRef.current = true;
          setNativeOutputActive(true);
          setOutputOpen(true);
          engine.pushSyncSnapshot(true);
          window.setTimeout(() => {
            if (nativeOutputActiveRef.current) engine.pushSyncSnapshot(true);
          }, 250);
          window.setTimeout(() => {
            if (nativeOutputActiveRef.current) engine.pushSyncSnapshot(true);
          }, 750);
          const hasCamera = engine.getLayers().some((l) => l.mediaType === 'camera' && l.enabled);
          if (d3d11FallbackReason) {
            showStatus(
              nonNativeImageVisible
                ? `Direct3D 11 skipped (${d3d11FallbackReason})`
                : `Direct3D 11 unavailable (${d3d11FallbackReason}) — fell back to WebView2 Output`,
              6500
            );
          } else if (hasCamera) {
            showStatus(
              'Output opened — note: live camera layers display in Preview only on multi-window Output',
              6000
            );
          } else if (fellBackToPrimary) {
            showStatus(
              'Selected display unavailable — Output opened on available display (press Esc to close)',
              4500
            );
          } else {
            showStatus('Output opened on selected display (press Esc to close)', 3500);
          }
          return true;
        }
      } catch (err) {
        showStatus(
          err instanceof Error
            ? `Output window error: ${err.message} (click Open Output to retry)`
            : 'Failed to open output window (click Open Output to retry)',
          5000
        );
        return false;
      }
    }

    outputOpenRef.current = true;
    setOutputOpen(true);
    window.setTimeout(() => {
      if (outputOpenRef.current) {
        outputOverlayRef.current?.requestFullscreen?.().catch(() => {});
      }
    }, 30);
    showStatus('Fullscreen output active (press Esc to exit)', 3000);
    return true;
  }, [settings, engine, showStatus]);

  const performCloseOutput = useCallback(async (): Promise<boolean> => {
    let closeFailed = false;
    if (d3d11OutputActiveRef.current) {
      d3d11IpcQueueRef.current.invalidate();
      try {
        await d3d11IpcQueueRef.current.enqueueForce(async () => {
          await nativeRendererSyncVisualizers([]).catch(() => {});
          await nativeRendererSyncTextLayers([]).catch(() => {});
          await nativeRendererCloseOutput();
          await nativeStopMultiLayers().catch(() => {});
          await nativeEngineControl({ type: 'stop' }).catch(() => {});
          await nativeSetPreferredMediaBackend('webview2-html5').catch(() => {});
        });
      } catch (err) {
        closeFailed = true;
        showStatus(
          err instanceof Error
            ? `Could not close Direct3D 11 output: ${err.message}`
            : 'Could not close Direct3D 11 output',
          5000
        );
      } finally {
        d3d11SyncCacheRef.current = createD3d11SyncCache();
        d3d11MultiLayerSigRef.current = '';
        d3d11OutputActiveRef.current = false;
        d3d11VisualizerReadyRef.current = false;
        d3d11VisualizerHadLayersRef.current = false;
        d3d11VisualizerLastSentAtRef.current = 0;
        d3d11TextReadyRef.current = false;
        d3d11TextErrorRef.current = null;
        d3d11TextSigRef.current = '';
        d3d11TextHadLayersRef.current = false;
        d3d11ImageFallbackRef.current = false;
        nativeOutputActiveRef.current = false;
        setD3d11OutputActive(false);
        setD3d11VisualizerReady(false);
        setD3d11TextReady(false);
        setNativeOutputActive(false);
      }
    } else if (nativeOutputActiveRef.current) {
      try {
        await nativeCloseOutputWindow();
        nativeOutputActiveRef.current = false;
        setNativeOutputActive(false);
      } catch (err) {
        closeFailed = true;
        showStatus(
          err instanceof Error
            ? `Could not close output window: ${err.message} (press Esc in Output or retry)`
            : 'Could not close output window (press Esc in Output or retry)',
          5000
        );
      }
    }
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen?.();
      } catch {
        // Ignore browser fullscreen exit rejection when already detached
      }
    }
    if (closeFailed) {
      return false;
    }
    outputOpenRef.current = false;
    setOutputOpen(false);
    return true;
  }, [showStatus]);

  const openOutput = useCallback(async () => {
    await outputControllerRef.current.request('open', {
      open: performOpenOutput,
      close: performCloseOutput,
      isCurrentlyOpen: () => outputOpenRef.current,
    });
  }, [performOpenOutput, performCloseOutput]);

  const closeOutput = useCallback(async () => {
    await outputControllerRef.current.request('close', {
      open: performOpenOutput,
      close: performCloseOutput,
      isCurrentlyOpen: () => outputOpenRef.current,
    });
  }, [performOpenOutput, performCloseOutput]);

  const toggleOutput = useCallback(() => {
    if (outputOpenRef.current) void closeOutput();
    else void openOutput();
  }, [closeOutput, openOutput]);

  const handleSaveSettings = useCallback(
    (rawNext: OutputSettings) => {
      const next = sanitizeOutputSettings(rawNext);
      setSettings(next);
      setFadeMs(next.defaultTransitionMs);
      engine.setOutputConfig(next.width, next.height, next.fitMode);
      engine.setOutputMapping(next.outputMapping);
      engine.setPerformanceMode(next.performanceMode ?? 'auto');
      engine.setMaxLayers(next.maxLayers);
      engine.setFadeMs(next.defaultTransitionMs);
      saveLocalPreferences(next);
      void nativeSavePreferences(next);
      if (isTauriRuntime()) {
        const syncedPerms = normalizePermissions(next.permissions);
        void nativeSetMediaPermissionPolicy('camera', syncedPerms.camera);
        void nativeSetMediaPermissionPolicy('mic', syncedPerms.mic);
        void nativeSetMediaPermissionPolicy('midi', syncedPerms.midi);
        const nextMode = normalizeComputeMode(next.computeMode);
        if (nextMode !== normalizeComputeMode(settingsRef.current.computeMode)) {
          d3d11SyncCacheRef.current = createD3d11SyncCache();
          void nativeSetComputeMode(nextMode);
        }
        if (next.outputEngine !== settingsRef.current.outputEngine) {
          d3d11SyncCacheRef.current = createD3d11SyncCache();
        }
      }
      const prevSettings = settingsRef.current;
      const nextPerms = normalizePermissions(next.permissions);
      if (nextPerms.midi === 'deny' && midiConnected) {
        midiRef.current.disconnect();
        setMidiConnected(false);
        setMidiInputs([]);
        setMidiLearningTarget(null);
      }
      if (nextPerms.mic === 'deny' && audioReactOn) {
        setAudioReactOn(false);
        setActiveAudioLabel(null);
      } else if (audioReactOn) {
        audioReactRef.current.setSensitivity(
          normalizeAudioSensitivity(next.audioInputSensitivity)
        );
        const prevDev = prevSettings.audioInputDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID;
        const nextDev = next.audioInputDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID;
        if (prevDev !== nextDev) {
          void audioReactRef.current
            .start({
              deviceId: nextDev,
              sensitivity: normalizeAudioSensitivity(next.audioInputSensitivity),
            })
            .then((res) => {
              setActiveAudioLabel(res.label);
              showStatus(`Switched audio input to ${res.label}`, 2500);
            })
            .catch((err) => {
              setAudioReactOn(false);
              setActiveAudioLabel(null);
              void openAudioInputPrompt(describeAudioInputError(err));
            });
        }
      }
      showStatus('Settings saved', 2500);
    },
    [audioReactOn, engine, midiConnected, openAudioInputPrompt, showStatus]
  );

  const handleSaveShortcuts = useCallback((next: Record<ShortcutActionName, string>) => {
    setShortcuts(next);
    saveShortcuts(next);
  }, []);

  const cycleGridSize = useCallback(() => {
    const order: GridSize[] = ['compact', 'normal', 'large'];
    const nextSize = order[(order.indexOf(settings.gridSize) + 1) % order.length];
    const next = { ...settings, gridSize: nextSize };
    setSettings(next);
    saveLocalPreferences(next);
    void nativeSavePreferences(next);
  }, [settings]);

  const reorderClipInDeck = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    setDecks((prev) =>
      prev.map((d) => {
        if (d.id !== activeDeck.id) return d;
        const list = [...d.clips];
        const fromIdx = list.findIndex((c) => c.id === fromId);
        const toIdx = list.findIndex((c) => c.id === toId);
        if (fromIdx < 0 || toIdx < 0) return d;
        const [moved] = list.splice(fromIdx, 1);
        list.splice(toIdx, 0, moved);
        return { ...d, clips: list };
      })
    );
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const actions: Record<ShortcutActionName, () => void> = {
      'Play / pause layer': () => {
        if (selectedLayerId) engine.togglePlayPause(selectedLayerId);
      },
      'Import media': () => void handleImportFilesClick(),
      'Save project': () => saveProject(false),
      'Save project as': () => saveProject(true),
      'Open project': openProject,
      'New project': newProject,
      'Remove clip': () => {
        if (selectedClipId && activeDeck) removeClip(activeDeck.id, selectedClipId);
      },
      'Exit fullscreen output': () => void closeOutput(),
      'Toggle fullscreen output': toggleOutput,
      'Blackout output': () => {
        const next = !engine.getBlackout();
        engine.setBlackout(next);
        showStatus(next ? 'Blackout active' : 'Output restored', next ? 0 : 2500);
      },
      'New deck': () => addDeck(),
      'Stop all layers': () => engine.stopAll(),
      'Pause all': () => engine.pauseAll(),
      'Resume all': () => engine.resumeAll(),
      'Master mute': () => engine.setMasterMute(!engine.getMasterMute()),
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (
        settingsOpen ||
        templatesOpen ||
        midiDialogOpen ||
        cameraDialogOpen ||
        Boolean(pendingPermission) ||
        Boolean(audioInputPrompt)
      ) {
        return;
      }
      const seq = eventToKeyString(e);
      if (!seq) return;
      const norm = normalizeKeyString(seq);

      if (normalizeKeyString(shortcuts['Blackout output']) === norm) {
        const targetEl = e.target as HTMLElement | null;
        const tag = targetEl?.tagName;
        if (
          tag !== 'INPUT' &&
          tag !== 'TEXTAREA' &&
          tag !== 'SELECT' &&
          !targetEl?.isContentEditable
        ) {
          e.preventDefault();
          actions['Blackout output']();
          return;
        }
      }

      if (dialog) return;

      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (isTyping && !e.ctrlKey && !e.metaKey) return;

      const resolvedKey = resolveEventKey(e);
      const resolvedLower = resolvedKey.toLowerCase();

      if (!isTyping && (e.ctrlKey || e.metaKey) && resolvedLower === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (!isTyping && (e.ctrlKey || e.metaKey) && resolvedLower === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && RESERVED_KEYS.has(resolvedKey)) {
        const idx = parseInt(resolvedKey, 10) - 1;
        const clip = activeDeck.clips[idx];
        if (clip) {
          e.preventDefault();
          setSelectedClipId(clip.id);
          triggerClip(clip);
        }
        return;
      }

      for (const name of Object.keys(actions) as ShortcutActionName[]) {
        const binding = shortcuts[name];
        if (binding && normalizeKeyString(binding) === norm) {
          e.preventDefault();
          actions[name]();
          return;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    shortcuts,
    settingsOpen,
    templatesOpen,
    midiDialogOpen,
    cameraDialogOpen,
    pendingPermission,
    audioInputPrompt,
    dialog,
    selectedLayerId,
    selectedClipId,
    activeDeck,
    engine,
    handleImportFilesClick,
    saveProject,
    openProject,
    newProject,
    removeClip,
    closeOutput,
    toggleOutput,
    addDeck,
    triggerClip,
    handleUndo,
    handleRedo,
    showStatus,
  ]);

  // Wire Web MIDI controller messages to live actions and MIDI Learn
  useEffect(() => {
    midiRef.current.setHandlers(
      (ev) => {
        if (midiLearningTarget) {
          const friendlyLabel =
            MIDI_TARGETS.find((t) => t.target === midiLearningTarget)?.label ?? midiLearningTarget;
          const entry: MidiMapping = {
            id: uid(),
            target: midiLearningTarget,
            label: friendlyLabel,
            type: ev.type,
            channel: ev.channel,
            number: ev.number,
          };
          setMidiMappings((prev) => {
            const next = [...prev.filter((m) => m.target !== midiLearningTarget), entry];
            saveMidiMappings(next);
            return next;
          });
          setMidiLearningTarget(null);
          showStatus(`Mapped MIDI ${ev.type.toUpperCase()} Ch ${ev.channel} #${ev.number}`, 2500);
          return;
        }
        const match = midiMappings.find(
          (m) => m.type === ev.type && m.channel === ev.channel && m.number === ev.number
        );
        if (!match) return;

        if (match.target === 'flash') {
          setFlashActive(ev.pressed);
          engine.setFlash(ev.pressed);
        } else if (match.target === 'masterOpacity') {
          engine.setMasterOpacity(Math.round(ev.value * 100));
        } else if (match.target === 'masterVolume') {
          engine.setMasterVolume(Math.round(ev.value * 100));
        } else if (match.target === 'layerOpacity' && selectedLayerId) {
          engine.updateLayer(selectedLayerId, { opacity: Math.round(ev.value * 100) });
        } else if (match.target === 'layerSpeed' && selectedLayerId) {
          engine.updateLayer(selectedLayerId, { speed: Math.round((0.25 + ev.value * 1.75) * 100) / 100 });
        } else if (ev.pressed) {
          if (match.target === 'blackout') engine.setBlackout(!engine.getBlackout());
          else if (match.target === 'stopAll') engine.stopAll();
          else if (match.target === 'pauseAll') engine.pauseAll();
          else if (match.target === 'resumeAll') engine.resumeAll();
          else if (match.target.startsWith('clip:')) {
            const idx = parseInt(match.target.slice(5), 10) - 1;
            const clip = activeDeck.clips[idx];
            if (clip) {
              setSelectedClipId(clip.id);
              triggerClip(clip);
            }
          }
        }
      },
      (inputs) => {
        setMidiInputs(inputs);
        setMidiConnected(inputs.length > 0);
      }
    );
  }, [midiLearningTarget, midiMappings, selectedLayerId, activeDeck, engine, triggerClip, showStatus]);

  // Export portable Collect Media ZIP bundle (show.json + available media files + README).
  // Note: built in memory as a STORE-mode ZIP32 archive (not disk-streaming) with strict
  // preflight size estimation, a cumulative running byte cap, progress updates, and cleanup.
  const handleExportShowZip = useCallback(async () => {
    if (exportInProgressRef.current) {
      showStatus('An export is already in progress…', 2500);
      return;
    }

    const preflight = preflightZipExport(
      media.map((m) => ({ name: getFileName(m.path), sizeBytes: m.sizeBytes })),
      { maxBytes: DEFAULT_MAX_ZIP_BYTES }
    );
    if (!preflight.ok) {
      const msg = preflight.error ?? 'Show bundle exceeds the safe in-memory ZIP export limit.';
      showStatus(`Export blocked: ${msg}`, 6000);
      setDialog({
        kind: 'notice',
        title: 'Show bundle too large for in-memory ZIP',
        message: msg,
      });
      return;
    }

    if (preflight.warning) {
      showStatus(preflight.warning, 4000);
    } else {
      showStatus('Preparing show archive…', 0);
    }

    exportInProgressRef.current = true;
    const controller = new AbortController();
    exportAbortRef.current = controller;

    const encoder = new TextEncoder();
    const entries: Array<{ name: string; data: Uint8Array }> = [];
    const usedNames = new Set<string>();
    const pathRewrite = new Map<string, string>();
    let skipped = 0;
    let runningBytes = 0;
    const maxBytes = preflight.maxBytes;

    try {
      for (let idx = 0; idx < media.length; idx += 1) {
        if (controller.signal.aborted) {
          throw new Error('Show export was cancelled.');
        }
        const asset = media[idx];
        const url = mediaUrlMapRef.current.get(asset.path) || asset.url;
        if (!url) {
          skipped += 1;
          continue;
        }
        const fileLabel = getFileName(asset.path);
        showStatus(
          `Packing ${idx + 1}/${media.length}: ${fileLabel} (${formatBytes(runningBytes)} used)…`,
          0
        );
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) throw new Error('fetch failed');
          const headerLen = Number(res.headers.get('content-length') || '0');
          if (Number.isFinite(headerLen) && headerLen > 0 && runningBytes + headerLen > maxBytes) {
            controller.abort();
            throw new RangeError(
              `Bundle would exceed the ${formatBytes(maxBytes)} in-memory safety limit while packing "${fileLabel}". Save show.json next to your media folder instead.`
            );
          }
          const buf = new Uint8Array(await res.arrayBuffer());
          if (runningBytes + buf.byteLength > maxBytes) {
            controller.abort();
            throw new RangeError(
              `Bundle exceeded the ${formatBytes(maxBytes)} in-memory safety limit while packing "${fileLabel}". Save show.json next to your media folder instead.`
            );
          }
          const safeName = sanitizeArchiveFilename(fileLabel);
          let entryName = `media/${safeName}`;
          let counter = 1;
          while (usedNames.has(entryName)) {
            const ext = getExtension(safeName);
            const base = stripExtension(safeName);
            entryName = `media/${base}_${counter}${ext}`;
            counter += 1;
          }
          usedNames.add(entryName);
          entries.push({ name: entryName, data: buf });
          runningBytes += buf.byteLength;
          pathRewrite.set(asset.path, entryName);
        } catch (fileErr) {
          if (fileErr instanceof RangeError || controller.signal.aborted) {
            throw fileErr;
          }
          skipped += 1;
        }
      }

      if (controller.signal.aborted) {
        throw new Error('Show export was cancelled.');
      }

      const baseData = serializeProject(
        projectName,
        media.map((m) => ({ ...m, path: pathRewrite.get(m.path) ?? m.path })),
        decks.map((d) => ({
          ...d,
          clips: d.clips.map((c) => ({ ...c, path: pathRewrite.get(c.path) ?? c.path })),
        })),
        layers.map((l) => ({ ...l, path: pathRewrite.get(l.path) ?? l.path })),
        parallel,
        masterOpacity,
        masterVolume,
        masterMute,
        fadeMs,
        settings
      );
      const showJsonBytes = encoder.encode(JSON.stringify(baseData, null, 2));
      const readmeBytes = encoder.encode(
        `VJexa Show Bundle (${projectName})\n` +
          `Generated with VJexa v${APP_DISPLAY_VERSION}\n\n` +
          `Extract this ZIP on any Windows PC, open show.json in VJexa, and relink any file inside ./media if prompted.\n`
      );
      entries.unshift({ name: 'show.json', data: showJsonBytes });
      entries.push({ name: 'README.txt', data: readmeBytes });

      showStatus(`Finalizing ZIP (${entries.length - 2} media files, ${formatBytes(runningBytes)})…`, 0);
      const blob = createZipBlob(entries, { maxBytes });
      const zipBase = projectName.replace(/\.json$/i, '') || 'vjexa-show';
      triggerBlobDownload(blob, `${sanitizeArchiveFilename(zipBase)}-bundle.zip`);
      showStatus(
        skipped > 0
          ? `Exported bundle (${entries.length - 2} media files · ${skipped} skipped)`
          : `Exported show bundle (${entries.length - 2} media files)`,
        4500
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to build show archive.';
      showStatus(`Export failed: ${msg}`, 6000);
      if (!controller.signal.aborted || err instanceof RangeError) {
        setDialog({
          kind: 'notice',
          title: 'Export failed',
          message: msg,
        });
      }
    } finally {
      // Release buffered file arrays immediately after download handoff, failure, or cancellation
      entries.length = 0;
      usedNames.clear();
      pathRewrite.clear();
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      exportInProgressRef.current = false;
    }
  }, [
    media,
    decks,
    layers,
    parallel,
    masterOpacity,
    masterVolume,
    masterMute,
    fadeMs,
    settings,
    projectName,
    showStatus,
  ]);

  const orderedLayersTopFirst = useMemo(
    () => [...layers].sort((a, b) => b.zIndex - a.zIndex),
    [layers]
  );

  const layerStateByClipId = useMemo(() => {
    const map = new Map<string, LayerState>();
    for (const l of layers) {
      if (l.clipId && !l.fadingOut) map.set(l.clipId, l);
    }
    return map;
  }, [layers]);

  const thumbnailByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of media) {
      if (m.thumbnail) map.set(m.path, m.thumbnail);
    }
    for (const d of decks) {
      for (const c of d.clips) {
        if (c.thumbnail && !map.has(c.path)) map.set(c.path, c.thumbnail);
      }
    }
    return map;
  }, [media, decks]);

  const perfProfile = useMemo(
    () => resolvePerformanceProfile(settings.performanceMode),
    [settings.performanceMode]
  );

  const previewConfig = useMemo(
    () =>
      resolvePreviewConfig({
        outputOpen,
        ecoPreviewWhileOutputOpen: settings.ecoPreviewWhileOutputOpen,
        width: settings.width,
        height: settings.height,
        profile: perfProfile,
      }),
    [outputOpen, settings.ecoPreviewWhileOutputOpen, settings.width, settings.height, perfProfile]
  );

  const deckGridRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const suppressNextClickRef = useRef(false);
  const internalDragStartRef = useRef<{
    kind: 'asset' | 'clip';
    id: string;
    label: string;
    startX: number;
    startY: number;
    pointerId: number;
    active: boolean;
  } | null>(null);
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const addAssetToDeckRef = useRef(addAssetToDeck);
  addAssetToDeckRef.current = addAssetToDeck;
  const reorderClipInDeckRef = useRef(reorderClipInDeck);
  reorderClipInDeckRef.current = reorderClipInDeck;
  const importNativePathsRef = useRef(importNativePaths);
  importNativePathsRef.current = importNativePaths;

  // Native Windows Tauri v2 OS file & folder drag-and-drop (`tauri://drag-*`)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return subscribeNativeFileDrop({
      onEnter: () => setIsDraggingFiles(true),
      onLeave: () => setIsDraggingFiles(false),
      onDrop: (paths) => {
        setIsDraggingFiles(false);
        void nativeExpandMediaPaths(paths).then((expanded) => {
          if (expanded.length === 0) {
            showStatus('No supported media files found in dropped item(s)', 4500);
            return;
          }
          void importNativePathsRef.current(expanded);
        });
      },
    });
  }, [showStatus]);

  // Pointer-based internal drag-and-drop (works seamlessly in Tauri v2 WebView2 & browsers)
  useEffect(() => {
    const isInsideDeck = (x: number, y: number): boolean => {
      const rect = deckGridRef.current?.getBoundingClientRect();
      if (!rect) return false;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };

    const getClipIdAt = (x: number, y: number): string | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null;
      return el?.closest?.('[data-clip-id]')?.getAttribute('data-clip-id') ?? null;
    };

    const cancelDrag = () => {
      internalDragStartRef.current = null;
      setInternalDrag(null);
    };

    const onPointerMove = (e: PointerEvent) => {
      const st = internalDragStartRef.current;
      if (!st || e.pointerId !== st.pointerId) return;
      if (!st.active) {
        const dx = e.clientX - st.startX;
        const dy = e.clientY - st.startY;
        if (Math.hypot(dx, dy) < 6) return;
        st.active = true;
      }
      const overDeck = isInsideDeck(e.clientX, e.clientY);
      const overClipId = st.kind === 'clip' ? getClipIdAt(e.clientX, e.clientY) : null;
      setInternalDrag({
        kind: st.kind,
        id: st.id,
        label: st.label,
        x: e.clientX,
        y: e.clientY,
        overDeck,
        overClipId: overClipId && overClipId !== st.id ? overClipId : null,
      });
    };

    const onPointerUp = (e: PointerEvent) => {
      const st = internalDragStartRef.current;
      if (!st || e.pointerId !== st.pointerId) return;
      internalDragStartRef.current = null;
      if (!st.active) {
        setInternalDrag(null);
        return;
      }

      // Suppress the synthetic click event fired right after releasing a drag
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);

      if (st.kind === 'asset' && isInsideDeck(e.clientX, e.clientY)) {
        const asset = mediaRef.current.find((m) => m.id === st.id);
        if (asset) addAssetToDeckRef.current(asset);
      } else if (st.kind === 'clip') {
        const targetClipId = getClipIdAt(e.clientX, e.clientY);
        if (targetClipId && targetClipId !== st.id) {
          reorderClipInDeckRef.current(st.id, targetClipId);
        }
      }
      setInternalDrag(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && internalDragStartRef.current) {
        cancelDrag();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('blur', cancelDrag);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleSelectAndTriggerClip = useCallback(
    (clip: Clip) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      setSelectedClipId(clip.id);
      triggerClip(clip);
    },
    [triggerClip]
  );

  const handleContextMenuClip = useCallback(
    (e: MouseEvent, clip: Clip, deckId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setWorkspaceContextMenu(null);
      setMediaContextMenu(null);
      setDeckContextMenu(null);
      setSelectedClipId(clip.id);
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        clip,
        deckId,
      });
    },
    []
  );

  const handleContextMenuWorkspace = useCallback((e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-clip-id]')) return;
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setMediaContextMenu(null);
    setDeckContextMenu(null);
    setWorkspaceContextMenu({ x: e.clientX, y: e.clientY });
  }, []);

  const handleContextMenuAsset = useCallback((e: MouseEvent, asset: MediaAsset) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setWorkspaceContextMenu(null);
    setDeckContextMenu(null);
    setMediaContextMenu({ x: e.clientX, y: e.clientY, asset });
  }, []);

  const handleContextMenuDeck = useCallback((e: MouseEvent, deck: Deck) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setWorkspaceContextMenu(null);
    setMediaContextMenu(null);
    setDeckContextMenu({ x: e.clientX, y: e.clientY, deck });
  }, []);

  const handlePointerStartAsset = useCallback((e: ReactPointerEvent, asset: MediaAsset) => {
    internalDragStartRef.current = {
      kind: 'asset',
      id: asset.id,
      label: asset.name,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
      active: false,
    };
  }, []);

  const handlePointerStartClip = useCallback((e: ReactPointerEvent, clip: Clip) => {
    internalDragStartRef.current = {
      kind: 'clip',
      id: clip.id,
      label: clip.name,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
      active: false,
    };
  }, []);

  const seekDisplayMs = seekDraftMs ?? selectedLayer?.positionMs ?? 0;
  const seekMaxMs = selectedLayer?.durationMs ?? 0;

  return (
    <div
      className={`flex h-screen w-screen flex-col bg-vj-canvas text-vj-text overflow-hidden select-none${perfProfile.disableHeavyCss ? ' vj-perf-low' : ''}`}
      onDragEnter={(e) => {
        if (!isTauriRuntime() && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          dragDepthRef.current += 1;
          setIsDraggingFiles(true);
        }
      }}
      onDragOver={(e) => {
        if (!isTauriRuntime() && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          if (!isDraggingFiles) setIsDraggingFiles(true);
        }
      }}
      onDragLeave={() => {
        if (!isTauriRuntime() && dragDepthRef.current > 0) {
          dragDepthRef.current -= 1;
          if (dragDepthRef.current === 0) setIsDraggingFiles(false);
        }
      }}
      onDrop={(e) => {
        if (isTauriRuntime()) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        if (e.dataTransfer.files?.length > 0) {
          importFiles(Array.from(e.dataTransfer.files));
        }
      }}
    >
      {/* Hidden GPU media decoder host */}
      <div
        ref={hiddenHostRef}
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 right-0 h-16 w-28 overflow-hidden opacity-[0.01] [transform:translate3d(0,0,0)]"
      />

      {/* File inputs (web fallback / relinking) */}
      <input
        ref={importFilesRef}
        type="file"
        multiple
        accept={ACCEPT_MEDIA_ATTR}
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          importFiles(files);
        }}
      />
      <input
        ref={importFolderRef}
        type="file"
        multiple
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) {
            const firstRel = files[0].webkitRelativePath || '';
            const folderName = firstRel.split('/')[0] || 'Imported folder';
            importFiles(files, undefined, folderName);
          }
        }}
      />
      <input
        ref={openProjectRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void handleOpenProjectFile(file);
        }}
      />
      <input
        ref={relinkFileRef}
        type="file"
        accept={ACCEPT_MEDIA_ATTR}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          const path = relinkTargetPathRef.current;
          relinkTargetPathRef.current = null;
          if (file && path) handleRelinkFile(file, path);
        }}
      />

      {/* Remote Announcements Banner */}
      <AnnouncementBar
        announcements={activeAnnouncements}
        onDismiss={(id) => setDismissedAnnouncementIds(dismissAnnouncementId(id))}
      />

      {/* Crash Recovery Banner */}
      {recoveryCandidate && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-vj-secondary-border bg-vj-secondary-soft px-4 py-1.5 text-[12px] text-vj-warning-pale"
        >
          <span className="min-w-0 truncate">
            Recovered unsaved session: <strong className="font-semibold text-vj-text">{formatProjectDisplayName(recoveryCandidate.projectName)}</strong>{' '}
            <span className="font-mono text-[11px] tabular-nums text-vj-secondary-text">
              · {new Date(recoveryCandidate.savedAt).toLocaleString()}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const candidate = recoveryCandidate;
                setRecoveryCandidate(null);
                void applyProjectData(candidate.data, candidate.projectName, candidate.projectPath);
              }}
              className="vj-btn vj-btn-sm vj-btn-primary"
            >
              <RotateCcw className="h-3 w-3" />
              Restore
            </button>
            <button
              type="button"
              onClick={() => {
                clearAutosave();
                setRecoveryCandidate(null);
              }}
              className="vj-btn vj-btn-sm border border-vj-secondary-border bg-transparent text-vj-warning-pale hover:bg-vj-surface-elevated"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Top Toolbar */}
      <header className="relative flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-vj-border bg-vj-surface-dim px-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-4 sm:px-4">
        <div className="vj-brand-line pointer-events-none absolute inset-x-0 top-0 h-[2px] opacity-90" />

        {/* Brand + Project Name */}
        <div className="flex min-w-0 items-center gap-2 sm:justify-self-start sm:gap-2.5">
          <button
            type="button"
            onClick={() => setShowLibrary((v) => !v)}
            aria-pressed={showLibrary}
            aria-label={showLibrary ? 'Hide media library' : 'Show media library'}
            title={showLibrary ? 'Hide media library' : 'Show media library'}
            className={`vj-icon-btn ${
              showLibrary
                ? 'border-vj-border-strong bg-vj-surface-elevated text-vj-text'
                : 'text-vj-text-muted'
            }`}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <div className="flex shrink-0 items-center gap-2 pl-0.5">
            <img src="/assets/logo.png" alt="VJexa" className="h-7 w-7 rounded-md object-contain" />
            <span className="text-[15px] font-bold tracking-tight text-vj-text whitespace-nowrap">
              VJexa
            </span>
          </div>
          <span className="hidden text-vj-border-strong sm:inline" aria-hidden="true">
            /
          </span>
          <button
            type="button"
            onClick={() =>
              setDialog({
                kind: 'input',
                title: 'Rename project',
                label: 'Project name',
                initialValue: formatProjectDisplayName(projectName),
                onConfirm: (v) => {
                  const clean = v.trim();
                  if (!clean) return;
                  setProjectName(/\.json$/i.test(clean) ? clean : `${clean}.json`);
                },
              })
            }
            className="hidden h-8 min-w-0 max-w-[148px] items-center truncate rounded-md px-2 text-[13px] font-medium text-vj-text-secondary transition-colors hover:bg-vj-surface-elevated hover:text-vj-text sm:inline-flex lg:max-w-[240px] cursor-pointer"
            title="Click to rename project"
          >
            <span className="truncate">
              {formatProjectDisplayName(projectName)}
              {isDirty ? ' *' : ''}
            </span>
          </button>
        </div>

        {/* Center Actions — grouped with hairline dividers */}
        <nav aria-label="Project controls" className="flex shrink-0 items-center gap-1 sm:justify-self-center">
          <div className="hidden items-center gap-0.5 sm:flex">
            <button
              type="button"
              disabled={undoStack.length === 0}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
              onClick={handleUndo}
              className="vj-icon-btn"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
              onClick={handleRedo}
              className="vj-icon-btn"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <span className="vj-divider-v mx-1 hidden sm:inline-block" aria-hidden="true" />
          {[
            { label: 'New', icon: FilePlus2, onClick: newProject, title: 'New project / templates / recent (Ctrl+N)' },
            { label: 'Open', icon: FolderOpen, onClick: openProject, title: 'Open project (Ctrl+O)' },
            { label: 'Save', icon: Save, onClick: () => saveProject(false), title: 'Save project (Ctrl+S)' },
            { label: 'Pack', icon: Archive, onClick: () => void handleExportShowZip(), title: 'Collect Media & export portable ZIP bundle' },
          ].map((btn) => {
            const Icon = btn.icon;
            return (
              <button
                key={btn.label}
                type="button"
                title={btn.title}
                aria-label={btn.label}
                onClick={btn.onClick}
                className="vj-btn vj-btn-ghost px-2 lg:px-2.5"
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{btn.label}</span>
              </button>
            );
          })}
          <span className="vj-divider-v mx-1 hidden md:inline-block" aria-hidden="true" />
          {[
            { label: 'MIDI', icon: Sliders, onClick: () => setMidiDialogOpen(true), title: 'Configure MIDI controller & mappings' },
            { label: 'Settings', icon: Settings, onClick: () => setSettingsOpen(true), title: 'Settings, shortcuts & engine diagnostics' },
          ].map((btn) => {
            const Icon = btn.icon;
            const activeMidi = btn.label === 'MIDI' && midiConnected;
            return (
              <button
                key={btn.label}
                type="button"
                title={btn.title}
                aria-label={btn.label}
                onClick={btn.onClick}
                className={`vj-btn px-2 lg:px-2.5 ${
                  activeMidi
                    ? 'border border-vj-primary-border bg-vj-primary-soft text-vj-primary-text'
                    : 'vj-btn-ghost'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">{btn.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Primary Output Control */}
        <div className="flex shrink-0 items-center gap-2 sm:justify-self-end">
          <button
            type="button"
            aria-pressed={outputOpen}
            onClick={toggleOutput}
            title={outputOpen ? 'Close Output' : 'Open Output'}
            className={`vj-btn px-2.5 sm:px-3.5 ${
              outputOpen
                ? 'border border-vj-primary bg-vj-primary-soft font-semibold text-vj-primary-text hover:bg-vj-primary-border/40'
                : 'vj-btn-primary'
            }`}
          >
            {outputOpen ? <MonitorOff className="h-3.5 w-3.5" /> : <Monitor className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{outputOpen ? 'Close Output' : 'Open Output'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            aria-pressed={showInspector}
            aria-label={showInspector ? 'Hide preview and layers' : 'Show preview and layers'}
            title={showInspector ? 'Hide preview and layers' : 'Show preview and layers'}
            className={`vj-icon-btn ${
              showInspector
                ? 'border-vj-border-strong bg-vj-surface-elevated text-vj-text'
                : 'text-vj-text-muted'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main 3-Pane Studio Workspace */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Media Library */}
        <aside
          aria-label="Media library"
          className={`${
            showLibrary ? 'flex' : 'hidden'
          } w-[228px] shrink-0 flex-col border-r border-vj-border bg-vj-surface lg:w-[252px] xl:w-[272px] max-md:fixed max-md:top-[52px] max-md:bottom-[28px] max-md:left-0 max-md:z-30 max-md:w-[min(284px,86vw)] max-md:shadow-2xl`}
        >
          <div className="border-b border-vj-border p-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleImportFilesClick()}
                className="vj-btn vj-btn-secondary w-full hover:border-vj-primary hover:bg-vj-primary-soft"
              >
                <Upload className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
                Import
              </button>
              <button
                type="button"
                onClick={() => void handleImportFolderClick()}
                className="vj-btn vj-btn-secondary w-full hover:border-vj-secondary hover:bg-vj-secondary-soft"
              >
                <FolderInput className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
                Folder
              </button>
              <button
                type="button"
                onClick={addLiveTextLayer}
                className="vj-btn vj-btn-secondary w-full hover:border-vj-primary hover:bg-vj-primary-soft"
              >
                <Type className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
                Text
              </button>
              <button
                type="button"
                onClick={() => setCameraDialogOpen(true)}
                className="vj-btn vj-btn-secondary w-full hover:border-vj-secondary hover:bg-vj-secondary-soft"
              >
                <Video className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
                Camera
              </button>
              <button
                type="button"
                onClick={addLiveVisualizer}
                className="vj-btn vj-btn-secondary col-span-2 w-full hover:border-vj-primary hover:bg-vj-primary-soft"
              >
                <Activity className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
                Live Visualizer
              </button>
            </div>
          </div>

          <div className="space-y-2 border-b border-vj-border p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-vj-text-muted" />
              <input
                type="text"
                aria-label="Search media library"
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder="Search media..."
                className="vj-input pl-8 pr-7"
              />
              {sidebarSearch && (
                <button
                  type="button"
                  onClick={() => setSidebarSearch('')}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-vj-text-muted hover:bg-vj-surface-elevated hover:text-vj-text cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-4 gap-1 rounded-md border border-vj-border bg-vj-canvas p-1">
              {(['all', 'video', 'image', 'audio'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={mediaTypeFilter === mode}
                  onClick={() => setMediaTypeFilter(mode)}
                  className={`h-6 rounded text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                    mediaTypeFilter === mode
                      ? 'bg-vj-primary-soft text-vj-primary-text'
                      : 'text-vj-text-muted hover:text-vj-text'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Folder Tree */}
          <div className="max-h-[168px] shrink-0 overflow-y-auto border-b border-vj-border px-2.5 py-2">
            <div className="vj-section-label mb-1 px-2">Library</div>
            {[
              { id: '__ALL__', label: 'All Media', count: media.length, icon: Layers },
              {
                id: '__FAV__',
                label: 'Favorites',
                count: media.filter((m) => m.fav).length,
                icon: Star,
              },
              ...folderList.map((f) => ({
                id: f,
                label: f,
                count: media.filter((m) => m.folder === f).length,
                icon: Folder,
              })),
            ].map((item) => {
              const Icon = item.icon;
              const active = selectedFolder === item.id;
              const isFav = item.id === '__FAV__';
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedFolder(item.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-vj-primary-soft text-vj-text font-medium'
                      : 'text-vj-text-secondary hover:bg-vj-surface-elevated hover:text-vj-text'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active
                          ? isFav
                            ? 'text-vj-secondary'
                            : 'text-vj-primary'
                          : 'text-vj-text-muted'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-vj-text-muted">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Imported Media File List */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
            {filteredMedia.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <Film className="mb-2 h-6 w-6 text-vj-border-strong" />
                <p className="text-[12px] leading-relaxed text-vj-text-muted">
                  {media.length === 0
                    ? 'Import videos or images (MP4, MOV, MKV, WEBM, PNG, JPG, GIF).'
                    : 'No files match this filter.'}
                </p>
              </div>
            ) : (
              <div>
                <div className="vj-section-label mb-1.5 flex items-center justify-between px-1.5">
                  <span>Media</span>
                  <span className="font-mono text-[10px] font-normal tabular-nums text-vj-text-faint">
                    {filteredMedia.length}
                  </span>
                </div>
                <div className="space-y-1">
                {filteredMedia.map((asset) => (
                  <MediaLibraryRow
                    key={asset.id}
                    asset={asset}
                    isDragging={internalDrag?.kind === 'asset' && internalDrag.id === asset.id}
                    onAddToDeck={addAssetToDeck}
                    onPromptRelink={promptRelink}
                    onPointerStartAsset={handlePointerStartAsset}
                    onContextMenuAsset={handleContextMenuAsset}
                  />
                ))}
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Central Workspace: Deck Tabs + Clip Grid + Transport */}
        <main className="flex min-w-0 flex-1 flex-col bg-vj-canvas">
          {/* Deck Tab Bar */}
          <div className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-vj-border bg-vj-surface-dim px-3">
            <div role="tablist" aria-label="Decks" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {decks.map((d) => {
                const active = d.id === activeDeck.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveDeckId(d.id)}
                    onContextMenu={(e) => handleContextMenuDeck(e, d)}
                    onDoubleClick={() =>
                      setDialog({
                        kind: 'input',
                        title: 'Rename deck',
                        label: 'Deck name',
                        initialValue: d.name,
                        onConfirm: (v) =>
                          setDecks((prev) =>
                            prev.map((item) => (item.id === d.id ? { ...item, name: v } : item))
                          ),
                      })
                    }
                    title="Double-click to rename"
                    className={`flex h-8 shrink-0 items-center gap-2 rounded-md border px-3 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? 'border-vj-primary-border bg-vj-primary-soft text-vj-text'
                        : 'border-transparent text-vj-text-muted hover:bg-vj-surface-elevated hover:text-vj-text'
                    }`}
                  >
                    <span>{d.name}</span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        active ? 'text-vj-primary-text' : 'text-vj-text-faint'
                      }`}
                    >
                      {d.clips.length}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={cycleGridSize}
                title={`Grid size: ${settings.gridSize} (click to cycle)`}
                aria-label={`Change clip grid size (currently ${settings.gridSize})`}
                className="vj-btn vj-btn-ghost capitalize px-2"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{settings.gridSize}</span>
              </button>
              <button
                type="button"
                onClick={() => addDeck()}
                title="New deck (Ctrl+D)"
                aria-label="New deck"
                className="vj-btn vj-btn-ghost px-2 hover:text-vj-primary-text sm:px-2.5"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Deck</span>
              </button>
              <button
                type="button"
                onClick={deleteDeck}
                title="Delete current deck"
                aria-label="Delete current deck"
                className="vj-icon-btn hover:bg-vj-danger-soft hover:text-vj-danger-text"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Clip Grid Surface */}
          <div
            ref={deckGridRef}
            onContextMenu={handleContextMenuWorkspace}
            className={`min-h-0 flex-1 overflow-y-auto p-4 transition-colors ${
              isDraggingFiles || (internalDrag?.kind === 'asset' && internalDrag.overDeck)
                ? 'bg-vj-primary-soft/50 ring-1 ring-inset ring-vj-primary'
                : ''
            }`}
          >
            {activeDeck.clips.length === 0 ? (
              <div className="flex h-full w-full flex-col items-center justify-center rounded-lg border border-dashed border-vj-border-strong bg-vj-surface/60 px-6 text-center">
                <img
                  src="/assets/logo.png"
                  alt="VJexa"
                  className="mb-3 h-10 w-10 rounded-md opacity-85 object-contain"
                />
                <h2 className="mb-1 text-[15px] font-semibold tracking-tight text-vj-text">
                  {activeDeck.name} is empty
                </h2>
                <p className="mb-4 max-w-sm text-[12px] leading-relaxed text-vj-text-muted">
                  Drop videos or images directly here, drag from the Media Library, or click below to import files from disk.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleImportFilesClick()}
                    className="vj-btn vj-btn-primary vj-btn-lg"
                  >
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    Import media
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportFolderClick()}
                    className="vj-btn vj-btn-secondary vj-btn-lg hover:border-vj-secondary hover:bg-vj-secondary-soft"
                  >
                    <FolderInput className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
                    Import folder
                  </button>
                </div>
              </div>
            ) : (
              <div className={`grid gap-3 ${GRID_COLUMNS[settings.gridSize]}`}>
                {activeDeck.clips.map((clip, idx) => {
                  const activeLayer = layerStateByClipId.get(clip.id);
                  const isMissing = !availabilityByPath.get(clip.path);
                  const isSelected = selectedClipId === clip.id;
                  const stateText = isMissing
                    ? 'Missing'
                    : activeLayer
                    ? clip.mediaType === 'image'
                      ? 'Active'
                      : activeLayer.playing
                      ? 'Playing'
                      : activeLayer.ended
                      ? 'Ended'
                      : 'Paused'
                    : 'Ready';
                  const clipThumb = clip.thumbnail || thumbnailByPath.get(clip.path);

                  return (
                    <DeckClipCard
                      key={clip.id}
                      clip={clip}
                      deckId={activeDeck.id}
                      index={idx}
                      clipThumb={clipThumb}
                      gridSize={settings.gridSize}
                      isMissing={isMissing}
                      isSelected={isSelected}
                      isActive={Boolean(activeLayer)}
                      isPlayingOrImage={Boolean(
                        activeLayer && (activeLayer.playing || clip.mediaType === 'image')
                      )}
                      isDragging={internalDrag?.kind === 'clip' && internalDrag.id === clip.id}
                      isDropTarget={internalDrag?.kind === 'clip' && internalDrag.overClipId === clip.id}
                      stateText={stateText}
                      onSelectAndTrigger={handleSelectAndTriggerClip}
                      onContextMenuClip={handleContextMenuClip}
                      onPromptRelink={promptRelink}
                      onPointerStartClip={handlePointerStartClip}
                    />
                  );
                })}
              </div>
            )}
          </div>

          {/* Transport & Seek Bar */}
          <div className="shrink-0 border-t border-vj-border bg-vj-surface-dim px-3 py-2.5 sm:px-4">
            <div className="mb-2.5 flex items-center gap-3">
              <input
                type="range"
                aria-label="Seek active layer position"
                min={0}
                max={Math.max(0, seekMaxMs)}
                value={Math.min(seekDisplayMs, Math.max(0, seekMaxMs))}
                disabled={
                  !selectedLayer ||
                  (selectedLayer.mediaType !== 'video' &&
                    !(
                      selectedLayer.mediaType === 'audio' &&
                      selectedLayer.visualizerConfig?.source !== 'mic'
                    ))
                }
                onMouseDown={() => setSeekDraftMs(selectedLayer?.positionMs ?? 0)}
                onTouchStart={() => setSeekDraftMs(selectedLayer?.positionMs ?? 0)}
                onChange={(e) => {
                  const ms = Number(e.target.value);
                  setSeekDraftMs(ms);
                  if (selectedLayerId) engine.seek(selectedLayerId, ms);
                }}
                onMouseUp={() => setSeekDraftMs(null)}
                onTouchEnd={() => setSeekDraftMs(null)}
                onBlur={() => setSeekDraftMs(null)}
                className="vj-slider min-w-0 flex-1"
              />
              <span className="min-w-[82px] shrink-0 whitespace-nowrap text-right font-mono text-[11px] tabular-nums text-vj-text-secondary sm:min-w-[96px]">
                {selectedLayer?.mediaType === 'image'
                  ? 'Still image'
                  : selectedLayer?.mediaType === 'audio' &&
                    selectedLayer.visualizerConfig?.source === 'mic'
                  ? 'Live input'
                  : `${formatTimeMs(seekDisplayMs)} / ${formatTimeMs(seekMaxMs)}`}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={
                    !selectedLayer ||
                    (selectedLayer.mediaType !== 'video' &&
                      !(
                        selectedLayer.mediaType === 'audio' &&
                        selectedLayer.visualizerConfig?.source !== 'mic'
                      ))
                  }
                  onClick={() => selectedLayerId && engine.togglePlayPause(selectedLayerId)}
                  className="vj-btn vj-btn-secondary hover:border-vj-primary hover:bg-vj-primary-soft"
                >
                  {selectedLayer?.playing ? (
                    <Pause className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
                  ) : selectedLayer?.ended ? (
                    <RotateCcw className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
                  ) : (
                    <Play className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
                  )}
                  {selectedLayer?.playing ? 'Pause' : selectedLayer?.ended ? 'Replay' : 'Play'}
                </button>
                <button
                  type="button"
                  disabled={!selectedLayer}
                  onClick={() => selectedLayerId && engine.stopLayer(selectedLayerId)}
                  className="vj-btn vj-btn-secondary"
                >
                  <Square className="h-3.5 w-3.5 shrink-0" />
                  Stop layer
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => engine.pauseAll()}
                  className="vj-btn vj-btn-secondary text-vj-text-secondary hover:border-vj-secondary hover:text-vj-text"
                >
                  Pause all
                </button>
                <button
                  type="button"
                  onClick={() => engine.resumeAll()}
                  className="vj-btn vj-btn-secondary text-vj-text-secondary hover:border-vj-primary hover:text-vj-text"
                >
                  Resume all
                </button>
                <button
                  type="button"
                  onClick={() => engine.stopAll()}
                  className="vj-btn vj-btn-secondary text-vj-text-secondary hover:border-vj-danger hover:text-vj-danger-text"
                >
                  Stop all
                </button>
                <span className="vj-divider-v mx-0.5 hidden xl:inline-block" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    engine.emergencyStop();
                    showStatus('Emergency stop — blackout active', 0);
                  }}
                  className="vj-btn vj-btn-danger"
                >
                  <OctagonX className="h-3.5 w-3.5 shrink-0" />
                  Stop &amp; Blackout
                </button>
              </div>
            </div>
          </div>
        </main>

        {/* Right Panel: Pinned Preview Monitor + Scrollable Controls & Layer Inspector */}
        <aside
          aria-label="Preview and layer controls"
          className={`${
            showInspector ? 'flex' : 'hidden'
          } w-[280px] shrink-0 flex-col overflow-hidden border-l border-vj-border bg-vj-surface lg:w-[320px] xl:w-[360px] max-md:fixed max-md:top-[52px] max-md:bottom-[28px] max-md:right-0 max-md:z-30 max-md:w-[min(332px,88vw)] max-md:shadow-2xl`}
        >
          {/* Pinned Preview Monitor Section — always visible during live shows */}
          <div className="shrink-0 border-b border-vj-border bg-vj-surface p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-vj-text">Preview Monitor</span>
              <span className="font-mono text-[11px] tabular-nums text-vj-text-muted">
                {settings.width} × {settings.height}
              </span>
            </div>
            <div
              className={`relative aspect-video w-full overflow-hidden rounded-md border bg-black transition-colors ${
                outputOpen ? 'border-vj-primary' : 'border-vj-border-strong'
              }`}
            >
              <SceneCanvas
                engine={engine}
                width={previewConfig.width}
                height={previewConfig.height}
                fitMode={settings.fitMode}
                previewFpsCap={previewConfig.fpsCap}
                maxWidth={perfProfile.maxOutputCanvasWidth}
                maxHeight={perfProfile.maxOutputCanvasHeight}
                className="h-full w-full"
              />
              {blackout && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/82">
                  <span className="font-mono text-[12px] font-semibold tracking-wide text-vj-danger-text">
                    BLACKOUT ACTIVE
                  </span>
                </div>
              )}
            </div>

            <div className="mt-2.5 grid grid-cols-[1fr_auto_auto] gap-1.5">
              <button
                type="button"
                aria-pressed={blackout}
                onClick={() => {
                  const next = !blackout;
                  engine.setBlackout(next);
                  showStatus(next ? 'Blackout active' : 'Output restored', next ? 0 : 2500);
                }}
                className={`vj-btn min-w-0 w-full px-2.5 font-semibold ${
                  blackout
                    ? 'vj-btn-danger'
                    : 'vj-btn-secondary hover:border-vj-danger hover:bg-vj-danger-soft'
                }`}
              >
                <span className="truncate">{blackout ? 'Restore' : 'Blackout (B)'}</span>
              </button>
              <button
                type="button"
                aria-pressed={flashActive}
                onMouseDown={() => {
                  setFlashActive(true);
                  engine.setFlash(true);
                }}
                onMouseUp={() => {
                  setFlashActive(false);
                  engine.setFlash(false);
                }}
                onMouseLeave={() => {
                  if (flashActive) {
                    setFlashActive(false);
                    engine.setFlash(false);
                  }
                }}
                onTouchStart={() => {
                  setFlashActive(true);
                  engine.setFlash(true);
                }}
                onTouchEnd={() => {
                  setFlashActive(false);
                  engine.setFlash(false);
                }}
                onTouchCancel={() => {
                  setFlashActive(false);
                  engine.setFlash(false);
                }}
                title="Hold for instant white strobe flash"
                className={`vj-btn ${
                  flashActive
                    ? 'border border-white bg-white font-semibold text-black'
                    : 'vj-btn-secondary text-vj-secondary-text hover:border-vj-secondary'
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                Flash
              </button>
              <button
                type="button"
                aria-pressed={masterMute}
                onClick={() => engine.setMasterMute(!masterMute)}
                title="Toggle master mute (F6)"
                className={`vj-btn ${
                  masterMute
                    ? 'border border-vj-secondary bg-vj-secondary-soft text-vj-secondary-text'
                    : 'vj-btn-secondary text-vj-text-secondary hover:border-vj-primary hover:text-vj-text'
                }`}
              >
                {masterMute ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                {masterMute ? 'Muted' : 'Audio'}
              </button>
            </div>
          </div>

          {/* Scrollable Output Controls & Layer Stack */}
          <div className="min-h-0 flex-1 overflow-y-auto scroll-pt-3">
          {/* Output Controls Section */}
          <div className="space-y-2.5 border-b border-vj-border p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-vj-text">Output Controls</span>
              <span className={`text-[11px] font-medium ${outputOpen ? 'text-vj-primary-text' : 'text-vj-text-muted'}`}>
                {outputOpen ? 'Output active' : 'Standby'}
              </span>
            </div>

            <select
              aria-label="Target output monitor"
              value={settings.selectedMonitorId}
              onChange={(e) => {
                const next = { ...settings, selectedMonitorId: e.target.value };
                setSettings(next);
                saveLocalPreferences(next);
                void nativeSavePreferences(next);
              }}
              className="vj-select"
            >
              {monitors.map((m, idx) => (
                <option key={m.id} value={m.id}>
                  {idx + 1}: {m.name} ({m.width}×{m.height}){m.isPrimary ? ' · Primary' : ''}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={fadeMs}
                onChange={(e) => {
                  const ms = Number(e.target.value);
                  setFadeMs(ms);
                  engine.setFadeMs(ms);
                }}
                aria-label="Transition duration"
                className="vj-select"
              >
                {TRANSITIONS.map((t) => (
                  <option key={t.ms} value={t.ms}>
                    {t.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                aria-pressed={parallel}
                onClick={() => engine.setParallel(!parallel)}
                className={`vj-btn w-full ${
                  parallel
                    ? 'border border-vj-primary bg-vj-primary-soft text-vj-text'
                    : 'vj-btn-secondary text-vj-text-secondary'
                }`}
              >
                <Layers className={`h-3.5 w-3.5 shrink-0 ${parallel ? 'text-vj-primary' : ''}`} />
                {parallel ? 'Multi-layer' : 'Single'}
              </button>
            </div>

            <select
              value={transitionType}
              onChange={(e) => {
                const next = e.target.value as TransitionType;
                setTransitionType(next);
                engine.setTransitionType(next);
              }}
              aria-label="Transition style"
              className="vj-select"
            >
              {TRANSITION_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={handleTapBpm}
                title="Tap repeatedly to measure BPM"
                className="vj-btn vj-btn-secondary w-full font-mono text-[11px] tabular-nums hover:border-vj-secondary"
              >
                {bpm > 0 ? `${bpm} BPM` : 'Tap BPM'}
              </button>
              <button
                type="button"
                aria-pressed={audioReactOn}
                onClick={() => void toggleAudioReact()}
                title={
                  audioReactOn
                    ? `Audio-reactive active: ${activeAudioLabel ?? 'Audio Input'} (click to stop)`
                    : 'Toggle live audio-reactive pulse (mic / line-in / PC sound)'
                }
                className={`vj-btn w-full text-[11px] ${
                  audioReactOn
                    ? 'border border-vj-primary bg-vj-primary-soft text-vj-primary-text'
                    : 'vj-btn-secondary text-vj-text-secondary'
                }`}
              >
                <Activity className="h-3.5 w-3.5 shrink-0" />
                Audio React
              </button>
            </div>
            {audioReactOn && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-vj-canvas">
                <div
                  className="h-full bg-vj-primary transition-[width] duration-75"
                  style={{ width: `${Math.round(audioEnergy * 100)}%` }}
                />
              </div>
            )}

            <div>
              <div className="mb-1 flex items-center justify-between text-[12px]">
                <label htmlFor="master-opacity-slider" className="text-vj-text-secondary">
                  Master opacity
                </label>
                <span className="font-mono text-[11px] tabular-nums text-vj-text">{masterOpacity}%</span>
              </div>
              <input
                id="master-opacity-slider"
                type="range"
                min={0}
                max={100}
                value={masterOpacity}
                onChange={(e) => engine.setMasterOpacity(Number(e.target.value))}
                className="vj-slider"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[12px]">
                <label htmlFor="master-volume-slider" className="text-vj-text-secondary">
                  Master volume
                </label>
                <span className="font-mono text-[11px] tabular-nums text-vj-text">
                  {masterMute ? 'Muted' : `${masterVolume}%`}
                </span>
              </div>
              <input
                id="master-volume-slider"
                type="range"
                min={0}
                max={100}
                value={masterVolume}
                onChange={(e) => engine.setMasterVolume(Number(e.target.value))}
                className="vj-slider"
              />
            </div>
          </div>

          {/* Layer Management Panel */}
          <div className="p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-vj-text">Layers</span>
              <span className="font-mono text-[11px] tabular-nums text-vj-text-muted">
                {layers.length} / {settings.maxLayers}
              </span>
            </div>

            <div className="max-h-[224px] space-y-1.5 overflow-y-auto">
              {orderedLayersTopFirst.length === 0 ? (
                <div className="rounded-md border border-dashed border-vj-border bg-vj-canvas px-3 py-5 text-center text-[12px] text-vj-text-muted">
                  Trigger a clip to create an active layer
                </div>
              ) : (
                orderedLayersTopFirst.map((l, displayIdx) => {
                  const isSelected = l.id === selectedLayerId;
                  const canMoveUp = displayIdx > 0;
                  const canMoveDown = displayIdx < orderedLayersTopFirst.length - 1;
                  return (
                    <div
                      key={l.id}
                      onClick={() => setSelectedLayerId(l.id)}
                      className={`flex items-center gap-2 rounded-md border px-2 py-1.5 transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-vj-primary bg-vj-primary-soft'
                          : 'border-vj-border bg-vj-canvas hover:border-vj-border-strong'
                      } ${l.fadingOut ? 'opacity-60' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          engine.updateLayer(l.id, { enabled: !l.enabled });
                        }}
                        title={l.enabled ? 'Hide layer' : 'Show layer'}
                        aria-label={l.enabled ? `Hide ${l.name}` : `Show ${l.name}`}
                        className={`rounded p-1 transition-colors cursor-pointer ${
                          l.enabled ? 'text-vj-primary' : 'text-vj-text-faint hover:text-vj-text-muted'
                        }`}
                      >
                        {l.enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      </button>

                      <div className="flex h-[28px] w-[44px] shrink-0 items-center justify-center overflow-hidden rounded border border-vj-border/60 bg-black">
                        {thumbnailByPath.get(l.path) ? (
                          <img
                            src={thumbnailByPath.get(l.path)}
                            alt={l.name}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : l.mediaType === 'image' ? (
                          <ImageIcon className="h-3.5 w-3.5 text-vj-text-faint" />
                        ) : l.mediaType === 'text' ? (
                          <Type className="h-3.5 w-3.5 text-vj-primary" />
                        ) : l.mediaType === 'camera' ? (
                          <Video className="h-3.5 w-3.5 text-vj-secondary" />
                        ) : l.mediaType === 'audio' ? (
                          l.visualizerConfig?.source === 'mic' ? (
                            <Activity className="h-3.5 w-3.5 text-vj-primary" />
                          ) : (
                            <Music className="h-3.5 w-3.5 text-vj-primary" />
                          )
                        ) : (
                          <Film className="h-3.5 w-3.5 text-vj-text-faint" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-vj-text">
                          {l.name}
                        </div>
                        <div
                          title={`${l.mediaType} · ${l.opacity}%${
                            l.blendMode !== 'normal' ? ` · ${l.blendMode}` : ''
                          }${
                            l.mediaType === 'video' ||
                            (l.mediaType === 'audio' && l.visualizerConfig?.source !== 'mic')
                              ? ` · ${
                                  l.fadingOut
                                    ? 'Fading out'
                                    : l.playing
                                    ? 'Playing'
                                    : l.ended
                                    ? 'Ended'
                                    : 'Paused'
                                }`
                              : ''
                          }`}
                          className="truncate font-mono text-[11px] tabular-nums text-vj-text-muted"
                        >
                          <span className="capitalize">
                            {l.mediaType === 'audio' && l.visualizerConfig?.source === 'mic'
                              ? 'Visualizer'
                              : l.mediaType}
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span>{l.opacity}%</span>
                          {l.blendMode !== 'normal' && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="capitalize text-vj-secondary-text">{l.blendMode}</span>
                            </>
                          )}
                          {(l.mediaType === 'video' ||
                            (l.mediaType === 'audio' && l.visualizerConfig?.source !== 'mic')) && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className={l.ended ? 'text-vj-secondary-text' : ''}>
                                {l.fadingOut
                                  ? 'Fading out'
                                  : l.playing
                                  ? 'Playing'
                                  : l.ended
                                  ? 'Ended'
                                  : 'Paused'}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={!canMoveUp}
                          title="Move layer up (higher z-index)"
                          aria-label={`Move ${l.name} up`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.moveLayerOrder(l.id, 'up');
                          }}
                          className="rounded p-1 text-vj-text-muted transition-colors hover:bg-vj-surface-hover hover:text-vj-text disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={!canMoveDown}
                          title="Move layer down (lower z-index)"
                          aria-label={`Move ${l.name} down`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.moveLayerOrder(l.id, 'down');
                          }}
                          className="rounded p-1 text-vj-text-muted transition-colors hover:bg-vj-surface-hover hover:text-vj-text disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          title="Stop layer"
                          aria-label={`Stop ${l.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.stopLayer(l.id);
                          }}
                          className="rounded p-1 text-vj-text-muted transition-colors hover:bg-vj-danger-soft hover:text-vj-danger-text cursor-pointer"
                        >
                          <Square className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Selected Layer Inspector */}
            {selectedLayer && (
              <div className="mt-3.5 space-y-3 border-t border-vj-border pt-3.5">
                <div className="min-w-0">
                  <div className="vj-section-label">Selected layer</div>
                  <div className="mt-0.5 truncate text-[12px] font-semibold text-vj-text">
                    {selectedLayer.name}
                  </div>
                </div>

                <div className="grid grid-cols-[1fr_132px] items-center gap-2">
                  <label htmlFor="layer-blend-select" className="text-[12px] text-vj-text-secondary">
                    Blend mode
                  </label>
                  <select
                    id="layer-blend-select"
                    value={selectedLayer.blendMode}
                    onChange={(e) => {
                      const val = e.target.value as BlendMode;
                      engine.updateLayer(selectedLayer.id, { blendMode: val });
                      if (selectedLayer.clipId) {
                        setDecks((prev) =>
                          prev.map((d) => ({
                            ...d,
                            clips: d.clips.map((c) =>
                              c.id === selectedLayer.clipId ? { ...c, blendMode: val } : c
                            ),
                          }))
                        );
                      }
                    }}
                    className="vj-select"
                  >
                    {BLEND_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <label htmlFor="layer-opacity-slider" className="text-vj-text-secondary">
                      Opacity
                    </label>
                    <span className="font-mono tabular-nums text-vj-text">{selectedLayer.opacity}%</span>
                  </div>
                  <input
                    id="layer-opacity-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={selectedLayer.opacity}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      engine.updateLayer(selectedLayer.id, { opacity: val });
                      if (selectedLayer.clipId) {
                        setDecks((prev) =>
                          prev.map((d) => ({
                            ...d,
                            clips: d.clips.map((c) =>
                              c.id === selectedLayer.clipId ? { ...c, opacity: val } : c
                            ),
                          }))
                        );
                      }
                    }}
                    className="vj-slider"
                  />
                </div>

                {(selectedLayer.mediaType === 'video' ||
                  (selectedLayer.mediaType === 'audio' &&
                    selectedLayer.visualizerConfig?.source !== 'mic')) && (
                  <>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <label htmlFor="layer-volume-slider" className="text-vj-text-secondary">
                          Volume
                        </label>
                        <span className="font-mono tabular-nums text-vj-text">{selectedLayer.volume}%</span>
                      </div>
                      <input
                        id="layer-volume-slider"
                        type="range"
                        min={0}
                        max={100}
                        value={selectedLayer.volume}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          engine.updateLayer(selectedLayer.id, { volume: val });
                          if (selectedLayer.clipId) {
                            setDecks((prev) =>
                              prev.map((d) => ({
                                ...d,
                                clips: d.clips.map((c) =>
                                  c.id === selectedLayer.clipId ? { ...c, volume: val } : c
                                ),
                              }))
                            );
                          }
                        }}
                        className="vj-slider"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[12px] text-vj-text-secondary">
                      <label className="flex items-center gap-1.5 cursor-pointer hover:text-vj-text">
                        <input
                          type="checkbox"
                          checked={selectedLayer.mute}
                          onChange={(e) => {
                            const val = e.target.checked;
                            engine.updateLayer(selectedLayer.id, { mute: val });
                            if (selectedLayer.clipId) {
                              setDecks((prev) =>
                                prev.map((d) => ({
                                  ...d,
                                  clips: d.clips.map((c) =>
                                    c.id === selectedLayer.clipId ? { ...c, mute: val } : c
                                  ),
                                }))
                              );
                            }
                          }}
                          className="vj-check"
                        />
                        Mute
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer hover:text-vj-text">
                        <input
                          type="checkbox"
                          checked={selectedLayer.loop}
                          onChange={(e) => {
                            const val = e.target.checked;
                            engine.updateLayer(selectedLayer.id, { loop: val });
                            if (selectedLayer.clipId) {
                              setDecks((prev) =>
                                prev.map((d) => ({
                                  ...d,
                                  clips: d.clips.map((c) =>
                                    c.id === selectedLayer.clipId ? { ...c, loop: val } : c
                                  ),
                                }))
                              );
                            }
                          }}
                          className="vj-check"
                        />
                        Loop
                      </label>
                      <label className="flex items-center gap-1.5 cursor-pointer hover:text-vj-text">
                        <input
                          type="checkbox"
                          checked={selectedLayer.enabled}
                          onChange={(e) =>
                            engine.updateLayer(selectedLayer.id, { enabled: e.target.checked })
                          }
                          className="vj-check"
                        />
                        Enabled
                      </label>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <label htmlFor="layer-speed-slider" className="text-vj-text-secondary">
                          Speed
                        </label>
                        <span className="font-mono tabular-nums text-vj-text">
                          {normalizeSpeed(selectedLayer.speed).toFixed(2)}×
                        </span>
                      </div>
                      <input
                        id="layer-speed-slider"
                        type="range"
                        min={0.25}
                        max={2}
                        step={0.05}
                        value={normalizeSpeed(selectedLayer.speed)}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          engine.updateLayer(selectedLayer.id, { speed: val });
                          if (selectedLayer.clipId) {
                            setDecks((prev) =>
                              prev.map((d) => ({
                                ...d,
                                clips: d.clips.map((c) =>
                                  c.id === selectedLayer.clipId ? { ...c, speed: val } : c
                                ),
                              }))
                            );
                          }
                        }}
                        className="vj-slider"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          const inSec = Math.round((selectedLayer.positionMs / 1000) * 10) / 10;
                          engine.updateLayer(selectedLayer.id, { inPointSec: inSec });
                          showStatus(`Loop In set to ${formatTimeSec(inSec)}`, 2000);
                        }}
                        className={`vj-btn vj-btn-sm w-full border bg-vj-canvas font-mono tabular-nums ${
                          selectedLayer.inPointSec !== undefined
                            ? 'border-vj-primary/40 text-vj-primary-text hover:border-vj-primary'
                            : 'border-vj-border text-vj-text-secondary hover:border-vj-primary hover:text-vj-text'
                        }`}
                      >
                        In: {selectedLayer.inPointSec !== undefined ? formatTimeSec(selectedLayer.inPointSec) : '--'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const outSec = Math.round((selectedLayer.positionMs / 1000) * 10) / 10;
                          engine.updateLayer(selectedLayer.id, { outPointSec: outSec });
                          showStatus(`Loop Out set to ${formatTimeSec(outSec)}`, 2000);
                        }}
                        className={`vj-btn vj-btn-sm w-full border bg-vj-canvas font-mono tabular-nums ${
                          selectedLayer.outPointSec !== undefined
                            ? 'border-vj-primary/40 text-vj-primary-text hover:border-vj-primary'
                            : 'border-vj-border text-vj-text-secondary hover:border-vj-primary hover:text-vj-text'
                        }`}
                      >
                        Out: {selectedLayer.outPointSec !== undefined ? formatTimeSec(selectedLayer.outPointSec) : '--'}
                      </button>
                    </div>
                  </>
                )}

                {selectedLayer.mediaType === 'text' && (
                  <div className="border-t border-vj-border pt-3">
                    <button
                      type="button"
                      onClick={() => setShowTextSettings((v) => !v)}
                      className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                    >
                      <span className="flex items-center">
                        <span>Text Settings</span>
                        <span className="ml-1.5 text-[10px] font-normal text-vj-primary-text">
                          · Live
                        </span>
                      </span>
                      {showTextSettings ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {showTextSettings && (
                      <TextInspectorControls
                        layerName={selectedLayer.name}
                        config={selectedLayer.textConfig}
                        onChangeName={(name) => engine.updateLayer(selectedLayer.id, { name })}
                        onChangeConfig={(textConfig) =>
                          engine.updateLayer(selectedLayer.id, { textConfig })
                        }
                      />
                    )}
                  </div>
                )}

                {selectedLayer.mediaType === 'audio' && (
                  <div className="border-t border-vj-border pt-3">
                    <button
                      type="button"
                      onClick={() => setShowVisualizerSettings((v) => !v)}
                      className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                    >
                      <span className="flex items-center">
                        <span>Visualizer Settings</span>
                        <span className="ml-1.5 text-[10px] font-normal text-vj-primary-text">
                          · {selectedLayer.visualizerConfig?.source === 'mic' ? 'Live' : 'Clip'}
                        </span>
                      </span>
                      {showVisualizerSettings ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {showVisualizerSettings && (
                      <VisualizerInspectorControls
                        layerName={selectedLayer.name}
                        config={selectedLayer.visualizerConfig}
                        onChangeName={(name) => engine.updateLayer(selectedLayer.id, { name })}
                        onChangeConfig={(config) => {
                          engine.updateLayer(selectedLayer.id, { visualizerConfig: config });
                          if (selectedLayer.clipId) {
                            setDecks((prev) =>
                              prev.map((d) => ({
                                ...d,
                                clips: d.clips.map((c) =>
                                  c.id === selectedLayer.clipId
                                    ? { ...c, visualizerConfig: config }
                                    : c
                                ),
                              }))
                            );
                          }
                        }}
                      />
                    )}
                  </div>
                )}

                {selectedLayer.mediaType !== 'text' && (() => {
                  const fx = normalizeLayerEffects(selectedLayer.effects);
                  const updateFx = (patch: Partial<LayerEffects>) => {
                    const next = normalizeLayerEffects({ ...fx, ...patch });
                    engine.updateLayer(selectedLayer.id, { effects: next });
                    if (selectedLayer.clipId) {
                      setDecks((prev) =>
                        prev.map((d) => ({
                          ...d,
                          clips: d.clips.map((c) =>
                            c.id === selectedLayer.clipId ? { ...c, effects: next } : c
                          ),
                        }))
                      );
                    }
                  };
                  return (
                    <>
                      <div className="border-t border-vj-border pt-3">
                        <button
                          type="button"
                          onClick={() => setShowTransform((v) => !v)}
                          className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                        >
                          <span className="flex items-center">
                            <span>Transform</span>
                            {hasActiveTransform(fx) && (
                              <span className="ml-1.5 text-[10px] font-normal text-vj-primary-text">
                                · Active
                              </span>
                            )}
                          </span>
                          {showTransform ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {showTransform && (
                          <div className="mt-2 space-y-2.5 text-[11px]">
                            {(
                              [
                                { key: 'offsetX', label: 'Position X', min: -100, max: 100, step: 1, unit: '%', def: 0 },
                                { key: 'offsetY', label: 'Position Y', min: -100, max: 100, step: 1, unit: '%', def: 0 },
                                { key: 'scaleX', label: 'Scale X', min: 0.1, max: 4, step: 0.05, unit: '×', def: 1 },
                                { key: 'scaleY', label: 'Scale Y', min: 0.1, max: 4, step: 0.05, unit: '×', def: 1 },
                                { key: 'rotationDeg', label: 'Rotation', min: -180, max: 180, step: 1, unit: '°', def: 0 },
                              ] as const
                            ).map((item) => {
                              const val = fx[item.key] ?? item.def;
                              const displayVal =
                                item.step < 1 ? Number(val).toFixed(2) : Math.round(val);
                              return (
                                <div key={item.key}>
                                  <div className="mb-1 flex items-center justify-between text-vj-text-secondary">
                                    <span>{item.label}</span>
                                    <span className="font-mono tabular-nums text-vj-text">
                                      {displayVal}
                                      {item.unit}
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    min={item.min}
                                    max={item.max}
                                    step={item.step}
                                    value={val}
                                    onChange={(e) => updateFx({ [item.key]: Number(e.target.value) })}
                                    className="vj-slider"
                                  />
                                </div>
                              );
                            })}
                            <div className="flex justify-end pt-1">
                              <button
                                type="button"
                                onClick={() =>
                                  updateFx({
                                    offsetX: 0,
                                    offsetY: 0,
                                    scaleX: 1,
                                    scaleY: 1,
                                    rotationDeg: 0,
                                  })
                                }
                                disabled={!hasActiveTransform(fx)}
                                className="vj-btn vj-btn-ghost vj-btn-sm text-vj-primary-text hover:text-vj-primary-text disabled:text-vj-text-faint"
                              >
                                Reset
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="border-t border-vj-border pt-3">
                        <button
                          type="button"
                          onClick={() => setShowEffects((v) => !v)}
                          className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                        >
                          <span className="flex items-center">
                            <span>Visual Effects</span>
                            {hasActiveColorEffects(fx) && (
                              <span className="ml-1.5 text-[10px] font-normal text-vj-primary-text">
                                · Active
                              </span>
                            )}
                          </span>
                          {showEffects ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {showEffects && (
                          <div className="mt-2 space-y-2.5 text-[11px]">
                            {(
                              [
                                { key: 'brightness', label: 'Brightness', min: 0, max: 200, unit: '%', def: 100 },
                                { key: 'contrast', label: 'Contrast', min: 0, max: 200, unit: '%', def: 100 },
                                { key: 'saturation', label: 'Saturation', min: 0, max: 200, unit: '%', def: 100 },
                                { key: 'hue', label: 'Hue', min: 0, max: 360, unit: '°', def: 0 },
                                { key: 'hueShiftDeg', label: 'Hue Shift', min: -180, max: 180, unit: '°', def: 0 },
                                { key: 'vignette', label: 'Vignette', min: 0, max: 100, unit: '%', def: 0 },
                                { key: 'rgbSplit', label: 'RGB Split', min: 0, max: 100, unit: '%', def: 0 },
                                { key: 'blur', label: 'Blur', min: 0, max: 20, unit: 'px', def: 0 },
                              ] as const
                            ).map((item) => {
                              const val = fx[item.key] ?? item.def;
                              return (
                                <div key={item.key}>
                                  <div className="mb-1 flex items-center justify-between text-vj-text-secondary">
                                    <span>{item.label}</span>
                                    <span className="font-mono tabular-nums text-vj-text">
                                      {val}
                                      {item.unit}
                                    </span>
                                  </div>
                                  <input
                                    type="range"
                                    min={item.min}
                                    max={item.max}
                                    value={val}
                                    onChange={(e) => updateFx({ [item.key]: Number(e.target.value) })}
                                    className="vj-slider"
                                  />
                                </div>
                              );
                            })}
                            <div className="flex items-center justify-between pt-1">
                              <label className="flex items-center gap-1.5 text-[12px] text-vj-text-secondary hover:text-vj-text cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={fx.invert}
                                  onChange={(e) => updateFx({ invert: e.target.checked })}
                                  className="vj-check"
                                />
                                Invert
                              </label>
                              <label className="flex items-center gap-1.5 text-[12px] text-vj-text-secondary hover:text-vj-text cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={fx.mirror}
                                  onChange={(e) => updateFx({ mirror: e.target.checked })}
                                  className="vj-check"
                                />
                                Mirror
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  updateFx({
                                    brightness: DEFAULT_LAYER_EFFECTS.brightness,
                                    contrast: DEFAULT_LAYER_EFFECTS.contrast,
                                    saturation: DEFAULT_LAYER_EFFECTS.saturation,
                                    hue: DEFAULT_LAYER_EFFECTS.hue,
                                    hueShiftDeg: 0,
                                    vignette: 0,
                                    rgbSplit: 0,
                                    blur: DEFAULT_LAYER_EFFECTS.blur,
                                    invert: DEFAULT_LAYER_EFFECTS.invert,
                                    mirror: DEFAULT_LAYER_EFFECTS.mirror,
                                  })
                                }
                                disabled={!hasActiveColorEffects(fx)}
                                className="vj-btn vj-btn-ghost vj-btn-sm text-vj-primary-text hover:text-vj-primary-text disabled:text-vj-text-faint"
                              >
                                Reset
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      {(() => {
                        const mod = normalizeAudioMod(selectedLayer.audioMod);
                        const updateMod = (patch: Partial<AudioModConfig>) => {
                          const next = normalizeAudioMod({ ...mod, ...patch });
                          engine.updateLayer(selectedLayer.id, { audioMod: next });
                          if (selectedLayer.clipId) {
                            setDecks((prev) =>
                              prev.map((d) => ({
                                ...d,
                                clips: d.clips.map((c) =>
                                  c.id === selectedLayer.clipId ? { ...c, audioMod: next } : c
                                ),
                              }))
                            );
                          }
                        };
                        return (
                          <div className="border-t border-vj-border pt-3">
                            <button
                              type="button"
                              onClick={() => setShowAudioMod((v) => !v)}
                              className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                            >
                              <span className="flex items-center">
                                <span>Audio Reactive</span>
                                {hasActiveAudioMod(mod) && (
                                  <span className="ml-1.5 text-[10px] font-normal text-vj-primary-text">
                                    · {mod.source}
                                  </span>
                                )}
                              </span>
                              {showAudioMod ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {showAudioMod && (
                              <div className="mt-2 space-y-2.5 text-[11px]">
                                <div className="flex items-center justify-between gap-2">
                                  <label className="flex items-center gap-1.5 text-[12px] text-vj-text-secondary hover:text-vj-text cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={mod.enabled}
                                      onChange={(e) => updateMod({ enabled: e.target.checked })}
                                      className="vj-check"
                                    />
                                    Enable
                                  </label>
                                  <select
                                    aria-label="Audio modulation source"
                                    value={mod.source}
                                    onChange={(e) =>
                                      updateMod({ source: e.target.value as AudioModSource })
                                    }
                                    className="rounded border border-vj-border bg-vj-canvas px-1.5 py-0.5 text-[11px] text-vj-text focus:border-vj-primary focus:outline-none"
                                  >
                                    <option value="bass">Bass</option>
                                    <option value="mid">Mid</option>
                                    <option value="high">High</option>
                                    <option value="energy">Energy</option>
                                    <option value="beat">Beat</option>
                                  </select>
                                </div>
                                {(
                                  [
                                    { key: 'opacityAmount', label: 'Opacity Amt', min: 0, max: 1, step: 0.05, unit: '' },
                                    { key: 'scaleAmount', label: 'Scale Amt', min: 0, max: 1, step: 0.05, unit: '' },
                                    { key: 'rotationDegAmount', label: 'Rotation Amt', min: -90, max: 90, step: 1, unit: '°' },
                                    { key: 'hueShiftDegAmount', label: 'Hue Shift Amt', min: -180, max: 180, step: 5, unit: '°' },
                                    { key: 'rgbSplitAmount', label: 'RGB Split Amt', min: 0, max: 1, step: 0.05, unit: '' },
                                  ] as const
                                ).map((item) => {
                                  const val = mod[item.key];
                                  return (
                                    <div key={item.key}>
                                      <div className="mb-1 flex items-center justify-between text-vj-text-secondary">
                                        <span>{item.label}</span>
                                        <span className="font-mono tabular-nums text-vj-text">
                                          {item.unit ? val : val.toFixed(2)}
                                          {item.unit}
                                        </span>
                                      </div>
                                      <input
                                        type="range"
                                        min={item.min}
                                        max={item.max}
                                        step={item.step}
                                        value={val}
                                        onChange={(e) =>
                                          updateMod({ [item.key]: Number(e.target.value) })
                                        }
                                        className="vj-slider"
                                      />
                                    </div>
                                  );
                                })}
                                <div className="flex justify-end">
                                  <button
                                    type="button"
                                    onClick={() => updateMod({ ...DEFAULT_AUDIO_MOD })}
                                    disabled={!mod.enabled && !hasActiveAudioMod(mod)}
                                    className="vj-btn vj-btn-ghost vj-btn-sm text-vj-primary-text hover:text-vj-primary-text disabled:text-vj-text-faint"
                                  >
                                    Reset
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </>
                  );
                })()}
              </div>
            )}

            {(() => {
              const mapCfg = normalizeOutputMapping(settings.outputMapping);
              const mappingActive = !isIdentityOutputMapping(mapCfg);
              const slices = mapCfg.slices ?? [];
              const updateMapping = (patch: Partial<OutputMappingConfig>) => {
                const nextCfg = normalizeOutputMapping({ ...mapCfg, ...patch });
                handleSaveSettings({ ...settings, outputMapping: nextCfg });
              };
              const updateCorner = (
                corner: 'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft',
                axis: 'x' | 'y',
                raw: number
              ) => {
                updateMapping({
                  [corner]: {
                    ...mapCfg[corner],
                    [axis]: raw,
                  },
                });
              };
              const updateSlice = (sliceIdx: number, patch: Partial<OutputSliceConfig>) => {
                const nextSlices = slices.map((s, i) => (i === sliceIdx ? { ...s, ...patch } : s));
                updateMapping({ slices: nextSlices });
              };
              const updateSliceCorner = (
                sliceIdx: number,
                corner: 'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft',
                axis: 'x' | 'y',
                raw: number
              ) => {
                const target = slices[sliceIdx];
                if (!target) return;
                updateSlice(sliceIdx, {
                  [corner]: {
                    ...target[corner],
                    [axis]: raw,
                  },
                });
              };
              const updateSliceRect = (
                sliceIdx: number,
                field: 'x' | 'y' | 'w' | 'h',
                raw: number
              ) => {
                const target = slices[sliceIdx];
                if (!target) return;
                updateSlice(sliceIdx, {
                  srcRect: {
                    ...target.srcRect,
                    [field]: raw,
                  },
                });
              };
              const addSlice = () => {
                if (slices.length >= MAX_OUTPUT_SLICES) return;
                const next =
                  slices.length === 0
                    ? createDefaultOutputSlice(0, {
                        topLeft: mapCfg.topLeft,
                        topRight: mapCfg.topRight,
                        bottomRight: mapCfg.bottomRight,
                        bottomLeft: mapCfg.bottomLeft,
                        softEdgeLeft: mapCfg.softEdgeLeft,
                        softEdgeRight: mapCfg.softEdgeRight,
                        softEdgeTop: mapCfg.softEdgeTop,
                        softEdgeBottom: mapCfg.softEdgeBottom,
                        softEdgeGamma: mapCfg.softEdgeGamma,
                      })
                    : createDefaultOutputSlice(slices.length);
                updateMapping({ enabled: true, slices: [...slices, next] });
              };
              const removeSlice = (sliceIdx: number) => {
                const nextSlices = slices.filter((_, i) => i !== sliceIdx);
                updateMapping({ slices: nextSlices });
              };
              return (
                <div className="mt-3 border-t border-vj-border pt-3">
                  <button
                    type="button"
                    onClick={() => setShowOutputMapping((v) => !v)}
                    className="flex h-7 w-full items-center justify-between text-[11px] font-medium text-vj-text-secondary hover:text-vj-text cursor-pointer"
                  >
                    <span className="flex items-center">
                      <span>Output Mapping</span>
                      {mappingActive && (
                        <span className="ml-1.5 text-[10px] font-normal text-vj-secondary-text">
                          · Active
                        </span>
                      )}
                    </span>
                    {showOutputMapping ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showOutputMapping && (
                    <div className="mt-2 space-y-2.5 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-[12px] text-vj-text-secondary hover:text-vj-text cursor-pointer">
                          <input
                            type="checkbox"
                            checked={mapCfg.enabled}
                            onChange={(e) => updateMapping({ enabled: e.target.checked })}
                            className="vj-check"
                          />
                          Corner-Pin Warp
                        </label>
                        <button
                          type="button"
                          onClick={() => updateMapping({ ...DEFAULT_OUTPUT_MAPPING })}
                          disabled={!mapCfg.enabled && !mappingActive}
                          className="vj-btn vj-btn-ghost vj-btn-sm text-vj-primary-text hover:text-vj-primary-text disabled:text-vj-text-faint"
                        >
                          Reset
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-[11px] text-vj-text-secondary hover:text-vj-text cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(mapCfg.testPattern)}
                            onChange={(e) =>
                              updateMapping({
                                enabled: e.target.checked ? true : mapCfg.enabled,
                                testPattern: e.target.checked,
                              })
                            }
                            className="vj-check"
                          />
                          Test Grid
                        </label>
                        <button
                          type="button"
                          onClick={addSlice}
                          disabled={slices.length >= MAX_OUTPUT_SLICES}
                          className="vj-btn vj-btn-ghost vj-btn-sm border border-vj-border px-2 text-[10px] text-vj-primary-text disabled:text-vj-text-faint"
                        >
                          + Slice
                        </button>
                      </div>

                      {slices.length === 0 ? (
                        <>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                { key: 'topLeft', label: 'TL' },
                                { key: 'topRight', label: 'TR' },
                                { key: 'bottomLeft', label: 'BL' },
                                { key: 'bottomRight', label: 'BR' },
                              ] as const
                            ).map((c) => (
                              <div
                                key={c.key}
                                className="rounded border border-vj-border/80 bg-vj-canvas/70 p-1.5"
                              >
                                <div className="mb-1 text-[10px] font-medium text-vj-text-muted">
                                  {c.label}
                                </div>
                                <div className="grid grid-cols-2 gap-1">
                                  <input
                                    type="number"
                                    step={0.01}
                                    min={-0.5}
                                    max={1.5}
                                    aria-label={`${c.label} X`}
                                    value={mapCfg[c.key].x}
                                    onChange={(e) =>
                                      updateCorner(c.key, 'x', Number(e.target.value))
                                    }
                                    className="w-full rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                  />
                                  <input
                                    type="number"
                                    step={0.01}
                                    min={-0.5}
                                    max={1.5}
                                    aria-label={`${c.label} Y`}
                                    value={mapCfg[c.key].y}
                                    onChange={(e) =>
                                      updateCorner(c.key, 'y', Number(e.target.value))
                                    }
                                    className="w-full rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                { key: 'softEdgeLeft', label: 'Soft L' },
                                { key: 'softEdgeRight', label: 'Soft R' },
                                { key: 'softEdgeTop', label: 'Soft T' },
                                { key: 'softEdgeBottom', label: 'Soft B' },
                              ] as const
                            ).map((eItem) => (
                              <div key={eItem.key} className="flex items-center justify-between gap-1">
                                <span className="text-[10px] text-vj-text-muted">{eItem.label}</span>
                                <input
                                  type="number"
                                  step={0.01}
                                  min={0}
                                  max={0.4}
                                  aria-label={eItem.label}
                                  value={mapCfg[eItem.key]}
                                  onChange={(e) =>
                                    updateMapping({ [eItem.key]: Number(e.target.value) })
                                  }
                                  className="w-14 rounded border border-vj-border bg-vj-canvas px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                />
                              </div>
                            ))}
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[10px] text-vj-text-muted">Edge Gamma</span>
                            <input
                              type="number"
                              step={0.1}
                              min={0.5}
                              max={3.0}
                              aria-label="Edge Gamma"
                              value={mapCfg.softEdgeGamma ?? 2.0}
                              onChange={(e) =>
                                updateMapping({ softEdgeGamma: Number(e.target.value) })
                              }
                              className="w-14 rounded border border-vj-border bg-vj-canvas px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                            />
                          </div>
                        </>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[10px] text-vj-text-muted">
                            <span>
                              Slices ({slices.length}/{MAX_OUTPUT_SLICES})
                            </span>
                            <button
                              type="button"
                              onClick={() => updateMapping({ slices: [] })}
                              className="text-vj-text-muted hover:text-vj-text cursor-pointer"
                            >
                              Single Quad
                            </button>
                          </div>
                          {slices.map((slice, idx) => (
                            <div
                              key={slice.id}
                              className="space-y-1.5 rounded border border-vj-border/80 bg-vj-canvas/70 p-2"
                            >
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  aria-label={`Enable ${slice.name}`}
                                  checked={slice.enabled}
                                  onChange={(e) =>
                                    updateSlice(idx, { enabled: e.target.checked })
                                  }
                                  className="vj-check"
                                />
                                <input
                                  type="text"
                                  aria-label={`Slice ${idx + 1} name`}
                                  value={slice.name}
                                  onChange={(e) =>
                                    updateSlice(idx, { name: e.target.value })
                                  }
                                  className="min-w-0 flex-1 rounded border border-vj-border bg-vj-surface px-1.5 py-0.5 text-[10px] text-vj-text focus:border-vj-primary focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => removeSlice(idx)}
                                  aria-label={`Remove ${slice.name}`}
                                  className="rounded px-1 text-[10px] text-vj-text-muted hover:text-[#f0a43a] cursor-pointer"
                                >
                                  ×
                                </button>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[10px] text-vj-text-muted">
                                <label className="flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(slice.bypass)}
                                    onChange={(e) =>
                                      updateSlice(idx, { bypass: e.target.checked })
                                    }
                                    className="vj-check"
                                  />
                                  Bypass
                                </label>
                                <label className="flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(slice.flipX)}
                                    onChange={(e) =>
                                      updateSlice(idx, { flipX: e.target.checked })
                                    }
                                    className="vj-check"
                                  />
                                  Flip X
                                </label>
                                <label className="flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(slice.flipY)}
                                    onChange={(e) =>
                                      updateSlice(idx, { flipY: e.target.checked })
                                    }
                                    className="vj-check"
                                  />
                                  Flip Y
                                </label>
                              </div>
                              <div className="grid grid-cols-4 gap-1">
                                {(
                                  [
                                    { key: 'x', label: 'Src X' },
                                    { key: 'y', label: 'Src Y' },
                                    { key: 'w', label: 'Src W' },
                                    { key: 'h', label: 'Src H' },
                                  ] as const
                                ).map((r) => (
                                  <label key={r.key} className="space-y-0.5">
                                    <span className="block text-[9px] text-vj-text-muted">
                                      {r.label}
                                    </span>
                                    <input
                                      type="number"
                                      step={0.01}
                                      min={r.key === 'x' || r.key === 'y' ? 0 : 0.01}
                                      max={r.key === 'x' || r.key === 'y' ? 0.99 : 1}
                                      aria-label={`${slice.name} ${r.label}`}
                                      value={slice.srcRect[r.key]}
                                      onChange={(e) =>
                                        updateSliceRect(idx, r.key, Number(e.target.value))
                                      }
                                      className="w-full rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                    />
                                  </label>
                                ))}
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                {(
                                  [
                                    { key: 'topLeft', label: 'TL' },
                                    { key: 'topRight', label: 'TR' },
                                    { key: 'bottomLeft', label: 'BL' },
                                    { key: 'bottomRight', label: 'BR' },
                                  ] as const
                                ).map((c) => (
                                  <div
                                    key={c.key}
                                    className="rounded border border-vj-border/60 bg-vj-surface/50 p-1"
                                  >
                                    <div className="mb-0.5 text-[9px] text-vj-text-muted">
                                      {c.label}
                                    </div>
                                    <div className="grid grid-cols-2 gap-1">
                                      <input
                                        type="number"
                                        step={0.01}
                                        min={-0.5}
                                        max={1.5}
                                        aria-label={`${slice.name} ${c.label} X`}
                                        value={slice[c.key].x}
                                        onChange={(e) =>
                                          updateSliceCorner(idx, c.key, 'x', Number(e.target.value))
                                        }
                                        className="w-full rounded border border-vj-border bg-vj-canvas px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                      />
                                      <input
                                        type="number"
                                        step={0.01}
                                        min={-0.5}
                                        max={1.5}
                                        aria-label={`${slice.name} ${c.label} Y`}
                                        value={slice[c.key].y}
                                        onChange={(e) =>
                                          updateSliceCorner(idx, c.key, 'y', Number(e.target.value))
                                        }
                                        className="w-full rounded border border-vj-border bg-vj-canvas px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                      />
                                    </div>
                                  </div>
                                ))}
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                {(
                                  [
                                    { key: 'softEdgeLeft', label: 'Soft L' },
                                    { key: 'softEdgeRight', label: 'Soft R' },
                                    { key: 'softEdgeTop', label: 'Soft T' },
                                    { key: 'softEdgeBottom', label: 'Soft B' },
                                  ] as const
                                ).map((eItem) => (
                                  <div
                                    key={eItem.key}
                                    className="flex items-center justify-between gap-1"
                                  >
                                    <span className="text-[9px] text-vj-text-muted">
                                      {eItem.label}
                                    </span>
                                    <input
                                      type="number"
                                      step={0.01}
                                      min={0}
                                      max={0.4}
                                      aria-label={`${slice.name} ${eItem.label}`}
                                      value={slice[eItem.key] ?? 0}
                                      onChange={(e) =>
                                        updateSlice(idx, { [eItem.key]: Number(e.target.value) })
                                      }
                                      className="w-12 rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                    />
                                  </div>
                                ))}
                              </div>
                              <div className="grid grid-cols-2 gap-1">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[9px] text-vj-text-muted">Gamma</span>
                                  <input
                                    type="number"
                                    step={0.1}
                                    min={0.5}
                                    max={3.0}
                                    aria-label={`${slice.name} Edge Gamma`}
                                    value={slice.softEdgeGamma ?? 2.0}
                                    onChange={(e) =>
                                      updateSlice(idx, { softEdgeGamma: Number(e.target.value) })
                                    }
                                    className="w-12 rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                  />
                                </div>
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[9px] text-vj-text-muted">Bright</span>
                                  <input
                                    type="number"
                                    step={0.05}
                                    min={0}
                                    max={2.0}
                                    aria-label={`${slice.name} Brightness`}
                                    value={slice.brightness ?? 1.0}
                                    onChange={(e) =>
                                      updateSlice(idx, { brightness: Number(e.target.value) })
                                    }
                                    className="w-12 rounded border border-vj-border bg-vj-surface px-1 py-0.5 font-mono text-[10px] tabular-nums text-vj-text focus:border-vj-primary focus:outline-none"
                                  />
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          </div>
        </aside>
      </div>

      {/* Bottom Status Bar */}
      <footer className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-t border-vj-border bg-vj-surface-dim px-3 text-[11px] text-vj-text-muted sm:gap-4 sm:px-4">
        <span className="min-w-0 truncate">
          {pendingImports > 0 ? `Processing ${pendingImports} media item(s)...` : statusMsg}
        </span>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums">
          <span className="hidden whitespace-nowrap sm:inline">
            {layers.length} layer{layers.length === 1 ? '' : 's'}
          </span>
          <span className="hidden text-vj-border-strong lg:inline" aria-hidden="true">·</span>
          <span className="hidden whitespace-nowrap lg:inline">
            {settings.width}×{settings.height}
          </span>
          <span className="hidden text-vj-border-strong md:inline" aria-hidden="true">·</span>
          <span className="hidden whitespace-nowrap text-vj-text-secondary md:inline">
            {isTauriRuntime() ? 'Desktop' : 'Web Preview'}
          </span>
          <span className="hidden text-vj-border-strong sm:inline" aria-hidden="true">·</span>
          <a
            href="https://hamzakarkich.com"
            target="_blank"
            rel="noopener noreferrer"
            title="hamzakarkich.com"
            className="whitespace-nowrap font-sans text-vj-text-muted transition-colors hover:text-vj-primary-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-vj-primary rounded-sm"
          >
            VJexa powered by <span className="font-medium text-vj-text-secondary">Hamza.</span>
          </a>
        </div>
      </footer>

      {/* In-app Fullscreen Output Fallback (when not in native secondary monitor window) */}
      {outputOpen && !nativeOutputActive && (
        <div
          ref={outputOverlayRef}
          className="group fixed inset-0 z-40 flex items-center justify-center bg-black cursor-none"
        >
          <SceneCanvas
            engine={engine}
            width={settings.width}
            height={settings.height}
            fitMode={settings.fitMode}
            className="h-full w-full"
          />
          <button
            type="button"
            onClick={() => void closeOutput()}
            className="fixed right-4 top-4 flex items-center gap-1.5 rounded-md border border-vj-border-strong bg-vj-surface/90 px-3 py-1.5 text-[12px] font-medium text-vj-text opacity-0 transition-opacity group-hover:opacity-100 hover:border-vj-primary hover:text-vj-primary-text cursor-pointer"
          >
            <MonitorOff className="h-3.5 w-3.5" />
            Exit Output (Esc)
          </button>
        </div>
      )}

      {/* Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          clip={contextMenu.clip}
          decks={decks}
          currentDeckId={contextMenu.deckId}
          isActive={layerStateByClipId.has(contextMenu.clip.id)}
          isMissing={!availabilityByPath.get(contextMenu.clip.path)}
          onClose={() => setContextMenu(null)}
          onPlayNewLayer={() => triggerClip(contextMenu.clip, true)}
          onStopClip={() => engine.stopByClipId(contextMenu.clip.id)}
          onRelink={() => promptRelink(contextMenu.clip.path)}
          onRename={() => {
            const { clip, deckId } = contextMenu;
            setDialog({
              kind: 'input',
              title: 'Rename clip',
              label: 'Clip name',
              initialValue: clip.name,
              onConfirm: (newName) => {
                setDecks((prev) =>
                  prev.map((d) =>
                    d.id === deckId
                      ? {
                          ...d,
                          clips: d.clips.map((c) =>
                            c.id === clip.id ? { ...c, name: newName } : c
                          ),
                        }
                      : d
                  )
                );
                engine
                  .getLayers()
                  .filter((l) => l.clipId === clip.id)
                  .forEach((l) => engine.updateLayer(l.id, { name: newName }));
              },
            });
          }}
          onRemove={() => removeClip(contextMenu.deckId, contextMenu.clip.id)}
          onToggleFav={() => {
            const { clip, deckId } = contextMenu;
            const nextFav = !clip.fav;
            setDecks((prev) =>
              prev.map((d) =>
                d.id === deckId
                  ? {
                      ...d,
                      clips: d.clips.map((c) => (c.id === clip.id ? { ...c, fav: nextFav } : c)),
                    }
                  : d
              )
            );
            setMedia((prev) =>
              prev.map((m) => (m.path === clip.path ? { ...m, fav: nextFav } : m))
            );
          }}
          onDuplicate={() => {
            const { clip, deckId } = contextMenu;
            const copy: Clip = { ...clip, id: uid() };
            setDecks((prev) =>
              prev.map((d) => (d.id === deckId ? { ...d, clips: [...d.clips, copy] } : d))
            );
          }}
          onMoveToDeck={(targetDeckId) => {
            const { clip, deckId } = contextMenu;
            setDecks((prev) =>
              prev.map((d) => {
                if (d.id === deckId) return { ...d, clips: d.clips.filter((c) => c.id !== clip.id) };
                if (d.id === targetDeckId) return { ...d, clips: [...d.clips, clip] };
                return d;
              })
            );
          }}
          onCopyToDeck={(targetDeckId) => {
            const { clip } = contextMenu;
            const copy: Clip = { ...clip, id: uid() };
            setDecks((prev) =>
              prev.map((d) => (d.id === targetDeckId ? { ...d, clips: [...d.clips, copy] } : d))
            );
          }}
          onSetColorTag={(tag: ColorTag) => {
            const { clip, deckId } = contextMenu;
            setDecks((prev) =>
              prev.map((d) =>
                d.id === deckId
                  ? {
                      ...d,
                      clips: d.clips.map((c) => (c.id === clip.id ? { ...c, colorTag: tag } : c)),
                    }
                  : d
              )
            );
          }}
        />
      )}

      {/* Workspace Context Menu */}
      {workspaceContextMenu && (
        <WorkspaceContextMenu
          x={workspaceContextMenu.x}
          y={workspaceContextMenu.y}
          gridSize={settings.gridSize}
          blackout={blackout}
          hasActiveLayers={layers.length > 0}
          onClose={() => setWorkspaceContextMenu(null)}
          onImportMedia={() => void handleImportFilesClick()}
          onImportFolder={() => void handleImportFolderClick()}
          onAddText={addLiveTextLayer}
          onAddCamera={() => setCameraDialogOpen(true)}
          onAddVisualizer={addLiveVisualizer}
          onNewDeck={() => addDeck()}
          onCycleGridSize={cycleGridSize}
          onToggleBlackout={() => {
            const next = !blackout;
            engine.setBlackout(next);
            showStatus(next ? 'Blackout active' : 'Output restored', next ? 0 : 2500);
          }}
          onStopAll={() => engine.stopAll()}
        />
      )}

      {/* Media Library Item Context Menu */}
      {mediaContextMenu && (
        <MediaItemContextMenu
          x={mediaContextMenu.x}
          y={mediaContextMenu.y}
          asset={mediaContextMenu.asset}
          activeDeckName={activeDeck.name}
          onClose={() => setMediaContextMenu(null)}
          onAddToDeck={() => addAssetToDeck(mediaContextMenu.asset)}
          onToggleFav={() => {
            const { asset } = mediaContextMenu;
            const nextFav = !asset.fav;
            setMedia((prev) =>
              prev.map((m) => (m.id === asset.id ? { ...m, fav: nextFav } : m))
            );
            setDecks((prev) =>
              prev.map((d) => ({
                ...d,
                clips: d.clips.map((c) => (c.path === asset.path ? { ...c, fav: nextFav } : c)),
              }))
            );
          }}
          onRelink={() => promptRelink(mediaContextMenu.asset.path)}
          onCopyName={() => {
            const text = mediaContextMenu.asset.name;
            void navigator.clipboard?.writeText(text).catch(() => {});
            showStatus(`Copied "${text}"`, 1800);
          }}
          onRemoveFromLibrary={() => {
            const { asset } = mediaContextMenu;
            setMedia((prev) => prev.filter((m) => m.id !== asset.id));
            showStatus(`Removed "${asset.name}" from library`, 2200);
          }}
        />
      )}

      {/* Deck Tab Context Menu */}
      {deckContextMenu && (
        <DeckTabContextMenu
          x={deckContextMenu.x}
          y={deckContextMenu.y}
          deck={deckContextMenu.deck}
          canDelete={decks.length > 1}
          onClose={() => setDeckContextMenu(null)}
          onRename={() => {
            const targetDeck = deckContextMenu.deck;
            setDialog({
              kind: 'input',
              title: 'Rename deck',
              label: 'Deck name',
              initialValue: targetDeck.name,
              onConfirm: (v) =>
                setDecks((prev) =>
                  prev.map((item) => (item.id === targetDeck.id ? { ...item, name: v } : item))
                ),
            });
          }}
          onDuplicate={() => {
            const source = deckContextMenu.deck;
            const copy: Deck = {
              id: uid(),
              name: `${source.name} Copy`,
              clips: source.clips.map((c) => ({ ...c, id: uid() })),
            };
            setDecks((prev) => [...prev, copy]);
            setActiveDeckId(copy.id);
            showStatus(`Duplicated "${source.name}"`, 2000);
          }}
          onNewDeck={() => addDeck()}
          onDelete={() => deleteDeckById(deckContextMenu.deck.id)}
        />
      )}

      {/* Live Camera / Capture Card Dialog */}
      {cameraDialogOpen && (
        <CameraLayerDialog
          onRequestPermission={() => requestMediaPermission('camera')}
          onAddCamera={(name, stream) => {
            const created = engine.addCameraLayer(name, stream);
            setSelectedLayerId(created.id);
            if (nativeOutputActiveRef.current) {
              showStatus(
                `Live camera "${name}" active in Preview (secondary native Output does not receive camera streams)`,
                6000
              );
            } else {
              showStatus(`Live camera "${name}" active`, 3000);
            }
          }}
          onClose={() => setCameraDialogOpen(false)}
        />
      )}

      {/* Custom Dark Accept / Deny Permission Dialog (Mic / Camera / MIDI) */}
      {pendingPermission && (
        <PermissionDialog
          kind={pendingPermission.kind}
          onAccept={(remember) => void settlePermissionDialog('accept', remember)}
          onDeny={(remember) => void settlePermissionDialog('deny', remember)}
        />
      )}

      {/* Quick Audio Input Device Selector Popup */}
      {audioInputPrompt && (
        <AudioInputDialog
          initialDeviceId={settings.audioInputDeviceId || DEFAULT_AUDIO_INPUT_DEVICE_ID}
          initialSensitivity={normalizeAudioSensitivity(settings.audioInputSensitivity)}
          initialAskOnStart={settings.askAudioDeviceOnStart !== false}
          warningMessage={audioInputPrompt.warningMessage}
          onConfirm={(selection) => void handleAudioInputConfirm(selection)}
          onCancel={handleAudioInputCancel}
        />
      )}

      {/* Web MIDI Controller Setup Dialog */}
      {midiDialogOpen && (
        <MidiDialog
          connected={midiConnected}
          inputs={midiInputs}
          mappings={midiMappings}
          learningTarget={midiLearningTarget}
          error={midiError}
          onConnect={() => {
            setMidiError(null);
            void (async () => {
              const allowed = await requestMediaPermission('midi');
              if (!allowed) {
                setMidiError(
                  normalizePermissions(settingsRef.current.permissions).midi === 'deny'
                    ? 'MIDI controller access is blocked in Settings → Preferences.'
                    : 'MIDI controller permission was denied.'
                );
                return;
              }
              try {
                const inputs = await midiRef.current.connect();
                setMidiInputs(inputs);
                setMidiConnected(true);
                showStatus(
                  inputs.length > 0
                    ? `MIDI connected (${inputs.length} input)`
                    : 'MIDI enabled — plug in a controller',
                  3000
                );
              } catch (err: unknown) {
                setMidiError(formatMediaAccessError('midi', err));
              }
            })();
          }}
          onDisconnect={() => {
            midiRef.current.disconnect();
            setMidiConnected(false);
            setMidiInputs([]);
            setMidiLearningTarget(null);
          }}
          onStartLearn={setMidiLearningTarget}
          onRemoveMapping={(id) => {
            setMidiMappings((prev) => {
              const next = prev.filter((m) => m.id !== id);
              saveMidiMappings(next);
              return next;
            });
          }}
          onClearMappings={() => {
            setMidiMappings([]);
            saveMidiMappings([]);
          }}
          onClose={() => {
            setMidiLearningTarget(null);
            setMidiDialogOpen(false);
          }}
        />
      )}

      {/* Templates & Recent Projects Dialog */}
      {templatesOpen && (
        <TemplatesDialog
          templates={PROJECT_TEMPLATES}
          recentProjects={recentProjects}
          onSelectTemplate={createFromTemplate}
          onOpenRecent={handleOpenRecent}
          onRemoveRecent={(recent) => setRecentProjects(removeRecentProject(recent))}
          onClose={() => setTemplatesOpen(false)}
        />
      )}

      {/* Settings Dialog */}
      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          shortcuts={shortcuts}
          engineMetrics={engine.getMetrics()}
          getLiveEngineMetrics={() => {
            const base = engine.getMetrics();
            if (d3d11OutputActiveRef.current) {
              return { ...base, compositorBackend: 'd3d11' as const };
            }
            const out = outputOpenRef.current ? outputMetricsRef.current : null;
            if (out) {
              return {
                ...base,
                compositorBackend: out.compositorBackend,
                visibleLayers: out.visibleLayers,
                culledLayers: out.culledLayers,
                lastRenderMs: out.lastRenderMs,
              };
            }
            return base;
          }}
          initialTab={settingsInitialTab}
          updateState={{
            status: updateStatus,
            statusMessage: updateMessage,
            availableUpdate,
            progress: updateProgress,
            prefs: updatePrefs,
            updaterStatus,
            announcements: activeAnnouncements,
            onCheckNow: () => void runUpdateCheck(true),
            onToggleAutoCheck: handleToggleAutoCheck,
            onUpdateNow: handleUpdateNow,
            onRemindLater: handleRemindLater,
          }}
          onSaveSettings={handleSaveSettings}
          onSaveShortcuts={handleSaveShortcuts}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsInitialTab('output');
          }}
        />
      )}

      {/* Confirm / Input / Notice Dialogs */}
      {dialog?.kind === 'confirm' && (
        <ConfirmDialog
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.confirmLabel}
          cancelLabel={dialog.cancelLabel}
          danger={dialog.danger}
          onConfirm={() => {
            const fn = dialog.onConfirm;
            setDialog(null);
            fn();
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'input' && (
        <TextInputDialog
          title={dialog.title}
          label={dialog.label}
          initialValue={dialog.initialValue}
          onConfirm={(v) => {
            const fn = dialog.onConfirm;
            setDialog(null);
            fn(v);
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'notice' && (
        <ConfirmDialog
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.relinkPath ? 'Relink file' : 'OK'}
          cancelLabel="Close"
          onConfirm={() => {
            const relink = dialog.relinkPath;
            setDialog(null);
            if (relink) {
              promptRelink(relink);
            }
          }}
          onCancel={() => setDialog(null)}
        />
      )}
      {internalDrag && (
        <div
          aria-hidden="true"
          style={{
            transform: `translate(${internalDrag.x + 12}px, ${internalDrag.y + 12}px)`,
          }}
          className="pointer-events-none fixed left-0 top-0 z-[9999] max-w-[220px] truncate rounded-md border border-vj-primary bg-vj-surface-elevated px-2.5 py-1.5 text-[12px] font-medium text-vj-text shadow-xl"
        >
          {internalDrag.kind === 'asset' ? '+ ' : ''}
          {internalDrag.label}
        </div>
      )}
    </div>
  );
}

export function App() {
  const outputMode = useMemo(() => isOutputWindow(), []);

  return (
    <>
      {outputMode ? <RemoteOutputWindow /> : <VJexaStudio />}
      <GlobalTextContextMenuHost />
    </>
  );
}

export default App;
