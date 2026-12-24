import type { VisualizerSyncFrame } from '../types';
import { clamp } from './media';

/**
 * Live Web Audio API analysers for audio-reactive visuals, music-clip visualizers,
 * and Tap BPM tracking.
 *
 * Safety invariants:
 * - Mic / line-in (`AudioReactiveEngine`) connects ONLY to `AnalyserNode` (never to
 *   `ctx.destination`) so there is zero speaker feedback/screeching.
 * - Music / audio clip playback (`MediaElementAudioAnalyser`) connects
 *   `MediaElementAudioSourceNode -> AnalyserNode -> GainNode -> ctx.destination`
 *   so clips play cleanly with zero mic permission prompt.
 * - Reuses pre-allocated `Uint8Array` buffers to keep CPU/GC overhead low on
 *   Intel Integrated Graphics.
 */

export const VISUALIZER_FFT_SIZE = 256;
export const VISUALIZER_SYNC_BINS = 32;

export class TapBpmTracker {
  private taps: number[] = [];
  private readonly maxTaps = 8;
  private readonly resetGapMs = 2600;

  public tap(
    nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ): number {
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && nowMs - last > this.resetGapMs) {
      this.taps = [];
    }
    this.taps.push(nowMs);
    if (this.taps.length > this.maxTaps) {
      this.taps = this.taps.slice(-this.maxTaps);
    }
    return this.getBpm();
  }

  public getBpm(): number {
    if (this.taps.length < 2) return 0;
    let sum = 0;
    let count = 0;
    for (let i = 1; i < this.taps.length; i += 1) {
      const diff = this.taps[i] - this.taps[i - 1];
      if (diff >= 200 && diff <= 2200) {
        sum += diff;
        count += 1;
      }
    }
    if (count === 0) return 0;
    const avgMs = sum / count;
    return Math.round((60000 / avgMs) * 10) / 10;
  }

  public reset(): void {
    this.taps = [];
  }
}

export interface AudioBands {
  bass: number;
  mid: number;
  high: number;
}

export interface AudioAnalysisSample extends AudioBands {
  energy: number;
  bins: Uint8Array<ArrayBuffer>;
  waveform: Uint8Array<ArrayBuffer>;
}

/**
 * Computes normalized bass, mid, and high frequency bands from byte FFT data (0..255).
 */
export function computeFrequencyBands(freq: ArrayLike<number>): AudioBands {
  const len = freq.length;
  if (len === 0) return { bass: 0, mid: 0, high: 0 };

  const bassEnd = Math.max(1, Math.min(len, Math.floor(len * 0.12)));
  const midEnd = Math.max(bassEnd + 1, Math.min(len, Math.floor(len * 0.48)));

  let bassSum = 0;
  for (let i = 0; i < bassEnd; i += 1) bassSum += freq[i];

  let midSum = 0;
  for (let i = bassEnd; i < midEnd; i += 1) midSum += freq[i];
  const midCount = Math.max(1, midEnd - bassEnd);

  let highSum = 0;
  for (let i = midEnd; i < len; i += 1) highSum += freq[i];
  const highCount = Math.max(1, len - midEnd);

  return {
    bass: clamp(bassSum / (bassEnd * 255), 0, 1),
    mid: clamp(midSum / (midCount * 255), 0, 1),
    high: clamp(highSum / (highCount * 255), 0, 1),
  };
}

/**
 * Downsamples a byte FFT or waveform array into a compact integer array (0..255)
 * safe for ~20–30 Hz IPC sync to the secondary output window.
 */
export function downsampleByteArray(
  source: ArrayLike<number>,
  targetCount = VISUALIZER_SYNC_BINS,
  neutral = 0
): number[] {
  const count = Math.max(4, Math.min(128, Math.round(targetCount)));
  const out = new Array<number>(count);
  const srcLen = source.length;
  if (srcLen === 0) {
    out.fill(neutral);
    return out;
  }
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor((i * srcLen) / count);
    const end = Math.max(start + 1, Math.floor(((i + 1) * srcLen) / count));
    let sum = 0;
    let n = 0;
    for (let j = start; j < end && j < srcLen; j += 1) {
      sum += source[j];
      n += 1;
    }
    out[i] = n > 0 ? Math.round(clamp(sum / n, 0, 255)) : neutral;
  }
  return out;
}

export function buildVisualizerSyncFrame(sample: AudioAnalysisSample): VisualizerSyncFrame {
  return {
    bins: downsampleByteArray(sample.bins, VISUALIZER_SYNC_BINS, 0),
    wave: downsampleByteArray(sample.waveform, VISUALIZER_SYNC_BINS, 128),
    bass: Math.round(sample.bass * 1000) / 1000,
    mid: Math.round(sample.mid * 1000) / 1000,
    high: Math.round(sample.high * 1000) / 1000,
  };
}

function resolveAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

/**
 * Live Microphone / Line-In Web Audio API analyser.
 * Strictly connects `source -> analyser` ONLY (never `ctx.destination`).
 */
export class AudioReactiveEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(
    new ArrayBuffer(VISUALIZER_FFT_SIZE / 2)
  );
  private waveData: Uint8Array<ArrayBuffer> = new Uint8Array(
    new ArrayBuffer(VISUALIZER_FFT_SIZE)
  );
  private smoothed = 0;
  private running = false;
  private startToken = 0;
  private trackEndedCleanups: Array<() => void> = [];

  constructor() {
    this.waveData.fill(128);
  }

  public isRunning(): boolean {
    return this.running;
  }

  public setSmoothing(smoothing: number): void {
    if (this.analyser) {
      this.analyser.smoothingTimeConstant = clamp(smoothing, 0.1, 0.95);
    }
  }

  public async start(): Promise<void> {
    if (this.running) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone / audio input is not supported in this browser.');
    }
    const token = ++this.startToken;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    });
    if (token !== this.startToken) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const AudioCtx = resolveAudioContextCtor();
    if (!AudioCtx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Web Audio API is unavailable.');
    }

    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    try {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (token !== this.startToken) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = VISUALIZER_FFT_SIZE;
      analyser.smoothingTimeConstant = 0.72;
      source = ctx.createMediaStreamSource(stream);
      // CRITICAL: Never connect microphone source/analyser to ctx.destination
      // to prevent speaker feedback / screeching.
      source.connect(analyser);

      this.stream = stream;
      this.ctx = ctx;
      this.analyser = analyser;
      this.source = source;
      const tracks =
        typeof stream.getAudioTracks === 'function'
          ? stream.getAudioTracks()
          : typeof stream.getTracks === 'function'
            ? stream.getTracks()
            : [];
      this.trackEndedCleanups = tracks.flatMap((track) => {
        if (typeof track.addEventListener !== 'function') return [];
        const onEnded = () => {
          if (token === this.startToken && this.stream === stream) {
            this.stop();
          }
        };
        track.addEventListener('ended', onEnded, { once: true });
        return [
          () => {
            if (typeof track.removeEventListener === 'function') {
              track.removeEventListener('ended', onEnded);
            }
          },
        ];
      });
      if (this.freqData.length !== analyser.frequencyBinCount) {
        this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      }
      if (this.waveData.length !== analyser.fftSize) {
        this.waveData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      }
      this.waveData.fill(128);
      this.running = true;
    } catch (err) {
      if (source) {
        try {
          source.disconnect();
        } catch {
          // ignore
        }
      }
      stream.getTracks().forEach((t) => t.stop());
      if (ctx) {
        void ctx.close().catch(() => {});
      }
      throw err;
    }
  }

  public getSpectrumData(): Uint8Array<ArrayBuffer> {
    if (this.running && this.analyser) {
      this.analyser.getByteFrequencyData(this.freqData);
    } else {
      this.freqData.fill(0);
    }
    return this.freqData;
  }

  public getWaveformData(): Uint8Array<ArrayBuffer> {
    if (this.running && this.analyser) {
      this.analyser.getByteTimeDomainData(this.waveData);
    } else {
      this.waveData.fill(128);
    }
    return this.waveData;
  }

  public sampleBands(): AudioBands {
    return computeFrequencyBands(this.getSpectrumData());
  }

  public sampleSpectrum(): AudioAnalysisSample {
    const bins = this.getSpectrumData();
    const waveform = this.getWaveformData();
    const bands = computeFrequencyBands(bins);
    const energy = this.updateSmoothedEnergy(bins);
    return {
      energy,
      bass: bands.bass,
      mid: bands.mid,
      high: bands.high,
      bins,
      waveform,
    };
  }

  private updateSmoothedEnergy(freq: Uint8Array<ArrayBuffer>): number {
    if (!this.running || !this.analyser) {
      this.smoothed = Math.max(0, this.smoothed * 0.85);
      return this.smoothed;
    }
    const bins = Math.min(12, freq.length);
    let total = 0;
    for (let i = 0; i < bins; i += 1) {
      total += freq[i];
    }
    const raw = bins > 0 ? total / (bins * 255) : 0;
    const shaped = Math.min(1, Math.max(0, (raw - 0.18) / 0.65));
    if (shaped > this.smoothed) {
      this.smoothed = this.smoothed * 0.35 + shaped * 0.65;
    } else {
      this.smoothed = this.smoothed * 0.86 + shaped * 0.14;
    }
    return this.smoothed;
  }

  /**
   * Returns normalized low/mid bass energy in range 0..1 with fast attack and smooth release.
   */
  public sampleEnergy(): number {
    if (!this.running || !this.analyser) {
      this.smoothed = Math.max(0, this.smoothed * 0.85);
      return this.smoothed;
    }
    this.analyser.getByteFrequencyData(this.freqData);
    return this.updateSmoothedEnergy(this.freqData);
  }

  public stop(): void {
    this.startToken += 1;
    this.running = false;
    this.smoothed = 0;
    this.freqData.fill(0);
    this.waveData.fill(128);
    if (this.trackEndedCleanups.length > 0) {
      for (const cleanup of this.trackEndedCleanups) {
        cleanup();
      }
      this.trackEndedCleanups = [];
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
  }
}

interface AttachedMediaNode {
  source: MediaElementAudioSourceNode;
  analyser: AnalyserNode;
  gain: GainNode;
  freqData: Uint8Array<ArrayBuffer>;
  waveData: Uint8Array<ArrayBuffer>;
}

/**
 * Shared safe file-audio analyser for music / audio clip layers.
 * Routes `audioEl -> AnalyserNode -> GainNode -> ctx.destination` so playback
 * is clean and drives real-time visualizers with zero microphone permission popup.
 */
export class MediaElementAudioAnalyser {
  private ctx: AudioContext | null = null;
  private attached = new Map<string, AttachedMediaNode>();
  private elementSources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    const AudioCtx = resolveAudioContextCtor();
    if (!AudioCtx) return null;
    try {
      this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  public attach(layerId: string, el: HTMLMediaElement, smoothing = 0.72): boolean {
    if (this.attached.has(layerId)) return true;
    const ctx = this.ensureContext();
    if (!ctx) return false;
    let source: MediaElementAudioSourceNode | undefined;
    let analyser: AnalyserNode | undefined;
    let gain: GainNode | undefined;
    try {
      source = this.elementSources.get(el);
      if (!source) {
        source = ctx.createMediaElementSource(el);
        this.elementSources.set(el, source);
      }
      analyser = ctx.createAnalyser();
      analyser.fftSize = VISUALIZER_FFT_SIZE;
      analyser.smoothingTimeConstant = clamp(smoothing, 0.1, 0.95);
      gain = ctx.createGain();
      gain.gain.value = 1;
      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(ctx.destination);

      const waveData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      waveData.fill(128);
      this.attached.set(layerId, {
        source,
        analyser,
        gain,
        freqData: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        waveData,
      });
      return true;
    } catch {
      if (source && analyser) {
        try {
          source.disconnect(analyser);
        } catch {
          // ignore
        }
      }
      if (analyser) {
        try {
          analyser.disconnect();
        } catch {
          // ignore
        }
      }
      if (gain) {
        try {
          gain.disconnect();
        } catch {
          // ignore
        }
      }
      return false;
    }
  }

  public setSmoothing(layerId: string, smoothing: number): void {
    const node = this.attached.get(layerId);
    if (node) {
      node.analyser.smoothingTimeConstant = clamp(smoothing, 0.1, 0.95);
    }
  }

  public resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public sample(layerId: string, smoothing?: number): AudioAnalysisSample | null {
    const node = this.attached.get(layerId);
    if (!node) return null;
    if (typeof smoothing === 'number') {
      node.analyser.smoothingTimeConstant = clamp(smoothing, 0.1, 0.95);
    }
    node.analyser.getByteFrequencyData(node.freqData);
    node.analyser.getByteTimeDomainData(node.waveData);
    const bands = computeFrequencyBands(node.freqData);
    const energy = Math.min(1, bands.bass * 1.15);
    return {
      energy,
      bass: bands.bass,
      mid: bands.mid,
      high: bands.high,
      bins: node.freqData,
      waveform: node.waveData,
    };
  }

  public detach(layerId: string): void {
    const node = this.attached.get(layerId);
    if (!node) return;
    this.attached.delete(layerId);
    try {
      node.source.disconnect(node.analyser);
    } catch {
      // ignore
    }
    try {
      node.analyser.disconnect();
    } catch {
      // ignore
    }
    try {
      node.gain.disconnect();
    } catch {
      // ignore
    }
  }

  public dispose(): void {
    for (const id of [...this.attached.keys()]) {
      this.detach(id);
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
