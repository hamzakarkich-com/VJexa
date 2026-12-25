import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_OUTPUT_SETTINGS,
  PROJECT_TEMPLATES,
  assetToClip,
  clearAutosave,
  createDeck,
  detectMediaType,
  formatBytes,
  formatTimeMs,
  formatTimeSec,
  getExtension,
  getFileName,
  getFolderName,
  isCrossOriginHttpUrl,
  loadAutosave,
  loadLocalPreferences,
  loadRecentProjects,
  parseProjectJson,
  removeRecentProject,
  sanitizeOutputSettings,
  saveAutosave,
  saveLocalPreferences,
  saveRecentProject,
  serializeProject,
  snapshotProjectState,
  stripExtension,
} from '../src/lib/media';
import type { MediaAsset } from '../src/types';

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'asset_1',
    path: 'C:\\Shows\\Visuals\\neon.mp4',
    name: 'neon',
    folder: 'C:/Shows/Visuals',
    mediaType: 'video',
    extension: '.mp4',
    duration: '1:20',
    durationSec: 80,
    available: true,
    fav: false,
    ...overrides,
  };
}

describe('media helpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('detects supported video and image extensions case-insensitively', () => {
    expect(detectMediaType('clip.MP4')).toBe('video');
    expect(detectMediaType('clip.mov')).toBe('video');
    expect(detectMediaType('clip.m4v')).toBe('video');
    expect(detectMediaType('loop.webm')).toBe('video');
    expect(detectMediaType('still.PNG')).toBe('image');
    expect(detectMediaType('poster.webp')).toBe('image');
    expect(detectMediaType('notes.txt')).toBeNull();
    expect(detectMediaType('noextension')).toBeNull();
  });

  it('handles Windows and POSIX paths cleanly', () => {
    expect(getFileName('C:\\Shows\\clip.mp4')).toBe('clip.mp4');
    expect(getFileName('/media/loops/bg.mov')).toBe('bg.mov');
    expect(getExtension('C:\\dir.with.dots\\noext')).toBe('');
    expect(stripExtension('intro.loop.mp4')).toBe('intro.loop');
    expect(getFolderName('C:\\Shows\\Visuals\\neon.mp4')).toBe('C:/Shows/Visuals');
    expect(getFolderName('single.mp4')).toBe('Imported');
  });

  it('formats durations and file sizes', () => {
    expect(formatTimeMs(65_400)).toBe('1:05');
    expect(formatTimeMs(-100)).toBe('0:00');
    expect(formatTimeSec(125.9)).toBe('2:05');
    expect(formatBytes(512 * 1024)).toBe('512 KB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
    expect(formatBytes(0)).toBe('');
  });

  it('converts MediaAsset into Clip with expected defaults', () => {
    const videoClip = assetToClip(makeAsset());
    expect(videoClip.mediaType).toBe('video');
    expect(videoClip.volume).toBe(100);
    expect(videoClip.opacity).toBe(100);
    expect(videoClip.blendMode).toBe('normal');
    expect(videoClip.loop).toBe(false);

    const imageClip = assetToClip(makeAsset({ mediaType: 'image', extension: '.png' }));
    expect(imageClip.volume).toBe(0);
    expect(imageClip.loop).toBe(false);
  });

  it('sanitizes and persists user preferences', () => {
    const sanitized = sanitizeOutputSettings({
      width: 50,
      height: 99999,
      fitMode: 'stretch' as 'contain',
      maxLayers: 99,
      defaultTransitionMs: -500,
    });
    expect(sanitized.width).toBe(320);
    expect(sanitized.height).toBe(4320);
    expect(sanitized.fitMode).toBe('contain');
    expect(sanitized.maxLayers).toBe(16);
    expect(sanitized.defaultTransitionMs).toBe(0);

    saveLocalPreferences({ ...DEFAULT_OUTPUT_SETTINGS, width: 2560, height: 1440, gridSize: 'large' });
    const loaded = loadLocalPreferences();
    expect(loaded.width).toBe(2560);
    expect(loaded.height).toBe(1440);
    expect(loaded.gridSize).toBe('large');
  });

  it('serializes and parses v2 projects including blendMode, masterVolume, and fadeMs', () => {
    const asset = makeAsset();
    const clip = { ...assetToClip(asset), blendMode: 'screen' as const, opacity: 75, volume: 60 };
    const deck = createDeck('Main', [clip]);
    const serialized = serializeProject(
      'Festival.json',
      [asset],
      [deck],
      [],
      true,
      85,
      70,
      false,
      500,
      DEFAULT_OUTPUT_SETTINGS
    );

    const parsed = parseProjectJson(JSON.stringify(serialized));
    expect(parsed.version).toBe(2);
    expect(parsed.name).toBe('Festival.json');
    expect(parsed.masterOpacity).toBe(85);
    expect(parsed.masterVolume).toBe(70);
    expect(parsed.fadeMs).toBe(500);
    expect(parsed.decks[0].clips[0].blendMode).toBe('screen');
    expect(parsed.decks[0].clips[0].opacity).toBe(75);
    expect(parsed.decks[0].clips[0].volume).toBe(60);
  });

  it('parses legacy v1 JSON projects and rejects invalid JSON structures', () => {
    const legacy = JSON.stringify({
      decks: [
        {
          name: 'Legacy Deck',
          clips: [{ path: 'C:\\clips\\old.mp4', volume: 250, opacity: -10 }],
        },
      ],
    });
    const parsed = parseProjectJson(legacy);
    expect(parsed.version).toBe(2);
    expect(parsed.media).toHaveLength(1);
    expect(parsed.decks[0].clips[0].volume).toBe(100);
    expect(parsed.decks[0].clips[0].opacity).toBe(0);
    expect(parsed.decks[0].clips[0].blendMode).toBe('normal');

    expect(() => parseProjectJson('{}')).toThrow(/not a valid VJexa project/i);
    expect(() => parseProjectJson('{"decks":[]}')).toThrow(/not a valid VJexa project/i);
  });

  it('tracks dirty snapshots including mixer controls', () => {
    const deck = createDeck('Deck 1');
    const a = snapshotProjectState([], [deck], DEFAULT_OUTPUT_SETTINGS, {
      parallel: true,
      masterOpacity: 100,
      masterVolume: 100,
      masterMute: false,
      fadeMs: 0,
    });
    const b = snapshotProjectState([], [deck], DEFAULT_OUTPUT_SETTINGS, {
      parallel: true,
      masterOpacity: 100,
      masterVolume: 50,
      masterMute: false,
      fadeMs: 0,
    });
    expect(a).not.toBe(b);
  });

  it('persists recent projects, deduplicates, and removes entries', () => {
    saveRecentProject({ name: 'A.json', path: 'C:\\A.json', savedAt: '2026-01-01', deckCount: 1, clipCount: 2 });
    saveRecentProject({ name: 'B.json', path: 'C:\\B.json', savedAt: '2026-01-02', deckCount: 2, clipCount: 4 });
    saveRecentProject({ name: 'A.json', path: 'C:\\A.json', savedAt: '2026-01-03', deckCount: 1, clipCount: 5 });

    const list = loadRecentProjects();
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe('A.json');
    expect(list[0].clipCount).toBe(5);

    const remaining = removeRecentProject({ name: 'A.json', path: 'C:\\A.json' });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].name).toBe('B.json');
  });

  it('supports autosave and crash recovery storage', () => {
    expect(loadAutosave()).toBeNull();
    const deck = createDeck('Recovery Deck');
    const data = serializeProject(
      'Recovered.json',
      [],
      [deck],
      [],
      true,
      100,
      100,
      false,
      0,
      DEFAULT_OUTPUT_SETTINGS
    );
    saveAutosave({
      savedAt: '2026-01-01T12:00:00.000Z',
      projectName: 'Recovered.json',
      data,
    });

    const restored = loadAutosave();
    expect(restored?.projectName).toBe('Recovered.json');
    expect(restored?.data.decks[0].name).toBe('Recovery Deck');

    clearAutosave();
    expect(loadAutosave()).toBeNull();
  });

  it('provides valid built-in project templates', () => {
    expect(PROJECT_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    for (const tpl of PROJECT_TEMPLATES) {
      expect(tpl.deckNames.length).toBeGreaterThan(0);
    }
  });

  it('never marks Tauri asset.localhost or local blob/data URLs as cross-origin', () => {
    expect(isCrossOriginHttpUrl('http://asset.localhost/C%3A%5Cvideo.mp4')).toBe(false);
    expect(isCrossOriginHttpUrl('https://asset.localhost/C%3A%5Cimage.png')).toBe(false);
    expect(isCrossOriginHttpUrl('http://tauri.localhost/index.html')).toBe(false);
    expect(isCrossOriginHttpUrl('blob:http://localhost:3000/1234')).toBe(false);
    expect(isCrossOriginHttpUrl('data:image/png;base64,AA==')).toBe(false);
    expect(isCrossOriginHttpUrl('https://cdn.example.com/clip.mp4')).toBe(true);
  });

  it('preserves text and camera media types and strips unknown layer fields when parsing projects', () => {
    const raw = JSON.stringify({
      name: 'Mixed Show',
      media: [
        { id: 'm-text', path: 'text://lower-third', name: 'Lower Third', mediaType: 'text' },
        { id: 'm-cam', path: 'camera://usb-0', name: 'Stage Cam', mediaType: 'camera' },
      ],
      decks: [
        {
          id: 'd1',
          name: 'Live',
          clips: [
            { id: 'c-text', path: 'text://lower-third', name: 'Lower Third', mediaType: 'text' },
            { id: 'c-cam', path: 'camera://usb-0', name: 'Stage Cam', mediaType: 'camera' },
          ],
        },
      ],
      layers: [
        {
          id: 'l-text',
          path: 'text://lower-third',
          mediaType: 'text',
          unexpectedExtra: 'should-be-dropped',
        },
      ],
    });
    const parsed = parseProjectJson(raw);
    expect(parsed.media.map((m) => m.mediaType)).toEqual(['text', 'camera']);
    expect(parsed.decks[0].clips.map((c) => c.mediaType)).toEqual(['text', 'camera']);
    expect(parsed.layers[0].mediaType).toBe('text');
    expect('unexpectedExtra' in parsed.layers[0]).toBe(false);
  });

  it('detects dirty snapshots when clip speed, trim points, effects, or color tags change', () => {
    const baseClip = assetToClip(makeAsset());
    const baseSnap = snapshotProjectState([], [createDeck('Deck 1', [baseClip])], DEFAULT_OUTPUT_SETTINGS);
    const speedSnap = snapshotProjectState(
      [],
      [createDeck('Deck 1', [{ ...baseClip, speed: 1.5 }])],
      DEFAULT_OUTPUT_SETTINGS
    );
    const trimSnap = snapshotProjectState(
      [],
      [createDeck('Deck 1', [{ ...baseClip, inPointSec: 1.5, outPointSec: 6.0 }])],
      DEFAULT_OUTPUT_SETTINGS
    );
    const fxSnap = snapshotProjectState(
      [],
      [createDeck('Deck 1', [{ ...baseClip, effects: { ...baseClip.effects!, brightness: 130 } }])],
      DEFAULT_OUTPUT_SETTINGS
    );
    const tagSnap = snapshotProjectState(
      [],
      [createDeck('Deck 1', [{ ...baseClip, colorTag: 'cyan' }])],
      DEFAULT_OUTPUT_SETTINGS
    );
    expect(speedSnap).not.toBe(baseSnap);
    expect(trimSnap).not.toBe(baseSnap);
    expect(fxSnap).not.toBe(baseSnap);
    expect(tagSnap).not.toBe(baseSnap);
  });
});
