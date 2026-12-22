import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  FilePlus2,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Monitor,
  MonitorOff,
  OctagonX,
  Pause,
  Play,
  Plus,
  Save,
  Search,
  Settings,
  Square,
  Star,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  Clip,
  Deck,
  LayerState,
  MediaAsset,
  MonitorInfo,
  OutputSettings,
  ShortcutActionName,
} from './types';
import {
  ACCEPT_MEDIA_ATTR,
  assetToClip,
  createDeck,
  detectMediaType,
  downloadJsonFile,
  formatTimeMs,
  getExtension,
  getFileName,
  getFolderName,
  loadLocalPreferences,
  parseProjectJson,
  probeAndThumbnail,
  saveLocalPreferences,
  serializeProject,
  snapshotProjectState,
  stripExtension,
  uid,
} from './lib/media';
import {
  eventToKeyString,
  loadShortcuts,
  normalizeKeyString,
  RESERVED_KEYS,
  saveShortcuts,
} from './lib/shortcuts';
import {
  isTauriRuntime,
  nativeCloseOutputWindow,
  nativeListMonitors,
  nativeLoadPreferences,
  nativeOpenOutputWindow,
  nativeSavePreferences,
  subscribeSceneSync,
} from './lib/tauriBridge';
import { PlaybackEngine } from './engine/PlaybackEngine';
import { SceneCanvas } from './components/SceneCanvas';
import { RemoteOutputWindow } from './components/RemoteOutputWindow';
import { SettingsDialog } from './components/SettingsDialog';
import { ContextMenu } from './components/ContextMenu';
import { ConfirmDialog, TextInputDialog } from './components/Dialogs';

const TRANSITIONS = [
  { label: 'Cut', ms: 0 },
  { label: 'Fade 0.5 s', ms: 500 },
  { label: 'Fade 1.0 s', ms: 1000 },
  { label: 'Fade 2.0 s', ms: 2000 },
];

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
  const [projectName, setProjectName] = useState('Untitled Show.json');
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [decks, setDecks] = useState<Deck[]>([initialDeck]);
  const [activeDeckId, setActiveDeckId] = useState(initialDeck.id);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LayerState[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);

  const [settings, setSettings] = useState<OutputSettings>(() => loadLocalPreferences());
  const [shortcuts, setShortcuts] = useState<Record<ShortcutActionName, string>>(() =>
    loadShortcuts()
  );
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [parallel, setParallel] = useState(true);
  const [fadeMs, setFadeMs] = useState<number>(() => loadLocalPreferences().defaultTransitionMs);
  const [blackout, setBlackout] = useState(false);
  const [masterOpacity, setMasterOpacity] = useState(100);
  const [masterMute, setMasterMute] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [nativeOutputActive, setNativeOutputActive] = useState(false);

  // Filters & navigation
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [mediaTypeFilter, setMediaTypeFilter] = useState<'all' | 'video' | 'image'>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('__ALL__');
  const [cleanSnapshot, setCleanSnapshot] = useState(() =>
    snapshotProjectState([], [initialDeck], loadLocalPreferences())
  );

  // UI state
  const [statusMsg, setStatusMsg] = useState('Ready');
  const [pendingImports, setPendingImports] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<PendingDialog>(null);
  const [draggedClipId, setDraggedClipId] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [seekDraftMs, setSeekDraftMs] = useState<number | null>(null);

  // Refs
  const mediaUrlMapRef = useRef<Map<string, string>>(new Map());
  const hiddenHostRef = useRef<HTMLDivElement | null>(null);
  const outputOverlayRef = useRef<HTMLDivElement | null>(null);
  const importFilesRef = useRef<HTMLInputElement | null>(null);
  const importFolderRef = useRef<HTMLInputElement | null>(null);
  const openProjectRef = useRef<HTMLInputElement | null>(null);
  const relinkFileRef = useRef<HTMLInputElement | null>(null);
  const relinkTargetPathRef = useRef<string | null>(null);
  const statusTimerRef = useRef<number | null>(null);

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

  // Wire PlaybackEngine lifecycle
  useEffect(() => {
    engine.setHostContainer(hiddenHostRef.current);
    engine.setErrorHandler((msg) => showStatus(msg, 7000));
    engine.setOutputConfig(settings.width, settings.height, settings.fitMode);
    engine.setMaxLayers(settings.maxLayers);
    engine.setFadeMs(fadeMs);
    engine.setParallel(parallel);
    engine.startClock();

    const unsub = engine.subscribe(() => {
      const nextLayers = engine.getLayers();
      setLayers(nextLayers);
      setBlackout(engine.getBlackout());
      setMasterOpacity(engine.getMasterOpacity());
      setMasterMute(engine.getMasterMute());
      setParallel(engine.getParallel());
      setSelectedLayerId((cur) => {
        if (cur && nextLayers.some((l) => l.id === cur)) return cur;
        return nextLayers.length > 0 ? nextLayers[nextLayers.length - 1].id : null;
      });
    });

    const unsubSync = subscribeSceneSync((msg) => {
      if (msg.type === 'REQUEST_SNAPSHOT') {
        engine.pushSyncSnapshot();
      }
    });

    return () => {
      unsub();
      unsubSync();
      engine.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  // Revoke object URLs on unmount
  useEffect(() => {
    const urls = mediaUrlMapRef.current;
    return () => {
      urls.forEach((u) => {
        if (u.startsWith('blob:')) URL.revokeObjectURL(u);
      });
      urls.clear();
    };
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

    if (isTauriRuntime()) {
      nativeLoadPreferences().then((prefs) => {
        if (active && prefs) {
          setSettings(prefs);
          setFadeMs(prefs.defaultTransitionMs);
          engine.setOutputConfig(prefs.width, prefs.height, prefs.fitMode);
          engine.setMaxLayers(prefs.maxLayers);
          engine.setFadeMs(prefs.defaultTransitionMs);
        }
      });
    }

    return () => {
      active = false;
    };
  }, [engine]);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === activeDeckId) ?? decks[0],
    [decks, activeDeckId]
  );

  const selectedLayer = useMemo(
    () => layers.find((l) => l.id === selectedLayerId) ?? null,
    [layers, selectedLayerId]
  );

  const isDirty = useMemo(
    () => snapshotProjectState(media, decks, settings) !== cleanSnapshot,
    [media, decks, settings, cleanSnapshot]
  );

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

  const importFiles = useCallback(
    (files: File[], targetDeckId?: string, createNewDeckName?: string) => {
      if (files.length === 0) return;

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
        if (file.name !== relPath && !mediaUrlMapRef.current.has(file.name)) {
          mediaUrlMapRef.current.set(file.name, url);
        }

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
        setDecks((prev) =>
          prev.map((d) =>
            d.id === deckId ? { ...d, clips: [...d.clips, ...newClips] } : d
          )
        );

        setPendingImports((n) => n + addedAssets.length);
        showStatus(`Importing ${addedAssets.length} file(s)...`, 0);

        for (const asset of addedAssets) {
          if (!asset.url) continue;
          probeAndThumbnail(asset.url, asset.mediaType).then((info) => {
            setMedia((prev) =>
              prev.map((m) =>
                m.path === asset.path
                  ? {
                      ...m,
                      thumbnail: info.thumbnail || m.thumbnail,
                      duration: info.duration || m.duration,
                      durationSec: info.durationSec,
                      width: info.width,
                      height: info.height,
                      available: true,
                    }
                  : m
              )
            );
            setDecks((prev) =>
              prev.map((d) => ({
                ...d,
                clips: d.clips.map((c) =>
                  c.path === asset.path
                    ? {
                        ...c,
                        thumbnail: info.thumbnail || c.thumbnail,
                        duration: info.duration || c.duration,
                        durationSec: info.durationSec,
                        width: info.width,
                        height: info.height,
                      }
                    : c
                ),
              }))
            );
            setPendingImports((n) => {
              const next = Math.max(0, n - 1);
              if (next === 0) {
                showStatus(
                  skipped > 0
                    ? `Imported ${addedAssets.length} file(s) · skipped ${skipped} unsupported`
                    : `Imported ${addedAssets.length} file(s)`,
                  4500
                );
              }
              return next;
            });
          });
        }
      } else if (skipped > 0) {
        showStatus(`Skipped ${skipped} unsupported file(s)`, 5000);
      }
    },
    [activeDeckId, showStatus]
  );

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

      probeAndThumbnail(url, mediaType).then((info) => {
        setMedia((prev) =>
          prev.map((m) =>
            m.path === targetPath
              ? {
                  ...m,
                  url,
                  available: true,
                  thumbnail: info.thumbnail || m.thumbnail,
                  duration: info.duration || m.duration,
                  durationSec: info.durationSec,
                  width: info.width,
                  height: info.height,
                }
              : m
          )
        );
        setDecks((prev) =>
          prev.map((d) => ({
            ...d,
            clips: d.clips.map((c) =>
              c.path === targetPath
                ? {
                    ...c,
                    thumbnail: info.thumbnail || c.thumbnail,
                    duration: info.duration || c.duration,
                    durationSec: info.durationSec,
                    width: info.width,
                    height: info.height,
                  }
                : c
            ),
          }))
        );
      });
      showStatus(`Relinked ${getFileName(targetPath)}`, 3500);
    },
    [showStatus]
  );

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
      setDecks((prev) =>
        prev.map((d) => (d.id === deckId ? { ...d, clips: [...d.clips, clip] } : d))
      );
      showStatus(`Added "${asset.name}" to deck`, 2500);
    },
    [activeDeckId, showStatus]
  );

  const addDeck = useCallback((name?: string) => {
    setDecks((prev) => {
      const next = createDeck(name || `Deck ${prev.length + 1}`);
      setActiveDeckId(next.id);
      return [...prev, next];
    });
  }, []);

  const deleteDeck = useCallback(() => {
    if (decks.length < 2) {
      showStatus('At least one deck must remain', 3000);
      return;
    }
    const remove = () => {
      const target = decks.find((d) => d.id === activeDeckId);
      target?.clips.forEach((c) => engine.stopByClipId(c.id));
      setDecks((prev) => {
        const idx = prev.findIndex((d) => d.id === activeDeckId);
        const remaining = prev.filter((d) => d.id !== activeDeckId);
        const nextActive = remaining[Math.max(0, idx - 1)] ?? remaining[0];
        if (nextActive) setActiveDeckId(nextActive.id);
        return remaining;
      });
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
  }, [decks, activeDeckId, engine, settings.confirmDeletes, showStatus]);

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

  const newProject = useCallback(() => {
    confirmDiscardIfDirty(() => {
      engine.stopAll();
      const fresh = createDeck('Deck 1');
      setProjectName('Untitled Show.json');
      setMedia([]);
      setDecks([fresh]);
      setActiveDeckId(fresh.id);
      setSelectedClipId(null);
      setSelectedFolder('__ALL__');
      setCleanSnapshot(snapshotProjectState([], [fresh], settings));
      showStatus('New project created', 2500);
    });
  }, [confirmDiscardIfDirty, engine, settings, showStatus]);

  const saveProject = useCallback(
    (askName = false) => {
      const doSave = (fileName: string) => {
        const safeName = fileName.endsWith('.json') ? fileName : `${fileName}.json`;
        const data = serializeProject(
          safeName,
          media,
          decks,
          layers,
          parallel,
          masterOpacity,
          masterMute,
          settings
        );
        downloadJsonFile(data, safeName);
        setProjectName(safeName);
        setCleanSnapshot(snapshotProjectState(media, decks, settings));
        showStatus(`Saved ${safeName}`, 3500);
      };

      if (askName) {
        setDialog({
          kind: 'input',
          title: 'Save project as',
          label: 'Project filename',
          initialValue: projectName,
          onConfirm: doSave,
        });
      } else {
        doSave(projectName);
      }
    },
    [media, decks, layers, parallel, masterOpacity, masterMute, settings, projectName, showStatus]
  );

  const openProject = useCallback(() => {
    confirmDiscardIfDirty(() => openProjectRef.current?.click());
  }, [confirmDiscardIfDirty]);

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const data = parseProjectJson(text);
        engine.stopAll();

        const loadedMedia: MediaAsset[] = data.media.map((m) => ({
          ...m,
          url: mediaUrlMapRef.current.get(m.path),
          available: mediaUrlMapRef.current.has(m.path),
        }));
        const loadedDecks: Deck[] = data.decks.map((d) => ({
          id: d.id,
          name: d.name,
          clips: d.clips,
        }));

        setProjectName(file.name);
        setMedia(loadedMedia);
        setDecks(loadedDecks);
        setActiveDeckId(loadedDecks[0].id);
        setSettings(data.settings);
        setFadeMs(data.settings.defaultTransitionMs);
        engine.setOutputConfig(data.settings.width, data.settings.height, data.settings.fitMode);
        engine.setMaxLayers(data.settings.maxLayers);
        engine.setFadeMs(data.settings.defaultTransitionMs);
        engine.setParallel(data.parallel);
        engine.setMasterOpacity(data.masterOpacity);
        engine.setMasterMute(data.masterMute);
        setCleanSnapshot(snapshotProjectState(loadedMedia, loadedDecks, data.settings));

        const missingCount = loadedMedia.filter((m) => !m.available).length;
        showStatus(
          missingCount > 0
            ? `Opened ${file.name} · ${missingCount} file(s) need relinking`
            : `Opened ${file.name}`,
          5500
        );
      } catch (err) {
        setDialog({
          kind: 'notice',
          title: 'Could not open project',
          message: err instanceof Error ? err.message : 'Invalid JSON project file.',
        });
      }
    },
    [engine, showStatus]
  );

  const openOutput = useCallback(async () => {
    if (isTauriRuntime()) {
      try {
        const opened = await nativeOpenOutputWindow(
          settings.selectedMonitorId,
          settings.width,
          settings.height,
          true
        );
        if (opened) {
          setNativeOutputActive(true);
          setOutputOpen(true);
          engine.pushSyncSnapshot();
          showStatus('Output opened on selected display', 3000);
          return;
        }
      } catch (err) {
        showStatus(
          err instanceof Error ? `Output window error: ${err.message}` : 'Failed to open output window',
          5000
        );
      }
    }

    setOutputOpen(true);
    window.setTimeout(() => {
      outputOverlayRef.current?.requestFullscreen?.().catch(() => {});
    }, 30);
    showStatus('Fullscreen output active (press Esc to exit)', 3000);
  }, [settings, engine, showStatus]);

  const closeOutput = useCallback(async () => {
    if (nativeOutputActive) {
      await nativeCloseOutputWindow().catch(() => {});
      setNativeOutputActive(false);
    }
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    setOutputOpen(false);
  }, [nativeOutputActive]);

  const toggleOutput = useCallback(() => {
    if (outputOpen) void closeOutput();
    else void openOutput();
  }, [outputOpen, closeOutput, openOutput]);

  const handleSaveSettings = useCallback(
    (next: OutputSettings) => {
      setSettings(next);
      setFadeMs(next.defaultTransitionMs);
      engine.setOutputConfig(next.width, next.height, next.fitMode);
      engine.setMaxLayers(next.maxLayers);
      engine.setFadeMs(next.defaultTransitionMs);
      saveLocalPreferences(next);
      void nativeSavePreferences(next);
      showStatus('Settings saved', 2500);
    },
    [engine, showStatus]
  );

  const handleSaveShortcuts = useCallback(
    (next: Record<ShortcutActionName, string>) => {
      setShortcuts(next);
      saveShortcuts(next);
    },
    []
  );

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
      'Import media': () => importFilesRef.current?.click(),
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
      if (settingsOpen) return;
      const seq = eventToKeyString(e);
      if (!seq) return;
      const norm = normalizeKeyString(seq);

      if (normalizeKeyString(shortcuts['Blackout output']) === norm) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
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

      if (!e.ctrlKey && !e.metaKey && !e.altKey && RESERVED_KEYS.has(e.key)) {
        const idx = parseInt(e.key, 10) - 1;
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
    dialog,
    selectedLayerId,
    selectedClipId,
    activeDeck,
    engine,
    saveProject,
    openProject,
    newProject,
    removeClip,
    closeOutput,
    toggleOutput,
    addDeck,
    triggerClip,
    showStatus,
  ]);

  const orderedLayersTopFirst = useMemo(
    () => [...layers].sort((a, b) => b.zIndex - a.zIndex),
    [layers]
  );

  const layerStateByClipId = useMemo(() => {
    const map = new Map<string, LayerState>();
    for (const l of layers) {
      if (l.clipId) map.set(l.clipId, l);
    }
    return map;
  }, [layers]);

  const seekDisplayMs = seekDraftMs ?? selectedLayer?.positionMs ?? 0;
  const seekMaxMs = selectedLayer?.durationMs ?? 0;

  return (
    <div
      className="flex h-screen w-screen flex-col bg-[#0e1015] text-[#e6e9f2] overflow-hidden"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (!isDraggingFiles) setIsDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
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
        className="pointer-events-none fixed bottom-0 right-0 h-px w-px overflow-hidden opacity-0"
      />

      {/* File inputs */}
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
        webkitdirectory=""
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

      {/* Top Toolbar */}
      <header className="flex h-[48px] shrink-0 items-center justify-between gap-4 border-b border-[#262b38] bg-[#12141c] px-4">
        {/* Brand + Project Name */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center gap-2">
            <img src="/assets/logo.png" alt="VJexa" className="h-6 w-6 rounded-sm object-contain" />
            <span className="text-[15px] font-bold tracking-tight text-[#e6e9f2] whitespace-nowrap">
              VJexa
            </span>
          </div>
          <span className="text-[#353c4e]" aria-hidden="true">
            /
          </span>
          <button
            type="button"
            onClick={() =>
              setDialog({
                kind: 'input',
                title: 'Rename project',
                label: 'Project name',
                initialValue: projectName,
                onConfirm: (v) => setProjectName(v.endsWith('.json') ? v : `${v}.json`),
              })
            }
            className="truncate text-[13px] font-medium text-[#cbd1df] hover:text-white cursor-pointer"
            title="Click to rename project"
          >
            {projectName}
            {isDirty ? ' *' : ''}
          </button>
        </div>

        {/* Center Actions */}
        <div className="flex shrink-0 items-center gap-1">
          {[
            { label: 'New', icon: FilePlus2, onClick: newProject, title: 'New project (Ctrl+N)' },
            { label: 'Open', icon: FolderOpen, onClick: openProject, title: 'Open project (Ctrl+O)' },
            { label: 'Save', icon: Save, onClick: () => saveProject(false), title: 'Save project (Ctrl+S)' },
            { label: 'Settings', icon: Settings, onClick: () => setSettingsOpen(true), title: 'Settings & shortcuts' },
          ].map((btn) => {
            const Icon = btn.icon;
            return (
              <button
                key={btn.label}
                type="button"
                title={btn.title}
                onClick={btn.onClick}
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium text-[#cbd1df] whitespace-nowrap shrink-0 transition-colors hover:bg-[#1c202c] hover:text-[#e6e9f2] cursor-pointer"
              >
                <Icon className="h-3.5 w-3.5" />
                {btn.label}
              </button>
            );
          })}
        </div>

        {/* Right Primary Output Control */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={toggleOutput}
            className={`flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              outputOpen
                ? 'bg-[#222342] text-[#a5a3ff] border border-[#6e6bf5]'
                : 'bg-[#6e6bf5] text-white hover:bg-[#8380ff]'
            }`}
          >
            {outputOpen ? <MonitorOff className="h-3.5 w-3.5" /> : <Monitor className="h-3.5 w-3.5" />}
            {outputOpen ? 'Close Output' : 'Open Output'}
          </button>
        </div>
      </header>

      {/* Main 3-Pane Studio Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: Media Library */}
        <aside className="flex w-[264px] shrink-0 flex-col border-r border-[#262b38] bg-[#151821]">
          <div className="flex items-center gap-1.5 border-b border-[#262b38] p-3">
            <button
              type="button"
              onClick={() => importFilesRef.current?.click()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#1c202c] border border-[#2d3345] px-2.5 py-1.5 text-[12px] font-medium text-[#e6e9f2] hover:border-[#6e6bf5] whitespace-nowrap cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5 text-[#8380ff]" />
              Import
            </button>
            <button
              type="button"
              onClick={() => importFolderRef.current?.click()}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[#1c202c] border border-[#2d3345] px-2.5 py-1.5 text-[12px] font-medium text-[#e6e9f2] hover:border-[#6e6bf5] whitespace-nowrap cursor-pointer"
            >
              <FolderInput className="h-3.5 w-3.5 text-[#4f86f7]" />
              Folder
            </button>
          </div>

          <div className="space-y-2 border-b border-[#262b38] p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#7c8499]" />
              <input
                type="text"
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder="Search media..."
                className="w-full rounded-md border border-[#262b38] bg-[#0e1015] py-1.5 pl-8 pr-2.5 text-[12px] text-[#e6e9f2] placeholder-[#6c7489] outline-none focus:border-[#6e6bf5]"
              />
            </div>

            <div className="flex items-center gap-1 rounded-md bg-[#0e1015] p-1">
              {(['all', 'video', 'image'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setMediaTypeFilter(mode)}
                  className={`flex-1 rounded py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                    mediaTypeFilter === mode
                      ? 'bg-[#1c202c] text-[#e6e9f2]'
                      : 'text-[#8991a7] hover:text-[#cbd1df]'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Folder Tree */}
          <div className="max-h-[144px] shrink-0 overflow-y-auto border-b border-[#262b38] px-2 py-2">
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
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedFolder(item.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#222342] text-[#e6e9f2]'
                      : 'text-[#a8b0c4] hover:bg-[#1c202c] hover:text-[#e6e9f2]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-[#8380ff]' : 'text-[#7c8499]'}`} />
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-[#7c8499]">
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Imported Media File List */}
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {filteredMedia.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                <Film className="mb-2 h-6 w-6 text-[#4b536b]" />
                <p className="text-[12px] text-[#7c8499]">
                  {media.length === 0
                    ? 'Import videos or images (MP4, MOV, MKV, WEBM, PNG, JPG, GIF).'
                    : 'No files match this filter.'}
                </p>
              </div>
            ) : (
              <div className="space-y-1">
                {filteredMedia.map((asset) => (
                  <div
                    key={asset.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-vjexa-asset', asset.id);
                    }}
                    className="group flex items-center gap-2.5 rounded-md p-1.5 transition-colors hover:bg-[#1c202c]"
                  >
                    <div className="flex h-[36px] w-[56px] shrink-0 items-center justify-center overflow-hidden rounded bg-[#090a0e]">
                      {asset.thumbnail ? (
                        <img
                          src={asset.thumbnail}
                          alt={asset.name}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : asset.mediaType === 'image' ? (
                        <ImageIcon className="h-4 w-4 text-[#5a637a]" />
                      ) : (
                        <Film className="h-4 w-4 text-[#5a637a]" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium text-[#e6e9f2]">
                        {asset.name}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#7c8499] font-mono">
                        <span className="capitalize">{asset.mediaType}</span>
                        <span aria-hidden="true">·</span>
                        <span>{asset.available ? asset.duration || asset.extension.slice(1) : 'Missing'}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      title="Add to active deck"
                      onClick={() => addAssetToDeck(asset)}
                      className="shrink-0 rounded p-1 text-[#7c8499] opacity-0 group-hover:opacity-100 hover:bg-[#2a3040] hover:text-[#e6e9f2] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

        {/* Central Workspace: Deck Tabs + Clip Grid + Transport */}
        <main className="flex min-w-0 flex-1 flex-col bg-[#0e1015]">
          {/* Deck Tab Bar */}
          <div className="flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-[#262b38] bg-[#12141c] px-3">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
              {decks.map((d) => {
                const active = d.id === activeDeck.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => setActiveDeckId(d.id)}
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
                    className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-1.5 text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#222342] text-[#e6e9f2]'
                        : 'text-[#8e97ad] hover:bg-[#1c202c] hover:text-[#e6e9f2]'
                    }`}
                  >
                    <span>{d.name}</span>
                    <span className="font-mono text-[11px] text-[#7c8499]">{d.clips.length}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => addDeck()}
                title="New deck (Ctrl+D)"
                className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] text-[#cbd1df] hover:bg-[#1c202c] hover:text-[#e6e9f2] whitespace-nowrap cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Deck
              </button>
              <button
                type="button"
                onClick={deleteDeck}
                title="Delete current deck"
                className="rounded-md p-1.5 text-[#8e97ad] hover:bg-[#3a1a1f] hover:text-[#f87171] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Clip Grid Surface */}
          <div
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('application/x-vjexa-asset')) {
                e.preventDefault();
              }
            }}
            onDrop={(e) => {
              const assetId = e.dataTransfer.getData('application/x-vjexa-asset');
              if (assetId) {
                e.preventDefault();
                e.stopPropagation();
                const asset = media.find((m) => m.id === assetId);
                if (asset) addAssetToDeck(asset);
              }
            }}
            className={`min-h-0 flex-1 overflow-y-auto p-4 transition-colors ${
              isDraggingFiles ? 'bg-[#17192b] ring-1 ring-inset ring-[#6e6bf5]' : ''
            }`}
          >
            {activeDeck.clips.length === 0 ? (
              <div className="flex h-full w-full flex-col items-center justify-center rounded-lg border border-dashed border-[#2a3040] bg-[#12141c]/50 px-6 text-center">
                <Layers className="mb-3 h-8 w-8 text-[#5c647b]" />
                <h2 className="mb-1 text-[15px] font-semibold text-[#e6e9f2]">
                  {activeDeck.name} is empty
                </h2>
                <p className="mb-4 max-w-sm text-[12px] leading-relaxed text-[#8e97ad]">
                  Drop videos or images directly here, drag from the Media Library, or click below to import files from disk.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => importFilesRef.current?.click()}
                    className="flex items-center gap-2 rounded-md bg-[#6e6bf5] px-4 py-2 text-[12px] font-semibold text-white hover:bg-[#8380ff] cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Import media
                  </button>
                  <button
                    type="button"
                    onClick={() => importFolderRef.current?.click()}
                    className="flex items-center gap-2 rounded-md border border-[#2d3345] bg-[#1c202c] px-4 py-2 text-[12px] font-medium text-[#e6e9f2] hover:border-[#6e6bf5] cursor-pointer"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                    Import folder
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-3">
                {activeDeck.clips.map((clip, idx) => {
                  const activeLayer = layerStateByClipId.get(clip.id);
                  const isMissing = !mediaUrlMapRef.current.has(clip.path);
                  const isSelected = selectedClipId === clip.id;
                  const stateText = isMissing
                    ? 'Missing'
                    : activeLayer
                    ? clip.mediaType === 'image'
                      ? 'Active'
                      : activeLayer.playing
                      ? 'Playing'
                      : 'Paused'
                    : 'Ready';

                  return (
                    <div
                      key={clip.id}
                      draggable
                      onDragStart={() => setDraggedClipId(clip.id)}
                      onDragEnd={() => setDraggedClipId(null)}
                      onDragOver={(e) => {
                        if (draggedClipId && draggedClipId !== clip.id) {
                          e.preventDefault();
                        }
                      }}
                      onDrop={(e) => {
                        if (draggedClipId && draggedClipId !== clip.id) {
                          e.preventDefault();
                          e.stopPropagation();
                          reorderClipInDeck(draggedClipId, clip.id);
                          setDraggedClipId(null);
                        }
                      }}
                      onClick={() => {
                        setSelectedClipId(clip.id);
                        triggerClip(clip);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelectedClipId(clip.id);
                        setContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          clip,
                          deckId: activeDeck.id,
                        });
                      }}
                      className={`group flex cursor-pointer flex-col overflow-hidden rounded-md border transition-colors ${
                        activeLayer
                          ? 'border-[#6e6bf5] bg-[#1e2036]'
                          : isSelected
                          ? 'border-[#4f86f7] bg-[#181c28]'
                          : 'border-[#262b38] bg-[#151821] hover:border-[#3c4358]'
                      }`}
                    >
                      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-[#090a0e]">
                        {clip.thumbnail ? (
                          <img
                            src={clip.thumbnail}
                            alt={clip.name}
                            draggable={false}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : clip.mediaType === 'image' ? (
                          <ImageIcon className="h-6 w-6 text-[#4b536b]" />
                        ) : (
                          <Film className="h-6 w-6 text-[#4b536b]" />
                        )}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/70 to-transparent" />
                        {idx < 9 && (
                          <span className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#e6e9f2]">
                            {idx + 1}
                          </span>
                        )}
                        {clip.fav && (
                          <Star className="absolute right-1.5 top-1.5 h-3.5 w-3.5 fill-[#eab308] text-[#eab308]" />
                        )}
                      </div>
                      <div className="px-2.5 py-2">
                        <div className="truncate text-[12px] font-medium text-[#e6e9f2]">
                          {clip.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-mono">
                          <span className="capitalize text-[#8991a7]">{clip.mediaType}</span>
                          <span className="text-[#4b536b]" aria-hidden="true">·</span>
                          {clip.duration && (
                            <>
                              <span className="text-[#8991a7]">{clip.duration}</span>
                              <span className="text-[#4b536b]" aria-hidden="true">·</span>
                            </>
                          )}
                          <span
                            className={
                              isMissing
                                ? 'text-[#f87171]'
                                : activeLayer
                                ? activeLayer.playing || clip.mediaType === 'image'
                                  ? 'text-[#4ade80]'
                                  : 'text-[#fbbf24]'
                                : 'text-[#7c8499]'
                            }
                          >
                            {stateText}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Transport & Seek Bar */}
          <div className="shrink-0 border-t border-[#262b38] bg-[#12141c] px-4 py-2.5">
            <div className="mb-2 flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={Math.max(0, seekMaxMs)}
                value={Math.min(seekDisplayMs, Math.max(0, seekMaxMs))}
                disabled={!selectedLayer || selectedLayer.mediaType !== 'video'}
                onMouseDown={() => setSeekDraftMs(selectedLayer?.positionMs ?? 0)}
                onTouchStart={() => setSeekDraftMs(selectedLayer?.positionMs ?? 0)}
                onChange={(e) => {
                  const ms = Number(e.target.value);
                  setSeekDraftMs(ms);
                  if (selectedLayerId) engine.seek(selectedLayerId, ms);
                }}
                onMouseUp={() => setSeekDraftMs(null)}
                onTouchEnd={() => setSeekDraftMs(null)}
                className="vj-slider flex-1"
              />
              <span className="w-[88px] shrink-0 text-right font-mono text-[11px] text-[#cbd1df]">
                {selectedLayer?.mediaType === 'image'
                  ? 'Still image'
                  : `${formatTimeMs(seekDisplayMs)} / ${formatTimeMs(seekMaxMs)}`}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!selectedLayer || selectedLayer.mediaType !== 'video'}
                  onClick={() => selectedLayerId && engine.togglePlayPause(selectedLayerId)}
                  className="flex items-center gap-1.5 rounded-md border border-[#2d3345] bg-[#1c202c] px-3 py-1.5 text-[12px] font-medium text-[#e6e9f2] hover:border-[#6e6bf5] disabled:opacity-40 cursor-pointer"
                >
                  {selectedLayer?.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {selectedLayer?.playing ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  disabled={!selectedLayer}
                  onClick={() => selectedLayerId && engine.stopLayer(selectedLayerId)}
                  className="flex items-center gap-1.5 rounded-md border border-[#2d3345] bg-[#1c202c] px-3 py-1.5 text-[12px] font-medium text-[#e6e9f2] hover:border-[#6e6bf5] disabled:opacity-40 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop layer
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => engine.pauseAll()}
                  className="rounded-md border border-[#2d3345] bg-[#1c202c] px-2.5 py-1.5 text-[12px] text-[#cbd1df] hover:border-[#6e6bf5] cursor-pointer"
                >
                  Pause all
                </button>
                <button
                  type="button"
                  onClick={() => engine.resumeAll()}
                  className="rounded-md border border-[#2d3345] bg-[#1c202c] px-2.5 py-1.5 text-[12px] text-[#cbd1df] hover:border-[#6e6bf5] cursor-pointer"
                >
                  Resume all
                </button>
                <button
                  type="button"
                  onClick={() => engine.stopAll()}
                  className="rounded-md border border-[#2d3345] bg-[#1c202c] px-2.5 py-1.5 text-[12px] text-[#cbd1df] hover:border-[#6e6bf5] cursor-pointer"
                >
                  Stop all
                </button>
                <button
                  type="button"
                  onClick={() => {
                    engine.emergencyStop();
                    showStatus('Emergency stop — blackout active', 0);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-[#dc424f] px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-[#e8505d] cursor-pointer"
                >
                  <OctagonX className="h-3.5 w-3.5" />
                  Stop & Blackout
                </button>
              </div>
            </div>
          </div>
        </main>

        {/* Right Panel: Preview Monitor + Output Controls + Layer Management */}
        <aside className="flex w-[348px] shrink-0 flex-col border-l border-[#262b38] bg-[#151821] overflow-y-auto">
          {/* Preview Monitor Section */}
          <div className="border-b border-[#262b38] p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#e6e9f2]">Preview Monitor</span>
              <span className="font-mono text-[11px] text-[#8991a7]">
                {settings.width} × {settings.height}
              </span>
            </div>
            <div className="relative aspect-video w-full overflow-hidden rounded-md border border-[#262b38] bg-black">
              <SceneCanvas
                engine={engine}
                width={Math.min(1280, settings.width)}
                height={Math.min(720, settings.height)}
                fitMode={settings.fitMode}
                className="h-full w-full"
              />
              {blackout && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/80">
                  <span className="font-mono text-[12px] font-semibold tracking-wide text-[#f87171]">
                    BLACKOUT ACTIVE
                  </span>
                </div>
              )}
            </div>

            <div className="mt-2.5 flex gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next = !blackout;
                  engine.setBlackout(next);
                  showStatus(next ? 'Blackout active' : 'Output restored', next ? 0 : 2500);
                }}
                className={`flex-1 rounded-md border px-3 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                  blackout
                    ? 'border-[#dc424f] bg-[#dc424f] text-white'
                    : 'border-[#2d3345] bg-[#1c202c] text-[#e6e9f2] hover:border-[#dc424f]'
                }`}
              >
                {blackout ? 'Restore Output' : 'Blackout (B)'}
              </button>
              <button
                type="button"
                onClick={() => engine.setMasterMute(!masterMute)}
                title="Toggle master mute"
                className={`flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-[12px] font-medium cursor-pointer ${
                  masterMute
                    ? 'border-[#6e6bf5] bg-[#222342] text-[#a5a3ff]'
                    : 'border-[#2d3345] bg-[#1c202c] text-[#cbd1df] hover:border-[#6e6bf5]'
                }`}
              >
                {masterMute ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                {masterMute ? 'Muted' : 'Audio'}
              </button>
            </div>
          </div>

          {/* Output Controls Section */}
          <div className="space-y-2.5 border-b border-[#262b38] p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#e6e9f2]">Output Controls</span>
              <span className="text-[11px] text-[#7c8499]">
                {outputOpen ? 'Output active' : 'Standby'}
              </span>
            </div>

            <select
              value={settings.selectedMonitorId}
              onChange={(e) => {
                const next = { ...settings, selectedMonitorId: e.target.value };
                setSettings(next);
                saveLocalPreferences(next);
              }}
              className="w-full rounded-md border border-[#262b38] bg-[#0e1015] px-2.5 py-1.5 text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5] cursor-pointer"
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
                aria-label="Transition"
                className="rounded-md border border-[#262b38] bg-[#0e1015] px-2 py-1.5 text-[12px] text-[#e6e9f2] outline-none focus:border-[#6e6bf5] cursor-pointer"
              >
                {TRANSITIONS.map((t) => (
                  <option key={t.ms} value={t.ms}>
                    {t.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => engine.setParallel(!parallel)}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-[12px] font-medium cursor-pointer ${
                  parallel
                    ? 'border-[#6e6bf5] bg-[#222342] text-[#e6e9f2]'
                    : 'border-[#2d3345] bg-[#1c202c] text-[#a8b0c4]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                {parallel ? 'Multi-layer' : 'Single'}
              </button>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[12px]">
                <span className="text-[#a8b0c4]">Master opacity</span>
                <span className="font-mono text-[11px] text-[#e6e9f2]">{masterOpacity}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={masterOpacity}
                onChange={(e) => engine.setMasterOpacity(Number(e.target.value))}
                className="vj-slider"
              />
            </div>
          </div>

          {/* Layer Management Panel */}
          <div className="flex min-h-0 flex-1 flex-col p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#e6e9f2]">Layers</span>
              <span className="font-mono text-[11px] text-[#8991a7]">
                {layers.length} / {settings.maxLayers}
              </span>
            </div>

            <div className="max-h-[210px] space-y-1.5 overflow-y-auto">
              {orderedLayersTopFirst.length === 0 ? (
                <div className="rounded-md border border-dashed border-[#262b38] bg-[#0e1015] px-3 py-5 text-center text-[12px] text-[#7c8499]">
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
                          ? 'border-[#6e6bf5] bg-[#1e2036]'
                          : 'border-[#262b38] bg-[#0e1015] hover:border-[#3c4358]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          engine.updateLayer(l.id, { enabled: !l.enabled });
                        }}
                        title={l.enabled ? 'Hide layer' : 'Show layer'}
                        className={`rounded p-1 cursor-pointer ${
                          l.enabled ? 'text-[#a5a3ff]' : 'text-[#5b6275]'
                        }`}
                      >
                        {l.enabled ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium text-[#e6e9f2]">
                          {l.name}
                        </div>
                        <div className="font-mono text-[10px] text-[#8991a7]">
                          <span className="capitalize">{l.mediaType}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{l.opacity}%</span>
                          {l.mediaType === 'video' && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{l.playing ? 'Playing' : 'Paused'}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          disabled={!canMoveUp}
                          title="Move layer up (higher z-index)"
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.moveLayerOrder(l.id, 'up');
                          }}
                          className="rounded p-1 text-[#8e97ad] hover:bg-[#2a3040] hover:text-[#e6e9f2] disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={!canMoveDown}
                          title="Move layer down (lower z-index)"
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.moveLayerOrder(l.id, 'down');
                          }}
                          className="rounded p-1 text-[#8e97ad] hover:bg-[#2a3040] hover:text-[#e6e9f2] disabled:opacity-25 cursor-pointer"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          title="Stop layer"
                          onClick={(e) => {
                            e.stopPropagation();
                            engine.stopLayer(l.id);
                          }}
                          className="rounded p-1 text-[#8e97ad] hover:bg-[#3a1a1f] hover:text-[#f87171] cursor-pointer"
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
              <div className="mt-3 space-y-2.5 border-t border-[#262b38] pt-3">
                <div className="truncate text-[12px] font-medium text-[#cbd1df]">
                  Inspector: {selectedLayer.name}
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="text-[#939bb0]">Opacity</span>
                    <span className="font-mono text-[#e6e9f2]">{selectedLayer.opacity}%</span>
                  </div>
                  <input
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

                {selectedLayer.mediaType === 'video' && (
                  <>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px]">
                        <span className="text-[#939bb0]">Volume</span>
                        <span className="font-mono text-[#e6e9f2]">{selectedLayer.volume}%</span>
                      </div>
                      <input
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

                    <div className="flex items-center justify-between pt-0.5 text-[12px] text-[#cbd1df]">
                      <label className="flex items-center gap-1.5 cursor-pointer">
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
                      <label className="flex items-center gap-1.5 cursor-pointer">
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
                      <label className="flex items-center gap-1.5 cursor-pointer">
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
                  </>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Bottom Status Bar */}
      <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-[#262b38] bg-[#12141c] px-4 text-[11px] text-[#8e97ad]">
        <span className="truncate">
          {pendingImports > 0 ? `Processing ${pendingImports} media item(s)...` : statusMsg}
        </span>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
          <span>{layers.length} layer{layers.length === 1 ? '' : 's'}</span>
          <span className="text-[#353c4e]" aria-hidden="true">·</span>
          <span>{settings.width}×{settings.height}</span>
          <span className="text-[#353c4e]" aria-hidden="true">·</span>
          <span className="text-[#cbd1df]">{isTauriRuntime() ? 'Tauri Desktop' : 'Web Preview'}</span>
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
            className="fixed right-4 top-4 flex items-center gap-1.5 rounded-md border border-[#353c4e] bg-[#151821]/90 px-3 py-1.5 text-[12px] font-medium text-[#e6e9f2] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[#6e6bf5] cursor-pointer"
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
          onClose={() => setContextMenu(null)}
          onPlayNewLayer={() => triggerClip(contextMenu.clip, true)}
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
                layers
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
        />
      )}

      {/* Settings Dialog */}
      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          shortcuts={shortcuts}
          onSaveSettings={handleSaveSettings}
          onSaveShortcuts={handleSaveShortcuts}
          onClose={() => setSettingsOpen(false)}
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
              relinkTargetPathRef.current = relink;
              relinkFileRef.current?.click();
            }
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </div>
  );
}

export function App() {
  const isOutputWindow = useMemo(
    () => new URLSearchParams(window.location.search).get('window') === 'output',
    []
  );

  if (isOutputWindow) {
    return <RemoteOutputWindow />;
  }

  return <VJexaStudio />;
}

export default App;
