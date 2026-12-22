import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Clip,
  Deck,
  LayerState,
  RecentItem,
  ShortcutActionName,
} from './types';
import {
  createClip,
  createDeck,
  downloadProjectFile,
  formatTimeMs,
  generateThumbnailAndDuration,
  isSupportedVideo,
  loadRecent,
  MAX_RECENT,
  parseProjectFile,
  saveRecent,
  serializeProject,
  snapshotDecks,
  uid,
} from './lib/media';
import {
  eventToKeyString,
  loadShortcuts,
  normalizeKeyString,
  RESERVED_KEYS,
  saveShortcuts,
} from './lib/shortcuts';
import { SceneCanvas } from './components/SceneCanvas';
import { ConfirmDialog, TextInputDialog } from './components/Dialogs';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { ContextMenu } from './components/ContextMenu';

const TRANSITIONS = [
  { label: 'Cut', ms: 0 },
  { label: 'Fade 0.5 s', ms: 500 },
  { label: 'Fade 1 s', ms: 1000 },
  { label: 'Fade 2 s', ms: 2000 },
];

type PendingDialog =
  | { kind: 'confirm'; title: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; onConfirm: () => void }
  | { kind: 'input'; title: string; label: string; initialValue: string; onConfirm: (value: string) => void }
  | { kind: 'notice'; title: string; message: string; relinkClipId?: string }
  | null;

interface ContextMenuState {
  x: number;
  y: number;
  clip: Clip;
  deckId: string;
}

export function App() {
  // Decks & Clips state
  const initialDeck = useMemo(() => createDeck('Deck 1'), []);
  const [decks, setDecks] = useState<Deck[]>([initialDeck]);
  const [activeDeckId, setActiveDeckId] = useState<string>(initialDeck.id);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [cleanSnapshot, setCleanSnapshot] = useState<string>(() => snapshotDecks([initialDeck]));
  const [projectName, setProjectName] = useState<string>('show.json');

  // Filtering & Recent
  const [search, setSearch] = useState('');
  const [favsOnly, setFavsOnly] = useState(false);
  const [recent, setRecent] = useState<RecentItem[]>(() => loadRecent());

  // Engine / Playback state
  const [layers, setLayers] = useState<LayerState[]>([]);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [parallel, setParallel] = useState(false);
  const [fadeMs, setFadeMs] = useState(0);
  const [blackout, setBlackout] = useState(false);
  const [masterMute, setMasterMute] = useState(false);
  const [masterOpacity, setMasterOpacity] = useState(100);
  const [outputOpen, setOutputOpen] = useState(false);
  const [outputHidden, setOutputHidden] = useState(false);
  const [shortcuts, setShortcuts] = useState<Record<ShortcutActionName, string>>(() =>
    loadShortcuts()
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [pendingThumbs, setPendingThumbs] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<PendingDialog>(null);
  const [draggedClipId, setDraggedClipId] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [seekDragging, setSeekDragging] = useState(false);
  const [seekDraftMs, setSeekDraftMs] = useState(0);
  const [displaySize, setDisplaySize] = useState(() => ({
    w: window.screen?.width || 1920,
    h: window.screen?.height || 1080,
  }));

  // Refs for real-time scene canvas & engine operations
  const fileUrlsRef = useRef<Map<string, string>>(new Map()); // path -> blob URL
  const videosRef = useRef<Map<string, HTMLVideoElement>>(new Map()); // layerId -> HTMLVideoElement
  const layersRef = useRef<LayerState[]>([]);
  const zCounterRef = useRef(0);
  const blackoutRef = useRef(false);
  const masterMuteRef = useRef(false);
  const masterOpacityRef = useRef(100);
  const heldLayerIdsRef = useRef<string[]>([]);
  const fadeTimersRef = useRef<Map<string, number>>(new Map());
  const statusTimerRef = useRef<number | null>(null);
  const hiddenVideoContainerRef = useRef<HTMLDivElement | null>(null);
  const outputOverlayRef = useRef<HTMLDivElement | null>(null);
  const relinkTargetClipIdRef = useRef<string | null>(null);

  // Hidden file input refs
  const importFilesRef = useRef<HTMLInputElement | null>(null);
  const importFolderRef = useRef<HTMLInputElement | null>(null);
  const openProjectRef = useRef<HTMLInputElement | null>(null);
  const relinkFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    layersRef.current = layers;
  }, [layers]);
  useEffect(() => {
    blackoutRef.current = blackout;
  }, [blackout]);
  useEffect(() => {
    masterMuteRef.current = masterMute;
  }, [masterMute]);
  useEffect(() => {
    masterOpacityRef.current = masterOpacity;
  }, [masterOpacity]);

  useEffect(() => {
    const onResize = () => {
      setDisplaySize({
        w: window.screen?.width || window.innerWidth,
        h: window.screen?.height || window.innerHeight,
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Cleanup object URLs & video elements on unmount
  useEffect(() => {
    const videos = videosRef.current;
    const urls = fileUrlsRef.current;
    const fades = fadeTimersRef.current;
    return () => {
      fades.forEach((raf) => cancelAnimationFrame(raf));
      fades.clear();
      videos.forEach((v) => {
        v.pause();
        v.removeAttribute('src');
        v.load();
        v.remove();
      });
      videos.clear();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const showStatus = useCallback((msg: string, durationMs = 4000) => {
    setStatusMsg(msg);
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    if (durationMs > 0) {
      statusTimerRef.current = window.setTimeout(() => {
        setStatusMsg('');
        statusTimerRef.current = null;
      }, durationMs);
    }
  }, []);

  const applyLayerMediaProps = useCallback((layer: LayerState) => {
    const v = videosRef.current.get(layer.id);
    if (!v) return;
    v.volume = Math.max(0, Math.min(1, layer.volume / 100));
    v.muted = layer.mute || !layer.enabled || masterMuteRef.current;
    v.loop = layer.loop;
  }, []);

  const stopLayer = useCallback((layerId: string) => {
    const fadeRaf = fadeTimersRef.current.get(layerId);
    if (fadeRaf !== undefined) {
      cancelAnimationFrame(fadeRaf);
      fadeTimersRef.current.delete(layerId);
    }
    const v = videosRef.current.get(layerId);
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
      v.remove();
      videosRef.current.delete(layerId);
    }
    setLayers((prev) => {
      const next = prev.filter((l) => l.id !== layerId);
      layersRef.current = next;
      return next;
    });
    setSelectedLayerId((cur) => {
      if (cur !== layerId) return cur;
      const remaining = layersRef.current;
      return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
    });
  }, []);

  const stopAll = useCallback(() => {
    fadeTimersRef.current.forEach((raf) => cancelAnimationFrame(raf));
    fadeTimersRef.current.clear();
    videosRef.current.forEach((v) => {
      v.pause();
      v.removeAttribute('src');
      v.load();
      v.remove();
    });
    videosRef.current.clear();
    heldLayerIdsRef.current = [];
    layersRef.current = [];
    setLayers([]);
    setSelectedLayerId(null);
  }, []);

  const pauseAll = useCallback((): string[] => {
    const pausedIds: string[] = [];
    layersRef.current.forEach((l) => {
      const v = videosRef.current.get(l.id);
      if (v && !v.paused) {
        v.pause();
        pausedIds.push(l.id);
      }
    });
    if (pausedIds.length > 0) {
      setLayers((prev) => {
        const next = prev.map((l) =>
          pausedIds.includes(l.id) ? { ...l, playing: false } : l
        );
        layersRef.current = next;
        return next;
      });
    }
    return pausedIds;
  }, []);

  const resumeLayers = useCallback((ids: string[]) => {
    ids.forEach((id) => {
      const v = videosRef.current.get(id);
      if (v) {
        v.play().catch(() => {});
      }
    });
    setLayers((prev) => {
      const next = prev.map((l) => (ids.includes(l.id) ? { ...l, playing: true } : l));
      layersRef.current = next;
      return next;
    });
  }, []);

  const resumeAll = useCallback(() => {
    resumeLayers(layersRef.current.map((l) => l.id));
  }, [resumeLayers]);

  const setBlackoutState = useCallback(
    (on: boolean) => {
      if (on && !blackoutRef.current) {
        heldLayerIdsRef.current = pauseAll();
      } else if (!on && blackoutRef.current) {
        resumeLayers(heldLayerIdsRef.current);
        heldLayerIdsRef.current = [];
      }
      blackoutRef.current = on;
      setBlackout(on);
      showStatus(on ? 'BLACKOUT' : 'Output restored', on ? 0 : 3000);
    },
    [pauseAll, resumeLayers, showStatus]
  );

  const handleMasterMute = useCallback(
    (on: boolean) => {
      masterMuteRef.current = on;
      setMasterMute(on);
      layersRef.current.forEach((l) => applyLayerMediaProps(l));
    },
    [applyLayerMediaProps]
  );

  const handleMasterOpacity = useCallback((value: number) => {
    masterOpacityRef.current = value;
    setMasterOpacity(value);
  }, []);

  const handleParallelToggle = useCallback(
    (on: boolean) => {
      setParallel(on);
      if (!on && layersRef.current.length > 1) {
        const toStop = layersRef.current.slice(0, -1).map((l) => l.id);
        toStop.forEach((id) => stopLayer(id));
      }
    },
    [stopLayer]
  );

  const addRecentItem = useCallback((path: string) => {
    const name = path.split(/[/\\]/).pop() ?? path;
    setRecent((prev) => {
      const filtered = prev.filter((item) => item.path !== path);
      const next = [{ name, path }, ...filtered].slice(0, MAX_RECENT);
      saveRecent(next);
      return next;
    });
  }, []);

  const triggerClip = useCallback(
    (clip: Clip) => {
      const objectUrl = fileUrlsRef.current.get(clip.path);
      if (!objectUrl) {
        setDialog({
          kind: 'notice',
          title: 'Missing video',
          message: `File not found in this browser session:\n${clip.path}\n\nClick "Relink file" to select the video from your computer.`,
          relinkClipId: clip.id,
        });
        return;
      }

      const oldIds = layersRef.current
        .filter((l) => !parallel || l.clipId === clip.id)
        .map((l) => l.id);

      if (fadeMs === 0) {
        oldIds.forEach((id) => stopLayer(id));
      }

      // Cap decoders at 6 just like engine.py
      while (layersRef.current.length >= 6) {
        stopLayer(layersRef.current[0].id);
      }

      const layerId = uid();
      zCounterRef.current += 1;

      const newLayer: LayerState = {
        id: layerId,
        clipId: clip.id,
        clipName: clip.name,
        path: clip.path,
        objectUrl,
        z: zCounterRef.current,
        enabled: true,
        playing: true,
        volume: clip.volume,
        opacity: clip.opacity,
        fadeFactor: fadeMs > 0 ? 0 : 1,
        loop: clip.loop,
        mute: clip.mute,
        positionMs: 0,
        durationMs: clip.durationSec > 0 ? Math.floor(clip.durationSec * 1000) : 0,
      };

      const video = document.createElement('video');
      video.src = objectUrl;
      video.playsInline = true;
      video.preload = 'auto';
      video.loop = clip.loop;
      video.volume = Math.max(0, Math.min(1, clip.volume / 100));
      video.muted = clip.mute || masterMuteRef.current;

      video.addEventListener('play', () => {
        setLayers((prev) => {
          const next = prev.map((l) => (l.id === layerId ? { ...l, playing: true } : l));
          layersRef.current = next;
          return next;
        });
      });

      video.addEventListener('pause', () => {
        setLayers((prev) => {
          const next = prev.map((l) => (l.id === layerId ? { ...l, playing: false } : l));
          layersRef.current = next;
          return next;
        });
      });

      video.addEventListener('ended', () => {
        const cur = layersRef.current.find((l) => l.id === layerId);
        if (cur && !cur.loop) {
          stopLayer(layerId);
        }
      });

      video.addEventListener('loadedmetadata', () => {
        const durMs = Number.isFinite(video.duration) ? Math.floor(video.duration * 1000) : 0;
        setLayers((prev) => {
          const next = prev.map((l) => (l.id === layerId ? { ...l, durationMs: durMs } : l));
          layersRef.current = next;
          return next;
        });
      });

      video.addEventListener('error', () => {
        stopLayer(layerId);
        showStatus(`Cannot play ${clip.name}: unsupported video format or codec`, 8000);
      });

      hiddenVideoContainerRef.current?.appendChild(video);
      videosRef.current.set(layerId, video);

      const nextLayers = [...layersRef.current, newLayer];
      layersRef.current = nextLayers;
      setLayers(nextLayers);
      setSelectedLayerId(layerId);

      video.play().catch(() => {
        // Autoplay might require interaction; clip is triggered by click/key so usually succeeds.
      });

      if (fadeMs > 0) {
        const start = performance.now();
        const step = (now: number) => {
          const progress = Math.min(1, (now - start) / fadeMs);
          setLayers((prev) => {
            const next = prev.map((l) =>
              l.id === layerId ? { ...l, fadeFactor: progress } : l
            );
            layersRef.current = next;
            return next;
          });
          if (progress < 1) {
            fadeTimersRef.current.set(layerId, requestAnimationFrame(step));
          } else {
            fadeTimersRef.current.delete(layerId);
            oldIds.forEach((id) => stopLayer(id));
          }
        };
        fadeTimersRef.current.set(layerId, requestAnimationFrame(step));
      }
    },
    [parallel, fadeMs, stopLayer, showStatus]
  );

  // Sync seek bar and time every 200ms (matching QTimer interval=200)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (layersRef.current.length === 0) return;
      setLayers((prev) => {
        let changed = false;
        const next = prev.map((l) => {
          const v = videosRef.current.get(l.id);
          if (!v) return l;
          const posMs = Math.floor((v.currentTime || 0) * 1000);
          const durMs =
            Number.isFinite(v.duration) && v.duration > 0
              ? Math.floor(v.duration * 1000)
              : l.durationMs;
          const playing = !v.paused && !v.ended;
          if (
            Math.abs(posMs - l.positionMs) > 40 ||
            durMs !== l.durationMs ||
            playing !== l.playing
          ) {
            changed = true;
            return { ...l, positionMs: posMs, durationMs: durMs, playing };
          }
          return l;
        });
        if (changed) {
          layersRef.current = next;
          return next;
        }
        return prev;
      });
    }, 200);
    return () => clearInterval(timer);
  }, []);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === activeDeckId) ?? decks[0],
    [decks, activeDeckId]
  );

  const selectedLayer = useMemo(
    () => layers.find((l) => l.id === selectedLayerId) ?? null,
    [layers, selectedLayerId]
  );

  const importFileList = useCallback(
    (files: File[], targetDeckId?: string, newDeckName?: string) => {
      if (files.length === 0) return;

      let deckId = targetDeckId ?? activeDeckId;
      if (newDeckName) {
        const created = createDeck(newDeckName);
        setDecks((prev) => [...prev, created]);
        setActiveDeckId(created.id);
        deckId = created.id;
      }

      const newClips: Clip[] = [];
      let skipped = 0;

      for (const file of files) {
        const path = file.webkitRelativePath || file.name;
        if (!isSupportedVideo(file.name)) {
          skipped += 1;
          continue;
        }
        // Store or refresh live Blob URL (also auto-relinks matching paths!)
        const existingUrl = fileUrlsRef.current.get(path);
        if (existingUrl) URL.revokeObjectURL(existingUrl);
        const url = URL.createObjectURL(file);
        fileUrlsRef.current.set(path, url);
        // Also map by plain file name if dropped from folder so projects can match easily
        if (file.name !== path && !fileUrlsRef.current.has(file.name)) {
          fileUrlsRef.current.set(file.name, url);
        }

        const clip = createClip(path);
        newClips.push(clip);
        addRecentItem(path);
      }

      if (newClips.length > 0) {
        setDecks((prev) =>
          prev.map((d) =>
            d.id === deckId ? { ...d, clips: [...d.clips, ...newClips] } : d
          )
        );

        // Background thumbnail & duration extraction
        setPendingThumbs((p) => p + newClips.length);
        showStatus('Loading thumbnails...', 0);

        for (const clip of newClips) {
          const url = fileUrlsRef.current.get(clip.path);
          if (!url) continue;
          generateThumbnailAndDuration(url).then(({ thumbnail, duration, durationSec }) => {
            setDecks((prev) =>
              prev.map((d) => ({
                ...d,
                clips: d.clips.map((c) =>
                  c.path === clip.path ? { ...c, thumbnail: thumbnail || c.thumbnail, duration, durationSec } : c
                ),
              }))
            );
            setPendingThumbs((p) => {
              const next = Math.max(0, p - 1);
              if (next === 0) showStatus('', 100);
              return next;
            });
          });
        }
      }

      if (skipped > 0) {
        showStatus(`Skipped ${skipped} unsupported file(s)`, 6000);
      }
    },
    [activeDeckId, addRecentItem, showStatus]
  );

  const handleRelinkFile = useCallback(
    (file: File, clipId: string) => {
      if (!isSupportedVideo(file.name)) {
        showStatus('Unsupported video file format', 5000);
        return;
      }
      const targetClip = decks.flatMap((d) => d.clips).find((c) => c.id === clipId);
      if (!targetClip) return;

      const url = URL.createObjectURL(file);
      fileUrlsRef.current.set(targetClip.path, url);
      addRecentItem(targetClip.path);

      generateThumbnailAndDuration(url).then(({ thumbnail, duration, durationSec }) => {
        setDecks((prev) =>
          prev.map((d) => ({
            ...d,
            clips: d.clips.map((c) =>
              c.path === targetClip.path
                ? { ...c, thumbnail: thumbnail || c.thumbnail, duration, durationSec }
                : c
            ),
          }))
        );
      });
      showStatus(`Relinked ${targetClip.name}`, 3000);
    },
    [decks, addRecentItem, showStatus]
  );

  const addDeck = useCallback((name?: string) => {
    setDecks((prev) => {
      const deck = createDeck(name || `Deck ${prev.length + 1}`);
      setActiveDeckId(deck.id);
      return [...prev, deck];
    });
  }, []);

  const deleteDeck = useCallback(() => {
    if (decks.length < 2) return;
    setDialog({
      kind: 'confirm',
      title: 'Delete deck',
      message: 'Delete this deck and its clip slots? Video files are kept.',
      confirmLabel: 'Yes',
      cancelLabel: 'No',
      danger: true,
      onConfirm: () => {
        const deck = decks.find((d) => d.id === activeDeckId);
        if (deck) {
          const clipIds = new Set(deck.clips.map((c) => c.id));
          layersRef.current
            .filter((l) => clipIds.has(l.clipId))
            .forEach((l) => stopLayer(l.id));
        }
        setDecks((prev) => {
          const idx = prev.findIndex((d) => d.id === activeDeckId);
          const next = prev.filter((d) => d.id !== activeDeckId);
          const nextActive = next[Math.max(0, idx - 1)] ?? next[0];
          if (nextActive) setActiveDeckId(nextActive.id);
          return next;
        });
      },
    });
  }, [decks, activeDeckId, stopLayer]);

  const removeClip = useCallback(
    (deckId: string, clipId: string, askConfirm = false) => {
      const doRemove = () => {
        layersRef.current
          .filter((l) => l.clipId === clipId)
          .forEach((l) => stopLayer(l.id));
        setDecks((prev) =>
          prev.map((d) =>
            d.id === deckId ? { ...d, clips: d.clips.filter((c) => c.id !== clipId) } : d
          )
        );
        if (selectedClipId === clipId) setSelectedClipId(null);
      };

      if (askConfirm) {
        setDialog({
          kind: 'confirm',
          title: 'Remove clip',
          message: 'Remove this clip from the deck?',
          confirmLabel: 'Yes',
          cancelLabel: 'No',
          danger: true,
          onConfirm: doRemove,
        });
      } else {
        doRemove();
      }
    },
    [selectedClipId, stopLayer]
  );

  const togglePlayPauseSelected = useCallback(() => {
    if (!selectedLayerId) return;
    const v = videosRef.current.get(selectedLayerId);
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, [selectedLayerId]);

  const emergencyStop = useCallback(() => {
    stopAll();
    blackoutRef.current = true;
    setBlackout(true);
    showStatus('BLACKOUT', 0);
  }, [stopAll, showStatus]);

  const openOutput = useCallback(() => {
    setOutputOpen(true);
    setOutputHidden(false);
    // Request browser fullscreen on the output overlay if supported
    window.setTimeout(() => {
      outputOverlayRef.current?.requestFullscreen?.().catch(() => {});
    }, 30);
  }, []);

  const closeOutput = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    setOutputOpen(false);
    setOutputHidden(false);
  }, []);

  const toggleOutput = useCallback(() => {
    if (outputOpen && !outputHidden) closeOutput();
    else openOutput();
  }, [outputOpen, outputHidden, closeOutput, openOutput]);

  const hideShowOutput = useCallback(() => {
    if (!outputOpen) openOutput();
    else setOutputHidden((prev) => !prev);
  }, [outputOpen, openOutput]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && outputOpen) {
        // Keep overlay open until explicitly closed or Esc pressed
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [outputOpen]);

  const confirmDiscardIfDirty = useCallback(
    (proceed: () => void) => {
      const currentSnap = snapshotDecks(decks);
      if (currentSnap === cleanSnapshot) {
        proceed();
        return;
      }
      setDialog({
        kind: 'confirm',
        title: 'Unsaved changes',
        message: 'Discard unsaved changes to this project?',
        confirmLabel: 'Yes',
        cancelLabel: 'No',
        danger: true,
        onConfirm: proceed,
      });
    },
    [decks, cleanSnapshot]
  );

  const newProject = useCallback(() => {
    confirmDiscardIfDirty(() => {
      stopAll();
      const fresh = createDeck('Deck 1');
      setDecks([fresh]);
      setActiveDeckId(fresh.id);
      setSelectedClipId(null);
      setProjectName('show.json');
      setCleanSnapshot(snapshotDecks([fresh]));
      showStatus('New project created', 2500);
    });
  }, [confirmDiscardIfDirty, stopAll, showStatus]);

  const saveProject = useCallback(
    (askName = false) => {
      setSearch('');
      setFavsOnly(false);
      const doSave = (fileName: string) => {
        const data = serializeProject(decks, parallel);
        downloadProjectFile(data, fileName);
        setProjectName(fileName.endsWith('.json') ? fileName : `${fileName}.json`);
        setCleanSnapshot(snapshotDecks(decks));
        showStatus('Saved', 3000);
      };

      if (askName) {
        setDialog({
          kind: 'input',
          title: 'Save project as',
          label: 'Filename',
          initialValue: projectName,
          onConfirm: doSave,
        });
      } else {
        doSave(projectName);
      }
    },
    [decks, parallel, projectName, showStatus]
  );

  const openProject = useCallback(() => {
    confirmDiscardIfDirty(() => {
      openProjectRef.current?.click();
    });
  }, [confirmDiscardIfDirty]);

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const data = parseProjectFile(text);
        stopAll();
        const loadedDecks: Deck[] = data.decks.map((d) =>
          createDeck(
            d.name,
            (d.clips || []).map((c) =>
              createClip(c.path, {
                name: c.name,
                duration: c.duration || '',
                volume: typeof c.volume === 'number' ? c.volume : 100,
                opacity: typeof c.opacity === 'number' ? c.opacity : 100,
                loop: typeof c.loop === 'boolean' ? c.loop : true,
                mute: Boolean(c.mute),
                fav: Boolean(c.fav),
              })
            )
          )
        );
        setDecks(loadedDecks);
        setActiveDeckId(loadedDecks[0].id);
        setParallel(Boolean(data.parallel));
        setProjectName(file.name);
        setCleanSnapshot(snapshotDecks(loadedDecks));
        showStatus(`Opened ${file.name}`, 3000);
      } catch (err) {
        setDialog({
          kind: 'notice',
          title: 'Could not open project',
          message: err instanceof Error ? err.message : 'Invalid project file.',
        });
      }
    },
    [stopAll, showStatus]
  );

  const updateLayerProp = useCallback(
    (key: 'volume' | 'opacity' | 'mute' | 'loop' | 'enabled', value: number | boolean) => {
      if (!selectedLayerId) return;
      const target = layersRef.current.find((l) => l.id === selectedLayerId);
      if (!target) return;

      setLayers((prev) => {
        const next = prev.map((l) =>
          l.id === selectedLayerId ? { ...l, [key]: value } : l
        );
        layersRef.current = next;
        const updated = next.find((l) => l.id === selectedLayerId);
        if (updated) applyLayerMediaProps(updated);
        return next;
      });

      if (key !== 'enabled') {
        setDecks((prev) =>
          prev.map((d) => ({
            ...d,
            clips: d.clips.map((c) =>
              c.id === target.clipId ? { ...c, [key]: value } : c
            ),
          }))
        );
      }
    },
    [selectedLayerId, applyLayerMediaProps]
  );

  const visibleClips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeDeck.clips.filter((c) => {
      if (favsOnly && !c.fav) return false;
      if (q && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [activeDeck, search, favsOnly]);

  // Global keyboard shortcuts
  useEffect(() => {
    const actions: Record<ShortcutActionName, () => void> = {
      'Play / pause layer': togglePlayPauseSelected,
      'Close output': closeOutput,
      'Toggle fullscreen output': toggleOutput,
      Blackout: () => setBlackoutState(true),
      'Resume from blackout': () => setBlackoutState(false),
      'Stop all': stopAll,
      'Pause all': () => {
        pauseAll();
      },
      'Resume all': resumeAll,
      'Master mute': () => handleMasterMute(!masterMuteRef.current),
      'Show / hide output': hideShowOutput,
      'Remove clip': () => {
        if (selectedClipId && activeDeck) {
          removeClip(activeDeck.id, selectedClipId, true);
        }
      },
      Save: () => saveProject(false),
      Open: openProject,
      New: newProject,
      'Save as': () => saveProject(true),
      'Import videos': () => importFilesRef.current?.click(),
      'New deck': () => addDeck(),
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutsOpen) return;
      const seq = eventToKeyString(e);
      if (!seq) return;
      const norm = normalizeKeyString(seq);

      // Allow Blackout even when a dialog is open (matching shortcuts.py)
      if (normalizeKeyString(shortcuts.Blackout) === norm) {
        e.preventDefault();
        actions.Blackout();
        return;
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

      // Extra hardcoded toolbar shortcuts
      if (norm === 'ctrl+shift+i') {
        e.preventDefault();
        importFolderRef.current?.click();
        return;
      }
      if (norm === 'ctrl+shift+d') {
        e.preventDefault();
        deleteDeck();
        return;
      }

      // Keys 1-9 trigger clips in active deck
      if (!e.ctrlKey && !e.metaKey && !e.altKey && RESERVED_KEYS.has(e.key)) {
        const idx = parseInt(e.key, 10) - 1;
        const clip = visibleClips[idx];
        if (clip) {
          e.preventDefault();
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
    shortcutsOpen,
    dialog,
    visibleClips,
    activeDeck,
    selectedClipId,
    togglePlayPauseSelected,
    closeOutput,
    toggleOutput,
    setBlackoutState,
    stopAll,
    pauseAll,
    resumeAll,
    handleMasterMute,
    hideShowOutput,
    removeClip,
    saveProject,
    openProject,
    newProject,
    addDeck,
    deleteDeck,
    triggerClip,
  ]);

  // Drag & Drop external files into window
  const handleWindowDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      if (!isDraggingFiles) setIsDraggingFiles(true);
    }
  };

  const handleWindowDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) setIsDraggingFiles(false);
  };

  const handleWindowDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      importFileList(Array.from(e.dataTransfer.files));
    }
  };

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

  const toolbarButtons: Array<{
    label: string;
    icon: string;
    title: string;
    onClick: () => void;
    checked?: boolean;
  }> = [
    { label: 'New', icon: 'new', title: 'New project (Ctrl+N)', onClick: newProject },
    { label: 'Open', icon: 'open', title: 'Open project (Ctrl+O)', onClick: openProject },
    { label: 'Save', icon: 'save', title: 'Save project (Ctrl+S)', onClick: () => saveProject(false) },
    { label: 'Save as', icon: 'save', title: 'Save project as (Ctrl+Shift+S)', onClick: () => saveProject(true) },
    { label: 'Import videos', icon: 'import', title: 'Import videos (Ctrl+I)', onClick: () => importFilesRef.current?.click() },
    { label: 'Import folder', icon: 'folder', title: 'Import folder as deck (Ctrl+Shift+I)', onClick: () => importFolderRef.current?.click() },
    { label: 'New deck', icon: 'deck', title: 'New deck (Ctrl+D)', onClick: () => addDeck() },
    { label: 'Delete deck', icon: 'trash', title: 'Delete deck (Ctrl+Shift+D)', onClick: deleteDeck },
    {
      label: 'Favorites',
      icon: 'star',
      title: 'Filter favorite clips',
      onClick: () => setFavsOnly((v) => !v),
      checked: favsOnly,
    },
  ];

  const playingByClipId = useMemo(() => {
    const map = new Map<string, 'Playing' | 'Paused'>();
    layers.forEach((l) => {
      map.set(l.clipId, l.playing ? 'Playing' : 'Paused');
    });
    return map;
  }, [layers]);

  const seekPosMs = seekDragging ? seekDraftMs : selectedLayer?.positionMs ?? 0;
  const seekDurMs = selectedLayer?.durationMs ?? 0;

  return (
    <div
      className="flex h-screen w-screen flex-col bg-[#1b1d21] text-[#dfe2e7] overflow-hidden"
      onDragOver={handleWindowDragOver}
      onDragLeave={handleWindowDragLeave}
      onDrop={handleWindowDrop}
    >
      {/* Hidden video decoder elements for the shared scene */}
      <div
        ref={hiddenVideoContainerRef}
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 right-0 h-px w-px overflow-hidden opacity-0"
      />

      {/* Hidden file inputs */}
      <input
        ref={importFilesRef}
        type="file"
        multiple
        accept=".mp4,.mov,.avi,.mkv,.wmv,.mpeg,.mpg,.m4v,.webm,video/*"
        className="hidden"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          importFileList(files);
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
            importFileList(files, undefined, folderName);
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
          if (file) handleOpenProjectFile(file);
        }}
      />
      <input
        ref={relinkFileRef}
        type="file"
        accept=".mp4,.mov,.avi,.mkv,.wmv,.mpeg,.mpg,.m4v,.webm,video/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          const clipId = relinkTargetClipIdRef.current;
          relinkTargetClipIdRef.current = null;
          if (file && clipId) handleRelinkFile(file, clipId);
        }}
      />

      {/* Toolbar matching QToolBar in main_window.py */}
      <header className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-[#30343b] bg-[#1b1d21] px-2 py-1">
        <div className="mr-2 flex shrink-0 items-center gap-1.5">
          <img src="/assets/logo.png" alt="VJexa" className="h-6 w-6 object-contain" />
          <span className="text-[13px] font-bold tracking-tight text-[#dfe2e7]">
            VJexa
          </span>
        </div>

        {toolbarButtons.map((btn) => (
          <button
            key={btn.label}
            type="button"
            title={btn.title}
            onClick={btn.onClick}
            className={`flex shrink-0 items-center gap-1.5 rounded-[4px] px-2 py-[5px] text-[12px] text-[#dfe2e7] transition-colors cursor-pointer ${
              btn.checked ? 'bg-[#2a2d33] ring-1 ring-[#2fc4d9]/60' : 'hover:bg-[#2a2d33]'
            }`}
          >
            <img src={`/assets/icons/${btn.icon}.svg`} alt="" className="h-4 w-4 shrink-0" />
            <span>{btn.label}</span>
          </button>
        ))}

        <div className="ml-2 flex shrink-0 items-center gap-1.5 text-[12px] text-[#dfe2e7]">
          <span className="text-[#b8c0cc]">Transition</span>
          <select
            value={fadeMs}
            onChange={(e) => setFadeMs(Number(e.target.value))}
            className="border border-[#30343b] bg-[#121316] px-2 py-1 text-[12px] text-[#dfe2e7] outline-none focus:border-[#2fc4d9] cursor-pointer"
          >
            {TRANSITIONS.map((t) => (
              <option key={t.ms} value={t.ms}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          title="Keyboard shortcuts"
          onClick={() => setShortcutsOpen(true)}
          className="ml-1 flex shrink-0 items-center gap-1.5 rounded-[4px] px-2 py-[5px] text-[12px] text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
        >
          <img src="/assets/icons/edit.svg" alt="" className="h-4 w-4 shrink-0" />
          <span>Shortcuts</span>
        </button>
      </header>

      {/* Main 3-column workspace matching QSplitter([230, 900, 340]) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar */}
        <aside className="flex w-[220px] shrink-0 flex-col gap-2 border-r border-[#30343b] bg-[#1b1d21] p-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search videos"
            className="w-full border border-[#30343b] bg-[#121316] px-2 py-1 text-[12px] text-[#dfe2e7] placeholder-[#7d8592] outline-none focus:border-[#2fc4d9]"
          />
          <div className="text-[11px] leading-snug text-[#b8c0cc]">
            Recently imported (click to add to deck)
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto border border-[#30343b] bg-[#121316]">
            {recent.length === 0 ? (
              <div className="p-2 text-[11px] text-[#7d8592]">No recent files</div>
            ) : (
              recent.map((item) => {
                const available = fileUrlsRef.current.has(item.path);
                return (
                  <button
                    key={item.path}
                    type="button"
                    title={item.path}
                    onClick={() => {
                      if (available) {
                        const clip = createClip(item.path);
                        setDecks((prev) =>
                          prev.map((d) =>
                            d.id === activeDeck.id
                              ? { ...d, clips: [...d.clips, clip] }
                              : d
                          )
                        );
                        const url = fileUrlsRef.current.get(item.path);
                        if (url) {
                          generateThumbnailAndDuration(url).then(
                            ({ thumbnail, duration, durationSec }) => {
                              setDecks((prev) =>
                                prev.map((d) => ({
                                  ...d,
                                  clips: d.clips.map((c) =>
                                    c.id === clip.id
                                      ? { ...c, thumbnail, duration, durationSec }
                                      : c
                                  ),
                                }))
                              );
                            }
                          );
                        }
                      } else {
                        showStatus(
                          `Re-import "${item.name}" from disk to use it in this session`,
                          5000
                        );
                      }
                    }}
                    className={`block w-full truncate border-b border-[#1f2228] px-2 py-1.5 text-left text-[12px] hover:bg-[#20343a] cursor-pointer ${
                      available ? 'text-[#dfe2e7]' : 'text-[#7d8592]'
                    }`}
                  >
                    {item.name}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Center Pane: Deck Tabs + Grid + Seek Bar + Controls */}
        <main className="flex min-w-0 flex-1 flex-col bg-[#1b1d21] p-2">
          {/* Deck Tabs */}
          <div className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[#30343b]">
            {decks.map((d) => {
              const active = d.id === activeDeck.id;
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setActiveDeckId(d.id)}
                  onDoubleClick={() => {
                    setDialog({
                      kind: 'input',
                      title: 'Rename deck',
                      label: 'Name',
                      initialValue: d.name,
                      onConfirm: (newName) => {
                        setDecks((prev) =>
                          prev.map((item) =>
                            item.id === d.id ? { ...item, name: newName } : item
                          )
                        );
                      },
                    });
                  }}
                  title="Double-click to rename deck"
                  className={`shrink-0 px-4 py-1.5 text-[12px] cursor-pointer border-b-2 transition-colors ${
                    active
                      ? 'border-[#2fc4d9] bg-[#23262c] text-[#dfe2e7] font-medium'
                      : 'border-transparent text-[#9ea6b2] hover:bg-[#23262c] hover:text-[#dfe2e7]'
                  }`}
                >
                  {d.name}
                </button>
              );
            })}
          </div>

          {/* Clip Grid */}
          <div
            className={`relative mt-1 min-h-0 flex-1 overflow-y-auto border bg-[#121316] p-2 ${
              isDraggingFiles ? 'border-[#2fc4d9] ring-1 ring-[#2fc4d9]' : 'border-[#30343b]'
            }`}
          >
            {visibleClips.length === 0 ? (
              <div className="flex h-full w-full items-center justify-center text-center text-[13px] text-[#7d8592]">
                Drop videos or folders here, or press Ctrl+I
              </div>
            ) : (
              <div className="flex flex-wrap content-start gap-2">
                {visibleClips.map((clip, idx) => {
                  const playState = playingByClipId.get(clip.id);
                  const isMissing = !fileUrlsRef.current.has(clip.path);
                  const stateLabel = isMissing ? 'MISSING' : playState || 'Ready';
                  const isSelected = selectedClipId === clip.id;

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
                      className={`group flex w-[178px] cursor-pointer flex-col border-2 p-1.5 transition-colors ${
                        isSelected
                          ? 'border-[#2fc4d9]'
                          : 'border-[#30343b] hover:border-[#4c535f]'
                      } ${
                        playState
                          ? 'bg-[#1f5560]'
                          : isSelected
                          ? 'bg-[#20343a]'
                          : 'bg-[#121316]'
                      }`}
                    >
                      <div className="relative mb-1.5 flex h-[92px] w-full items-center justify-center overflow-hidden bg-black">
                        {clip.thumbnail ? (
                          <img
                            src={clip.thumbnail}
                            alt={clip.name}
                            draggable={false}
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <img
                            src="/assets/icons/film.svg"
                            alt=""
                            draggable={false}
                            className="h-8 w-8 opacity-50"
                          />
                        )}
                        {idx < 9 && (
                          <span className="absolute left-1 top-1 bg-black/75 px-1 py-0.5 text-[10px] font-mono text-[#dfe2e7]">
                            {idx + 1}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-center text-[12px] leading-tight text-[#dfe2e7]">
                        {clip.fav ? '★ ' : ''}
                        {clip.name}
                      </div>
                      <div
                        className={`mt-0.5 truncate text-center text-[11px] leading-tight ${
                          isMissing
                            ? 'text-[#f08c92]'
                            : playState
                            ? 'text-[#a5eef7]'
                            : 'text-[#8e96a3]'
                        }`}
                      >
                        {clip.duration ? `${clip.duration}  ` : ''}
                        {stateLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Seek Bar */}
          <div className="mt-2 flex shrink-0 items-center gap-3 px-0.5">
            <input
              type="range"
              min={0}
              max={Math.max(0, seekDurMs)}
              value={Math.min(seekPosMs, Math.max(0, seekDurMs))}
              disabled={!selectedLayer}
              onMouseDown={() => {
                setSeekDragging(true);
                setSeekDraftMs(seekPosMs);
              }}
              onTouchStart={() => {
                setSeekDragging(true);
                setSeekDraftMs(seekPosMs);
              }}
              onChange={(e) => {
                const ms = Number(e.target.value);
                setSeekDraftMs(ms);
                if (selectedLayerId) {
                  const v = videosRef.current.get(selectedLayerId);
                  if (v) v.currentTime = ms / 1000;
                }
              }}
              onMouseUp={() => setSeekDragging(false)}
              onTouchEnd={() => setSeekDragging(false)}
              className="vj-slider flex-1 disabled:opacity-40"
            />
            <span className="w-[82px] shrink-0 text-right font-mono text-[12px] text-[#dfe2e7]">
              {formatTimeMs(seekPosMs)} / {formatTimeMs(seekDurMs)}
            </span>
          </div>

          {/* Transport Controls */}
          <div className="mt-2 flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlayPauseSelected}
              className="flex flex-1 items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] active:bg-[#121316] cursor-pointer"
            >
              <img src="/assets/icons/play.svg" alt="" className="h-4 w-4" />
              Play / Pause
            </button>
            <button
              type="button"
              onClick={() => selectedLayerId && stopLayer(selectedLayerId)}
              className="flex flex-1 items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] active:bg-[#121316] cursor-pointer"
            >
              <img src="/assets/icons/stop.svg" alt="" className="h-4 w-4" />
              Stop layer
            </button>
            <button
              type="button"
              onClick={emergencyStop}
              className="flex flex-1 items-center justify-center gap-2 border border-[#3b4048] bg-[#a62f36] px-3 py-1.5 text-[12px] font-medium text-white hover:border-[#2fc4d9] active:bg-[#7d2025] cursor-pointer"
            >
              <img src="/assets/icons/alert.svg" alt="" className="h-4 w-4" />
              EMERGENCY STOP (Esc)
            </button>
          </div>
        </main>

        {/* Right Sidebar (scrollable, matching QScrollArea minWidth 360) */}
        <aside className="flex w-[348px] shrink-0 flex-col gap-1.5 overflow-y-auto border-l border-[#30343b] bg-[#1b1d21] p-2.5">
          <div className="text-[12px] text-[#dfe2e7]">Output preview</div>
          <div className="flex h-[180px] w-[320px] shrink-0 items-center justify-center self-center bg-black border border-[#30343b]">
            <SceneCanvas
              layersRef={layersRef}
              videosRef={videosRef}
              blackoutRef={blackoutRef}
              masterOpacityRef={masterOpacityRef}
              className="h-full w-full"
            />
          </div>

          <select
            value="primary"
            onChange={() => {}}
            className="w-full border border-[#30343b] bg-[#121316] px-2 py-1 text-[12px] text-[#dfe2e7] outline-none focus:border-[#2fc4d9]"
          >
            <option value="primary">
              1: Display {displaySize.w}x{displaySize.h}
            </option>
          </select>

          <button
            type="button"
            onClick={openOutput}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] active:bg-[#121316] cursor-pointer"
          >
            <img src="/assets/icons/monitor.svg" alt="" className="h-4 w-4" />
            Open output
          </button>
          <button
            type="button"
            onClick={closeOutput}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] active:bg-[#121316] cursor-pointer"
          >
            <img src="/assets/icons/close.svg" alt="" className="h-4 w-4" />
            Close output
          </button>
          <button
            type="button"
            onClick={() => setBlackoutState(!blackout)}
            className={`flex w-full items-center justify-center gap-2 border px-3 py-1.5 text-[12px] cursor-pointer ${
              blackout
                ? 'border-[#2fc4d9] bg-[#2fc4d9] text-[#101214] font-medium'
                : 'border-[#3b4048] bg-[#2a2d33] text-[#dfe2e7] hover:border-[#2fc4d9]'
            }`}
          >
            <img src="/assets/icons/black.svg" alt="" className="h-4 w-4" />
            Blackout
          </button>

          <div className="mt-0.5 text-[12px] text-[#dfe2e7]">Master opacity</div>
          <input
            type="range"
            min={0}
            max={100}
            value={masterOpacity}
            onChange={(e) => handleMasterOpacity(Number(e.target.value))}
            className="vj-slider my-1"
          />

          <button
            type="button"
            onClick={() => handleMasterMute(!masterMute)}
            className={`flex w-full items-center justify-center gap-2 border px-3 py-1.5 text-[12px] cursor-pointer ${
              masterMute
                ? 'border-[#2fc4d9] bg-[#2fc4d9] text-[#101214] font-medium'
                : 'border-[#3b4048] bg-[#2a2d33] text-[#dfe2e7] hover:border-[#2fc4d9]'
            }`}
          >
            <img src="/assets/icons/alert.svg" alt="" className="h-4 w-4" />
            Master mute
          </button>
          <button
            type="button"
            onClick={stopAll}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            <img src="/assets/icons/stop.svg" alt="" className="h-4 w-4" />
            Stop all
          </button>
          <button
            type="button"
            onClick={resumeAll}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            <img src="/assets/icons/play.svg" alt="" className="h-4 w-4" />
            Resume all
          </button>
          <button
            type="button"
            onClick={() => pauseAll()}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            <img src="/assets/icons/stop.svg" alt="" className="h-4 w-4" />
            Pause all
          </button>
          <button
            type="button"
            onClick={() => setBlackoutState(false)}
            className="flex w-full items-center justify-center gap-2 border border-[#3b4048] bg-[#2a2d33] px-3 py-1.5 text-[12px] text-[#dfe2e7] hover:border-[#2fc4d9] cursor-pointer"
          >
            <img src="/assets/icons/play.svg" alt="" className="h-4 w-4" />
            Restore
          </button>
          <button
            type="button"
            onClick={() => handleParallelToggle(!parallel)}
            className={`flex w-full items-center justify-center gap-2 border px-3 py-1.5 text-[12px] cursor-pointer ${
              parallel
                ? 'border-[#2fc4d9] bg-[#2fc4d9] text-[#101214] font-medium'
                : 'border-[#3b4048] bg-[#2a2d33] text-[#dfe2e7] hover:border-[#2fc4d9]'
            }`}
          >
            <img src="/assets/icons/layers.svg" alt="" className="h-4 w-4" />
            Parallel layers
          </button>

          <div className="mt-1 text-[12px] text-[#dfe2e7]">Active layers</div>
          <div className="min-h-[76px] max-h-[140px] overflow-y-auto border border-[#30343b] bg-[#121316]">
            {layers.length === 0 ? (
              <div className="px-2 py-2 text-[11px] text-[#7d8592]">No active layers</div>
            ) : (
              layers.map((l, idx) => {
                const selected = l.id === selectedLayerId;
                return (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => setSelectedLayerId(l.id)}
                    className={`block w-full truncate border-b border-[#1f2228] px-2 py-1.5 text-left text-[12px] cursor-pointer ${
                      selected
                        ? 'bg-[#20343a] text-[#dfe2e7] ring-1 ring-inset ring-[#2fc4d9]'
                        : 'text-[#dfe2e7] hover:bg-[#1e2127]'
                    }`}
                  >
                    {idx + 1}. {l.clipName}
                  </button>
                );
              })
            )}
          </div>

          <div className="mt-0.5 flex items-center justify-between text-[12px] text-[#dfe2e7]">
            <span>Volume</span>
            <span className="font-mono text-[11px] text-[#9ea6b2]">
              {selectedLayer ? `${selectedLayer.volume}%` : '—'}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            disabled={!selectedLayer}
            value={selectedLayer?.volume ?? 100}
            onChange={(e) => updateLayerProp('volume', Number(e.target.value))}
            className="vj-slider my-1 disabled:opacity-40"
          />

          <div className="mt-0.5 flex items-center justify-between text-[12px] text-[#dfe2e7]">
            <span>Opacity</span>
            <span className="font-mono text-[11px] text-[#9ea6b2]">
              {selectedLayer ? `${selectedLayer.opacity}%` : '—'}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            disabled={!selectedLayer}
            value={selectedLayer?.opacity ?? 100}
            onChange={(e) => updateLayerProp('opacity', Number(e.target.value))}
            className="vj-slider my-1 disabled:opacity-40"
          />

          <div className="mt-1 flex items-center justify-between px-1 pb-2 text-[12px] text-[#dfe2e7]">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedLayer}
                checked={selectedLayer?.mute ?? false}
                onChange={(e) => updateLayerProp('mute', e.target.checked)}
                className="vj-check"
              />
              Mute
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedLayer}
                checked={selectedLayer?.loop ?? true}
                onChange={(e) => updateLayerProp('loop', e.target.checked)}
                className="vj-check"
              />
              Loop
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={!selectedLayer}
                checked={selectedLayer?.enabled ?? true}
                onChange={(e) => updateLayerProp('enabled', e.target.checked)}
                className="vj-check"
              />
              Enabled
            </label>
          </div>
        </aside>
      </div>

      {/* Status Bar */}
      <footer className="flex h-[22px] shrink-0 items-center justify-between border-t border-[#30343b] bg-[#16181c] px-3 text-[11px] text-[#b8c0cc]">
        <span className="truncate">
          {pendingThumbs > 0
            ? `Loading thumbnails... (${pendingThumbs})`
            : statusMsg}
        </span>
        <span className="shrink-0 text-[#7d8592]">{projectName}</span>
      </footer>

      {/* Fullscreen Output Overlay */}
      {outputOpen && !outputHidden && (
        <div
          ref={outputOverlayRef}
          className="group fixed inset-0 z-40 flex items-center justify-center bg-black cursor-none"
        >
          <SceneCanvas
            layersRef={layersRef}
            videosRef={videosRef}
            blackoutRef={blackoutRef}
            masterOpacityRef={masterOpacityRef}
            className="h-full w-full"
          />
          <button
            type="button"
            onClick={closeOutput}
            className="fixed right-4 top-4 flex items-center gap-1.5 border border-[#3b4048] bg-[#1b1d21]/90 px-3 py-1.5 text-[12px] text-[#dfe2e7] opacity-0 transition-opacity group-hover:opacity-100 hover:border-[#2fc4d9] cursor-pointer"
          >
            <img src="/assets/icons/close.svg" alt="" className="h-3.5 w-3.5" />
            Close output (Esc)
          </button>
        </div>
      )}

      {/* Right-click Clip Context Menu */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          clip={contextMenu.clip}
          decks={decks}
          currentDeckId={contextMenu.deckId}
          onClose={() => setContextMenu(null)}
          onRename={() => {
            const { clip, deckId } = contextMenu;
            setDialog({
              kind: 'input',
              title: 'Rename clip',
              label: 'Name',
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
                setLayers((prev) => {
                  const next = prev.map((l) =>
                    l.clipId === clip.id ? { ...l, clipName: newName } : l
                  );
                  layersRef.current = next;
                  return next;
                });
              },
            });
          }}
          onRemove={() => removeClip(contextMenu.deckId, contextMenu.clip.id, false)}
          onToggleFav={() => {
            const { clip, deckId } = contextMenu;
            setDecks((prev) =>
              prev.map((d) =>
                d.id === deckId
                  ? {
                      ...d,
                      clips: d.clips.map((c) =>
                        c.id === clip.id ? { ...c, fav: !c.fav } : c
                      ),
                    }
                  : d
              )
            );
          }}
          onDuplicate={() => {
            const { clip, deckId } = contextMenu;
            const copy: Clip = { ...clip, id: uid() };
            setDecks((prev) =>
              prev.map((d) =>
                d.id === deckId ? { ...d, clips: [...d.clips, copy] } : d
              )
            );
          }}
          onMoveToDeck={(targetDeckId) => {
            const { clip, deckId } = contextMenu;
            setDecks((prev) =>
              prev.map((d) => {
                if (d.id === deckId) {
                  return { ...d, clips: d.clips.filter((c) => c.id !== clip.id) };
                }
                if (d.id === targetDeckId) {
                  return { ...d, clips: [...d.clips, clip] };
                }
                return d;
              })
            );
          }}
          onCopyToDeck={(targetDeckId) => {
            const { clip } = contextMenu;
            const copy: Clip = { ...clip, id: uid() };
            setDecks((prev) =>
              prev.map((d) =>
                d.id === targetDeckId ? { ...d, clips: [...d.clips, copy] } : d
              )
            );
          }}
        />
      )}

      {/* Shortcuts Dialog */}
      {shortcutsOpen && (
        <ShortcutsDialog
          shortcuts={shortcuts}
          onSave={(next) => {
            setShortcuts(next);
            saveShortcuts(next);
            showStatus('Shortcuts saved', 2500);
          }}
          onClose={() => setShortcutsOpen(false)}
        />
      )}

      {/* In-app Dialogs (replaces native confirm/alert/prompt) */}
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
          onConfirm={(value) => {
            const fn = dialog.onConfirm;
            setDialog(null);
            fn(value);
          }}
          onCancel={() => setDialog(null)}
        />
      )}

      {dialog?.kind === 'notice' && (
        <ConfirmDialog
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.relinkClipId ? 'Relink file' : 'OK'}
          cancelLabel="Close"
          onConfirm={() => {
            const clipId = dialog.relinkClipId;
            setDialog(null);
            if (clipId) {
              relinkTargetClipIdRef.current = clipId;
              relinkFileRef.current?.click();
            }
          }}
          onCancel={() => setDialog(null)}
        />
      )}
    </div>
  );
}

export default App;
