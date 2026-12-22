import type { Clip, FitMode, LayerState, SceneSyncMessage } from '../types';
import { uid } from '../lib/media';
import { broadcastSceneSync } from '../lib/tauriBridge';

type Listener = () => void;

export interface CompositorOptions {
  width: number;
  height: number;
  fitMode: FitMode;
}

/**
 * Decoupled multi-layer real-time playback engine and compositor.
 * Manages one live media element (HTMLVideoElement or HTMLImageElement) per layer
 * so preview and fullscreen output composite from the exact same synchronized source
 * with zero double audio or React re-render overhead per video frame.
 */
export class PlaybackEngine {
  private layers: LayerState[] = [];
  private elements = new Map<string, HTMLVideoElement | HTMLImageElement>();
  private fadeRafs = new Map<string, number>();
  private hostContainer: HTMLElement | null = null;
  private listeners = new Set<Listener>();

  private parallel = true;
  private masterOpacity = 100;
  private masterMute = false;
  private blackout = false;
  private heldPlayingLayerIds: string[] = [];
  private zCounter = 0;
  private maxLayers = 8;
  private fadeMs = 0;
  private fitMode: FitMode = 'contain';
  private outputWidth = 1920;
  private outputHeight = 1080;
  private onErrorCb?: (message: string) => void;
  private tickTimer: number | null = null;

  public setHostContainer(el: HTMLElement | null): void {
    this.hostContainer = el;
  }

  public setErrorHandler(cb: (message: string) => void): void {
    this.onErrorCb = cb;
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public startClock(): void {
    if (this.tickTimer !== null) return;
    this.tickTimer = window.setInterval(() => {
      if (this.layers.length === 0) return;
      let changed = false;
      for (const layer of this.layers) {
        if (layer.mediaType !== 'video') continue;
        const el = this.elements.get(layer.id);
        if (!(el instanceof HTMLVideoElement)) continue;
        const posMs = Math.floor((el.currentTime || 0) * 1000);
        const durMs =
          Number.isFinite(el.duration) && el.duration > 0
            ? Math.floor(el.duration * 1000)
            : layer.durationMs;
        const playing = !el.paused && !el.ended;
        if (
          Math.abs(posMs - layer.positionMs) > 60 ||
          durMs !== layer.durationMs ||
          playing !== layer.playing
        ) {
          layer.positionMs = posMs;
          layer.durationMs = durMs;
          layer.playing = playing;
          changed = true;
        }
      }
      if (changed) {
        this.emit();
      }
    }, 180);
  }

  public stopClock(): void {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
    this.pushSyncSnapshot();
  }

  public pushSyncSnapshot(): void {
    const msg: SceneSyncMessage = {
      type: 'STATE_SNAPSHOT',
      blackout: this.blackout,
      masterOpacity: this.masterOpacity,
      outputWidth: this.outputWidth,
      outputHeight: this.outputHeight,
      fitMode: this.fitMode,
      layers: this.layers.map((l) => ({
        id: l.id,
        name: l.name,
        mediaType: l.mediaType,
        sourceUrl: l.sourceUrl,
        zIndex: l.zIndex,
        enabled: l.enabled,
        playing: l.playing,
        opacity: l.opacity,
        fadeFactor: l.fadeFactor,
        loop: l.loop,
        positionMs: l.positionMs,
      })),
    };
    broadcastSceneSync(msg);
  }

  public getLayers(): LayerState[] {
    return this.layers.map((l) => ({ ...l }));
  }

  public getOrderedLayers(): LayerState[] {
    return [...this.layers].sort((a, b) => a.zIndex - b.zIndex);
  }

  public getParallel(): boolean {
    return this.parallel;
  }

  public getMasterOpacity(): number {
    return this.masterOpacity;
  }

  public getMasterMute(): boolean {
    return this.masterMute;
  }

  public getBlackout(): boolean {
    return this.blackout;
  }

  public getFadeMs(): number {
    return this.fadeMs;
  }

  public setMaxLayers(cap: number): void {
    this.maxLayers = Math.max(1, Math.min(16, cap));
  }

  public setFadeMs(ms: number): void {
    this.fadeMs = Math.max(0, ms);
  }

  public setOutputConfig(width: number, height: number, fitMode: FitMode): void {
    this.outputWidth = width;
    this.outputHeight = height;
    this.fitMode = fitMode;
    this.emit();
  }

  public setParallel(on: boolean): void {
    this.parallel = on;
    if (!on && this.layers.length > 1) {
      const ordered = this.getOrderedLayers();
      const keep = ordered[ordered.length - 1];
      ordered.forEach((l) => {
        if (l.id !== keep.id) this.stopLayer(l.id);
      });
    }
    this.emit();
  }

  public setMasterOpacity(value: number): void {
    this.masterOpacity = Math.max(0, Math.min(100, value));
    this.emit();
  }

  public setMasterMute(on: boolean): void {
    this.masterMute = on;
    for (const layer of this.layers) {
      this.applyMediaProps(layer);
    }
    this.emit();
  }

  public setBlackout(on: boolean): void {
    if (on && !this.blackout) {
      this.heldPlayingLayerIds = this.pauseAll(false);
    } else if (!on && this.blackout) {
      this.resumeByIds(this.heldPlayingLayerIds);
      this.heldPlayingLayerIds = [];
    }
    this.blackout = on;
    this.emit();
  }

  private applyMediaProps(layer: LayerState): void {
    const el = this.elements.get(layer.id);
    if (el instanceof HTMLVideoElement) {
      el.volume = Math.max(0, Math.min(1, layer.volume / 100));
      el.muted = layer.mute || !layer.enabled || this.masterMute;
      el.loop = layer.loop;
    }
  }

  public triggerClip(clip: Clip, sourceUrl: string, forceNewLayer = false): LayerState {
    const toReplace =
      forceNewLayer
        ? []
        : this.layers
            .filter((l) => !this.parallel || l.clipId === clip.id)
            .map((l) => l.id);

    if (this.fadeMs === 0) {
      for (const id of toReplace) this.stopLayerInternal(id);
    }

    while (this.layers.length >= this.maxLayers) {
      const lowest = this.getOrderedLayers()[0];
      if (!lowest) break;
      this.stopLayerInternal(lowest.id);
    }

    const layerId = uid();
    this.zCounter += 1;

    const layer: LayerState = {
      id: layerId,
      name: clip.name,
      clipId: clip.id,
      assetId: clip.assetId,
      path: clip.path,
      mediaType: clip.mediaType,
      sourceUrl,
      zIndex: this.zCounter,
      enabled: true,
      playing: clip.mediaType === 'video',
      volume: clip.mediaType === 'video' ? clip.volume : 0,
      opacity: clip.opacity,
      fadeFactor: this.fadeMs > 0 ? 0 : 1,
      loop: clip.loop,
      mute: clip.mute,
      positionMs: 0,
      durationMs: clip.durationSec > 0 ? Math.floor(clip.durationSec * 1000) : 0,
    };

    if (clip.mediaType === 'video') {
      const video = document.createElement('video');
      video.src = sourceUrl;
      video.playsInline = true;
      video.preload = 'auto';
      video.crossOrigin = 'anonymous';
      video.loop = clip.loop;
      video.volume = Math.max(0, Math.min(1, clip.volume / 100));
      video.muted = clip.mute || this.masterMute;

      video.addEventListener('play', () => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (cur) {
          cur.playing = true;
          this.emit();
        }
      });

      video.addEventListener('pause', () => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (cur) {
          cur.playing = false;
          this.emit();
        }
      });

      video.addEventListener('ended', () => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (cur && !cur.loop) {
          this.stopLayer(layerId);
        }
      });

      video.addEventListener('loadedmetadata', () => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (cur && Number.isFinite(video.duration)) {
          cur.durationMs = Math.floor(video.duration * 1000);
          this.emit();
        }
      });

      video.addEventListener('error', () => {
        this.stopLayer(layerId);
        this.onErrorCb?.(`Cannot play "${clip.name}": unsupported format or corrupted file.`);
      });

      this.hostContainer?.appendChild(video);
      this.elements.set(layerId, video);
      video.play().catch(() => {
        // Browser may require gesture before audio autoplay
      });
    } else {
      const img = document.createElement('img');
      img.src = sourceUrl;
      img.crossOrigin = 'anonymous';
      img.alt = clip.name;
      img.addEventListener('error', () => {
        this.stopLayer(layerId);
        this.onErrorCb?.(`Cannot load image "${clip.name}".`);
      });
      this.hostContainer?.appendChild(img);
      this.elements.set(layerId, img);
    }

    this.layers.push(layer);

    if (this.fadeMs > 0) {
      const start = performance.now();
      const duration = this.fadeMs;
      const step = (now: number) => {
        const cur = this.layers.find((l) => l.id === layerId);
        if (!cur) return;
        const progress = Math.min(1, (now - start) / duration);
        cur.fadeFactor = progress;
        if (progress < 1) {
          this.fadeRafs.set(layerId, requestAnimationFrame(step));
        } else {
          this.fadeRafs.delete(layerId);
          for (const oldId of toReplace) this.stopLayerInternal(oldId);
          this.emit();
        }
      };
      this.fadeRafs.set(layerId, requestAnimationFrame(step));
    }

    this.emit();
    return { ...layer };
  }

  public updateLayer(
    layerId: string,
    patch: Partial<Pick<LayerState, 'enabled' | 'opacity' | 'volume' | 'mute' | 'loop' | 'name'>>
  ): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer) return;
    Object.assign(layer, patch);
    this.applyMediaProps(layer);
    this.emit();
  }

  public moveLayerOrder(layerId: string, direction: 'up' | 'down'): void {
    const ordered = this.getOrderedLayers();
    const idx = ordered.findIndex((l) => l.id === layerId);
    if (idx < 0) return;
    const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
    if (swapIdx < 0 || swapIdx >= ordered.length) return;
    const a = ordered[idx];
    const b = ordered[swapIdx];
    const tmp = a.zIndex;
    a.zIndex = b.zIndex;
    b.zIndex = tmp;
    this.emit();
  }

  public togglePlayPause(layerId: string): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.mediaType !== 'video') return;
    const el = this.elements.get(layerId);
    if (!(el instanceof HTMLVideoElement)) return;
    if (el.paused) {
      el.play().catch(() => {});
      layer.playing = true;
    } else {
      el.pause();
      layer.playing = false;
    }
    this.emit();
  }

  public seek(layerId: string, positionMs: number): void {
    const layer = this.layers.find((l) => l.id === layerId);
    if (!layer || layer.mediaType !== 'video') return;
    const el = this.elements.get(layerId);
    if (!(el instanceof HTMLVideoElement)) return;
    el.currentTime = Math.max(0, positionMs / 1000);
    layer.positionMs = Math.max(0, positionMs);
    this.emit();
  }

  public pauseAll(shouldEmit = true): string[] {
    const pausedIds: string[] = [];
    for (const layer of this.layers) {
      if (layer.mediaType !== 'video') continue;
      const el = this.elements.get(layer.id);
      if (el instanceof HTMLVideoElement && !el.paused) {
        el.pause();
        layer.playing = false;
        pausedIds.push(layer.id);
      }
    }
    if (shouldEmit) this.emit();
    return pausedIds;
  }

  public resumeByIds(ids: string[]): void {
    for (const id of ids) {
      const layer = this.layers.find((l) => l.id === id);
      if (!layer || layer.mediaType !== 'video') continue;
      const el = this.elements.get(id);
      if (el instanceof HTMLVideoElement) {
        el.play().catch(() => {});
        layer.playing = true;
      }
    }
    this.emit();
  }

  public resumeAll(): void {
    this.resumeByIds(this.layers.map((l) => l.id));
  }

  private stopLayerInternal(layerId: string): void {
    const raf = this.fadeRafs.get(layerId);
    if (raf !== undefined) {
      cancelAnimationFrame(raf);
      this.fadeRafs.delete(layerId);
    }
    const el = this.elements.get(layerId);
    if (el) {
      if (el instanceof HTMLVideoElement) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      el.remove();
      this.elements.delete(layerId);
    }
    this.layers = this.layers.filter((l) => l.id !== layerId);
  }

  public stopLayer(layerId: string): void {
    this.stopLayerInternal(layerId);
    this.emit();
  }

  public stopByClipId(clipId: string): void {
    const ids = this.layers.filter((l) => l.clipId === clipId).map((l) => l.id);
    if (ids.length === 0) return;
    ids.forEach((id) => this.stopLayerInternal(id));
    this.emit();
  }

  public stopAll(): void {
    for (const l of [...this.layers]) {
      this.stopLayerInternal(l.id);
    }
    this.heldPlayingLayerIds = [];
    this.emit();
  }

  public emergencyStop(): void {
    this.stopAll();
    this.blackout = true;
    this.emit();
  }

  /**
   * Composites all enabled layers in real time onto any target canvas
   * (shared between Preview Monitor and Fullscreen Output canvas).
   */
  public renderToCanvas(canvas: HTMLCanvasElement, options?: Partial<CompositorOptions>): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const fit = options?.fitMode ?? this.fitMode;

    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    if (this.blackout) return;

    const ordered = this.getOrderedLayers();
    const masterOp = this.masterOpacity / 100;

    for (const layer of ordered) {
      if (!layer.enabled) continue;
      const alpha = (layer.opacity / 100) * masterOp * layer.fadeFactor;
      if (alpha <= 0.001) continue;

      const el = this.elements.get(layer.id);
      if (!el) continue;

      let mediaW = 0;
      let mediaH = 0;
      if (el instanceof HTMLVideoElement) {
        if (el.readyState < 2 || el.videoWidth === 0) continue;
        mediaW = el.videoWidth;
        mediaH = el.videoHeight;
      } else {
        if (!el.complete || el.naturalWidth === 0) continue;
        mediaW = el.naturalWidth;
        mediaH = el.naturalHeight;
      }

      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      const scale =
        fit === 'cover'
          ? Math.max(cw / mediaW, ch / mediaH)
          : Math.min(cw / mediaW, ch / mediaH);
      const drawW = mediaW * scale;
      const drawH = mediaH * scale;
      ctx.drawImage(el, (cw - drawW) / 2, (ch - drawH) / 2, drawW, drawH);
    }

    ctx.globalAlpha = 1;
  }

  public dispose(): void {
    this.stopClock();
    this.stopAll();
    this.listeners.clear();
  }
}
