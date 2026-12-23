/**
 * Live Web Audio API analyser for audio-reactive visuals and Tap BPM tracker.
 * Uses microphone or line-in input cleanly with zero external dependencies.
 */

export class TapBpmTracker {
  private taps: number[] = [];
  private readonly maxTaps = 8;
  private readonly resetGapMs = 2600;

  public tap(nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()): number {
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

export class AudioReactiveEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothed = 0;
  private running = false;
  private startToken = 0;

  public isRunning(): boolean {
    return this.running;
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

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      this.stream = stream;
      this.ctx = ctx;
      this.analyser = analyser;
      this.source = source;
      this.data = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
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

  /**
   * Returns normalized low/mid bass energy in range 0..1 with fast attack and smooth release.
   */
  public sampleEnergy(): number {
    if (!this.running || !this.analyser || !this.data) {
      this.smoothed = Math.max(0, this.smoothed * 0.85);
      return this.smoothed;
    }
    this.analyser.getByteFrequencyData(this.data);
    // Focus on sub-bass + kick bins (lowest ~10 bins of 128-bin FFT)
    const bins = Math.min(12, this.data.length);
    let total = 0;
    for (let i = 0; i < bins; i += 1) {
      total += this.data[i];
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

  public stop(): void {
    this.startToken += 1;
    this.running = false;
    this.smoothed = 0;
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
    this.data = null;
  }
}
