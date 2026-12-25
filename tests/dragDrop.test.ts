import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  extractDragDropPaths,
  subscribeNativeFileDrop,
} from '../src/lib/tauriBridge';
import {
  extractReleaseDisplayVersion,
  formatDisplayVersion,
} from '../src/lib/media';

describe('drag-and-drop helpers', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI__;
  });

  it('extractDragDropPaths filters valid non-empty strings from Tauri payloads', () => {
    expect(
      extractDragDropPaths({
        type: 'drop',
        paths: ['C:\\Shows\\intro.mp4', '', '   ', 42, 'C:\\Shows\\loops'],
        position: { x: 100, y: 200 },
      })
    ).toEqual(['C:\\Shows\\intro.mp4', 'C:\\Shows\\loops']);

    expect(extractDragDropPaths(null)).toEqual([]);
    expect(extractDragDropPaths({ type: 'leave' })).toEqual([]);
  });

  it('subscribeNativeFileDrop handles enter, leave, drop and unsubscribes cleanly', async () => {
    const handlers = new Map<string, (ev: { payload: unknown }) => void>();
    const unlistenFns = new Map<string, ReturnType<typeof vi.fn>>();

    (window as unknown as Record<string, unknown>).__TAURI__ = {
      event: {
        listen: vi.fn(async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
          handlers.set(eventName, cb);
          const unlisten = vi.fn();
          unlistenFns.set(eventName, unlisten);
          return unlisten;
        }),
        emit: vi.fn(async () => {}),
      },
    };

    const onEnter = vi.fn();
    const onLeave = vi.fn();
    const onDrop = vi.fn();

    const cleanup = subscribeNativeFileDrop({ onEnter, onLeave, onDrop });
    await Promise.resolve();

    handlers.get('tauri://drag-enter')?.({
      payload: { type: 'enter', paths: ['C:\\v.mp4'] },
    });
    expect(onEnter).toHaveBeenCalledWith(['C:\\v.mp4']);

    handlers.get('tauri://drag-drop')?.({
      payload: { type: 'drop', paths: ['C:\\v.mp4', 'C:\\folder'] },
    });
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith(['C:\\v.mp4', 'C:\\folder']);

    cleanup();
    expect(unlistenFns.get('tauri://drag-enter')).toHaveBeenCalledTimes(1);
    expect(unlistenFns.get('tauri://drag-leave')).toHaveBeenCalledTimes(1);
    expect(unlistenFns.get('tauri://drag-drop')).toHaveBeenCalledTimes(1);
  });
});

describe('display version formatting', () => {
  it('replaces patch segment with valid CI run number', () => {
    expect(formatDisplayVersion('0.2.2', '48')).toBe('0.2.48');
    expect(formatDisplayVersion('0.2.2', 7)).toBe('0.2.7');
    expect(formatDisplayVersion('0.2.2', '')).toBe('0.2.2');
    expect(formatDisplayVersion('0.2.2', null)).toBe('0.2.2');
    expect(formatDisplayVersion('0.2.2', 'abc')).toBe('0.2.2');
  });

  it('extracts 0.2.<build> from GitHub stable release title', () => {
    expect(extractReleaseDisplayVersion('VJexa 0.2.53 (Stable)', '0.2.2')).toBe('0.2.53');
    expect(extractReleaseDisplayVersion('Latest build', '0.2.2')).toBe('0.2.2');
    expect(extractReleaseDisplayVersion(null, '0.2.2')).toBe('0.2.2');
  });
});
