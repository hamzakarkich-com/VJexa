import { describe, expect, it, vi, afterEach } from 'vitest';
import { PlaybackEngine } from '../src/engine/PlaybackEngine';
import { MediaElementAudioAnalyser } from '../src/lib/audioReactive';
import {
  DEFAULT_OUTPUT_SETTINGS,
  loadAutosave,
  loadLocalPreferences,
  loadRecentProjects,
} from '../src/lib/media';
import {
  DEFAULT_UPDATE_PREFERENCES,
  loadUpdatePreferences,
} from '../src/lib/updater';
import { OutputTransitionController } from '../src/lib/outputController';
import type { Clip } from '../src/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('stability & resource-leak audit regressions', () => {
  it('notifies user and marks layer paused when audio autoplay is blocked by NotAllowedError', async () => {
    const errors: string[] = [];
    const engine = new PlaybackEngine();
    const host = document.createElement('div');
    engine.setHostContainer(host);
    engine.setErrorHandler((msg) => errors.push(msg));

    const notAllowed = Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(notAllowed);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});

    const clip: Clip = {
      id: 'aud-1',
      mediaId: 'm-1',
      path: '/music/test.mp3',
      name: 'Night Drive',
      mediaType: 'audio',
      url: 'blob:test-audio',
      duration: '02:00',
      durationSec: 120,
      opacity: 100,
      blendMode: 'normal',
      volume: 100,
      mute: false,
      loop: true,
    };

    engine.triggerClip(clip, 'blob:test-audio');
    await Promise.resolve();
    await Promise.resolve();

    expect(errors.some((m) => m.includes('Night Drive') && m.includes('auto-play'))).toBe(true);
    const layer = engine.getLayers()[0];
    expect(layer?.playing).toBe(false);

    engine.dispose();
  });

  it('evicts src attribute on removed HTMLImageElement to free decoded image buffers', () => {
    const engine = new PlaybackEngine();
    const host = document.createElement('div');
    engine.setHostContainer(host);

    const imgClip: Clip = {
      id: 'img-1',
      mediaId: 'm-img',
      path: '/img/4k.png',
      name: '4K Backdrop',
      mediaType: 'image',
      url: 'blob:4k-image',
      duration: 'Still',
      durationSec: 0,
      opacity: 100,
      blendMode: 'normal',
      volume: 0,
      mute: true,
      loop: false,
    };

    engine.triggerClip(imgClip, 'blob:4k-image');
    const imgEl = host.querySelector('img');
    expect(imgEl).not.toBeNull();
    expect(imgEl?.getAttribute('src')).toBe('blob:4k-image');

    engine.stopAll();
    expect(imgEl?.hasAttribute('src')).toBe(false);
    expect(host.querySelector('img')).toBeNull();

    engine.dispose();
  });

  it('disconnects partially wired Web Audio nodes if MediaElementAudioAnalyser.attach throws', () => {
    const sourceDisconnect = vi.fn();
    const sourceConnect = vi.fn();
    const analyserDisconnect = vi.fn();

    class FaultyAudioContext {
      state = 'running';
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaElementSource = vi.fn(() => ({
        connect: sourceConnect,
        disconnect: sourceDisconnect,
      }));
      createAnalyser = vi.fn(() => ({
        fftSize: 256,
        frequencyBinCount: 128,
        smoothingTimeConstant: 0.72,
        connect: vi.fn(() => {
          throw new Error('simulated node connect failure');
        }),
        disconnect: analyserDisconnect,
      }));
      createGain = vi.fn(() => ({
        gain: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(),
      }));
    }

    vi.stubGlobal('window', { AudioContext: FaultyAudioContext });

    const analyser = new MediaElementAudioAnalyser();
    const fakeEl = {} as HTMLMediaElement;
    expect(analyser.attach('layer-x', fakeEl)).toBe(false);
    expect(sourceConnect).toHaveBeenCalledTimes(1);
    expect(sourceDisconnect).toHaveBeenCalledTimes(1);
    expect(analyserDisconnect).toHaveBeenCalledTimes(1);
    analyser.dispose();
  });

  it('recovers cleanly from corrupt localStorage JSON without throwing', () => {
    localStorage.setItem('vjexa_prefs_v2', '{bad json');
    localStorage.setItem('vjexa_recent_v2', 'not-an-array');
    localStorage.setItem('vjexa_autosave_v2', '{{{');
    localStorage.setItem('vjexa_update_prefs_v1', 'undefined');

    expect(loadLocalPreferences()).toEqual(DEFAULT_OUTPUT_SETTINGS);
    expect(loadRecentProjects()).toEqual([]);
    expect(loadAutosave()).toBeNull();
    expect(loadUpdatePreferences()).toEqual(DEFAULT_UPDATE_PREFERENCES);
  });

  it('coalesces rapid double-clicks in OutputTransitionController', async () => {
    const ctrl = new OutputTransitionController();
    let openCalls = 0;
    let isOpen = false;
    let resolveOpen!: (ok: boolean) => void;

    const handlers = {
      open: () => {
        openCalls += 1;
        return new Promise<boolean>((resolve) => {
          resolveOpen = (ok) => {
            isOpen = ok;
            resolve(ok);
          };
        });
      },
      close: async () => {
        isOpen = false;
        return true;
      },
      isCurrentlyOpen: () => isOpen,
    };

    const first = ctrl.request('open', handlers);
    const second = ctrl.request('open', handlers);
    resolveOpen(true);
    await Promise.all([first, second]);

    expect(openCalls).toBe(1);
    expect(isOpen).toBe(true);
  });
});
