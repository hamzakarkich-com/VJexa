import { describe, expect, it } from 'vitest';
import type { LayerState } from '../src/types';
import {
  createNativeAudioSyncState,
  isLocalNativeAudioPath,
  planNativeAudioSync,
  selectNativeAudioTrack,
} from '../src/lib/nativeAudioSync';

function makeAudioLayer(overrides: Partial<LayerState> = {}): LayerState {
  return {
    id: 'aud-1',
    name: 'Track 1',
    path: 'C:\\Music\\set.mp3',
    sourceUrl: 'asset://localhost/C:/Music/set.mp3',
    mediaType: 'audio',
    enabled: true,
    playing: true,
    loop: true,
    speed: 1,
    opacity: 100,
    fadeFactor: 1,
    zIndex: 1,
    blendMode: 'normal',
    volume: 80,
    mute: false,
    positionMs: 1200,
    durationMs: 180000,
    effects: {
      brightness: 100,
      contrast: 100,
      saturation: 100,
      hue: 0,
      hueShiftDeg: 0,
      invert: false,
      mirror: false,
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      vignette: 0,
      rgbSplit: 0,
    },
    ...overrides,
  };
}

describe('native WASAPI audio routing & anti-double-playback guard', () => {
  it('accepts only local supported audio paths and rejects remote/blob/mic/asset URLs', () => {
    expect(isLocalNativeAudioPath('C:\\Music\\loop.wav')).toBe(true);
    expect(isLocalNativeAudioPath('/home/vj/track.flac')).toBe(true);
    expect(isLocalNativeAudioPath('D:/Audio/live.m4a')).toBe(true);
    expect(isLocalNativeAudioPath('https://cdn.example.com/song.mp3')).toBe(false);
    expect(isLocalNativeAudioPath('blob:http://localhost/123')).toBe(false);
    expect(isLocalNativeAudioPath('data:audio/mp3;base64,AAA')).toBe(false);
    expect(isLocalNativeAudioPath('mic:default')).toBe(false);
    expect(isLocalNativeAudioPath('C:\\Video\\clip.mp4')).toBe(false);
  });

  it('ignores mic visualizers, disabled layers, and remote streams when selecting target track', () => {
    const micLayer = makeAudioLayer({
      id: 'mic',
      path: 'mic:default',
      visualizerConfig: {
        mode: 'bars',
        source: 'mic',
        color: '#fff',
        accentColor: '#00f',
        barCount: 32,
        sensitivity: 1,
        smoothing: 0.7,
        thickness: 2,
        glow: 0.4,
      },
    });
    const remoteLayer = makeAudioLayer({ id: 'remote', path: 'https://example.com/stream.mp3' });
    const disabledLayer = makeAudioLayer({ id: 'off', enabled: false });
    const localLayer = makeAudioLayer({ id: 'local' });

    expect(selectNativeAudioTrack([micLayer, remoteLayer, disabledLayer], true)).toBeNull();
    expect(selectNativeAudioTrack([micLayer, remoteLayer, localLayer], true)?.id).toBe('local');
    expect(selectNativeAudioTrack([localLayer], false)).toBeNull();
  });

  it('does NOT suppress WebView2 <audio> during open; suppresses only after confirmed active', () => {
    const layer = makeAudioLayer();
    const mix = { masterVolume: 90, masterMute: false, blackout: false };
    const initial = createNativeAudioSyncState();

    // First request is `open`, and WebView2 MUST remain unsuppressed until open resolves healthy.
    const openPlan = planNativeAudioSync(initial, [layer], mix, true);
    expect(openPlan.kind).toBe('open');
    expect(openPlan.open?.path).toBe(layer.path);
    expect(openPlan.open?.autoplay).toBe(true);
    expect(openPlan.open?.startMs).toBe(1200);
    expect(openPlan.suppressedWebviewLayerId).toBeNull();

    // Once confirmed active, anti-double-playback mutes ONLY that layer's <audio> element.
    const activeState = {
      ...initial,
      activeLayerId: layer.id,
      activePath: layer.path,
      lastSeekSeq: 0,
      lastPlaying: true,
      lastLoop: true,
      lastMixSig: '1|1|800|0|900|0|0',
    };
    const idlePlan = planNativeAudioSync(activeState, [layer], mix, true);
    expect(idlePlan.kind).toBe('noop');
    expect(idlePlan.suppressedWebviewLayerId).toBe(layer.id);

    // Master mute / blackout / fadeFactor updates push control while keeping suppression on.
    const mixPlan = planNativeAudioSync(
      activeState,
      [{ ...layer, fadeFactor: 0.5 }],
      { masterVolume: 75, masterMute: true, blackout: true },
      true
    );
    expect(mixPlan.kind).toBe('control');
    expect(mixPlan.control?.layerVolume).toBeCloseTo(40, 4);
    expect(mixPlan.control?.masterVolume).toBe(75);
    expect(mixPlan.control?.masterMute).toBe(true);
    expect(mixPlan.control?.blackout).toBe(true);
    expect(mixPlan.suppressedWebviewLayerId).toBe(layer.id);

    // Seek sequence increment forwards exact seekMs.
    const seekPlan = planNativeAudioSync(
      activeState,
      [{ ...layer, positionMs: 42000 }],
      mix,
      true,
      () => 1
    );
    expect(seekPlan.kind).toBe('control');
    expect(seekPlan.control?.seekMs).toBe(42000);
  });

  it('stops native audio and unsuppresses WebView2 on track removal, engine toggle, or failure latch', () => {
    const layer = makeAudioLayer();
    const activeState = {
      ...createNativeAudioSyncState(),
      activeLayerId: layer.id,
      activePath: layer.path,
      lastPlaying: true,
      lastLoop: true,
      lastMixSig: '1|1|800|0|1000|0|0',
    };
    const mix = { masterVolume: 100, masterMute: false, blackout: false };

    const stopOnRemove = planNativeAudioSync(activeState, [], mix, true);
    expect(stopOnRemove.kind).toBe('stop');
    expect(stopOnRemove.suppressedWebviewLayerId).toBeNull();

    const stopOnEngineToggle = planNativeAudioSync(activeState, [layer], mix, false);
    expect(stopOnEngineToggle.kind).toBe('stop');
    expect(stopOnEngineToggle.suppressedWebviewLayerId).toBeNull();

    const failedState = {
      ...createNativeAudioSyncState(),
      failedPathKey: `${layer.id}::${layer.path}`,
    };
    const fallbackPlan = planNativeAudioSync(failedState, [layer], mix, true);
    expect(fallbackPlan.kind).toBe('noop');
    expect(fallbackPlan.suppressedWebviewLayerId).toBeNull();
  });
});
