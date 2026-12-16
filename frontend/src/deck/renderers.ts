import type { DeckMode } from './settings.ts';
import { average, logBands, mixRgba } from './spectrum.ts';

export interface DeckColors {
  /** Primary accent (hex). */
  a: string;
  /** Secondary accent (hex). */
  b: string;
  /** Screen background (hex). */
  lcd: string;
}

export interface FrameInput {
  /** Analyser byte frequency data, or null when there is no graph yet (draws idle). */
  freq: Uint8Array | null;
  /** Analyser byte time-domain data, or null. */
  wave: Uint8Array | null;
  sampleRate: number;
  sensitivity: number;
  barCount: number;
  peakFall: number;
  reducedMotion: boolean;
}

interface Particle {
  x: number;
  y: number;
  v: number;
  c: string;
  life: number;
}

const MAX_PARTICLES = 400;

/**
 * Draws one visualizer frame per call. Holds the little bits of state some modes
 * need between frames (falling peak caps, ember particles, the waterfall's history,
 * which lives in the canvas itself). One renderer per canvas.
 */
export class DeckRenderer {
  private peaks: Float32Array | null = null;
  private particles: Particle[] = [];
  private waterfallReady = false;
  private bandBuf: Float32Array | undefined;

  /** Forget per-mode state, e.g. after a mode or size change. */
  reset(): void {
    this.peaks = null;
    this.particles = [];
    this.waterfallReady = false;
  }

  /** Size the canvas backing store to its CSS box × DPR. Returns [ctx, w, h] in CSS px. */
  fit(cv: HTMLCanvasElement): [CanvasRenderingContext2D, number, number] | null {
    const g = cv.getContext('2d');
    if (!g) return null;
    const r = globalThis.devicePixelRatio || 1;
    const w = cv.clientWidth;
    const h = cv.clientHeight;
    const bw = Math.round(w * r);
    const bh = Math.round(h * r);
    if (cv.width !== bw || cv.height !== bh) {
      cv.width = bw;
      cv.height = bh;
      this.waterfallReady = false;
    }
    g.setTransform(r, 0, 0, r, 0, 0);
    return [g, w, h];
  }

  draw(cv: HTMLCanvasElement, mode: DeckMode, input: FrameInput, colors: DeckColors, mini = false): void {
    const fitted = this.fit(cv);
    if (!fitted) return;
    const [g, w, h] = fitted;
    if (w === 0 || h === 0) return;

    if (mode === 'ember' && !mini) {
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(0, 0, w, h);
    } else if (mode !== 'waterfall') {
      g.clearRect(0, 0, w, h);
    }

    const grad = g.createLinearGradient(0, h, 0, 0);
    grad.addColorStop(0, colors.a);
    grad.addColorStop(1, colors.b);

    switch (mode) {
      case 'bars':
        this.bars(g, w, h, input, colors, grad, mini);
        break;
      case 'scope':
        this.scope(g, w, h, input, colors);
        break;
      case 'ring':
        this.ring(g, w, h, input, colors, grad);
        break;
      case 'waterfall':
        this.waterfall(g, w, h, input, colors);
        break;
      case 'ember':
        this.ember(g, w, h, input, colors);
        break;
    }
  }

  private bands(input: FrameInput, n: number): Float32Array {
    this.bandBuf = logBands(input.freq, input.sampleRate, n, input.sensitivity, this.bandBuf);
    return this.bandBuf;
  }

  private bars(
    g: CanvasRenderingContext2D,
    w: number,
    h: number,
    input: FrameInput,
    colors: DeckColors,
    grad: CanvasGradient,
    mini: boolean,
  ): void {
    const n = mini ? 48 : input.barCount;
    const s = this.bands(input, n);
    const bw = w / n;
    if (!mini && (!this.peaks || this.peaks.length !== n)) this.peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = s[i]! * h * 0.94;
      g.fillStyle = grad;
      g.fillRect(i * bw + 1, h - v, Math.max(1, bw - 2), v);
      if (!mini && this.peaks) {
        this.peaks[i] = Math.max(this.peaks[i]! - input.peakFall, v);
        if (this.peaks[i]! < 1) continue; // no cap on silent bands
        g.fillStyle = colors.b;
        g.fillRect(i * bw + 1, h - this.peaks[i]! - 3, Math.max(1, bw - 2), 2);
      }
    }
  }

  private scope(g: CanvasRenderingContext2D, w: number, h: number, input: FrameInput, colors: DeckColors): void {
    g.lineWidth = 2;
    g.strokeStyle = colors.a;
    if (!input.reducedMotion) {
      g.shadowColor = colors.a;
      g.shadowBlur = 10;
    }
    g.beginPath();
    const wave = input.wave;
    const n = wave ? wave.length : 0;
    if (!wave || n === 0) {
      g.moveTo(0, h / 2);
      g.lineTo(w, h / 2);
    } else {
      for (let i = 0; i < n; i += 2) {
        const x = (i / n) * w;
        const y = h / 2 + ((wave[i]! - 128) / 128) * h * 0.45 * input.sensitivity;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    }
    g.stroke();
    g.shadowBlur = 0;
  }

  private ring(
    g: CanvasRenderingContext2D,
    w: number,
    h: number,
    input: FrameInput,
    colors: DeckColors,
    grad: CanvasGradient,
  ): void {
    const n = 72;
    const s = this.bands(input, n);
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) * 0.2;
    const bass = average(s, 6);
    g.fillStyle = mixRgba(colors.a, colors.a, 0, 0.13);
    g.beginPath();
    g.arc(cx, cy, R * (0.8 + bass * 0.5), 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = grad;
    g.lineWidth = 2;
    g.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      const v = s[i]! * R * 1.3 + 2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
      g.lineTo(cx + Math.cos(a) * (R + v), cy + Math.sin(a) * (R + v));
      g.stroke();
    }
  }

  /** Scrolls left; the newest column is painted on the right, low notes at the bottom. */
  private waterfall(g: CanvasRenderingContext2D, w: number, h: number, input: FrameInput, colors: DeckColors): void {
    const n = Math.max(1, Math.floor(h));
    const s = this.bands(input, n);
    if (!this.waterfallReady) {
      g.fillStyle = colors.lcd;
      g.fillRect(0, 0, w, h);
      this.waterfallReady = true;
    }
    const r = globalThis.devicePixelRatio || 1;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(g.canvas, -2 * r, 0);
    g.restore();
    g.fillStyle = colors.lcd;
    g.fillRect(w - 2, 0, 2, h);
    for (let y = 0; y < n; y++) {
      const v = s[y]!;
      if (v < 0.04) continue;
      g.fillStyle = mixRgba(colors.a, colors.b, v, 0.08 + Math.pow(v, 1.4) * 0.9);
      g.fillRect(w - 2, h - y - 1, 2, 1);
    }
  }

  private ember(g: CanvasRenderingContext2D, w: number, h: number, input: FrameInput, colors: DeckColors): void {
    const s = this.bands(input, 16);
    const bass = average(s, 3);
    const hasSignal = !!input.freq;
    const spawn = !hasSignal ? 0 : input.reducedMotion ? 1 : Math.floor(2 + bass * 10);
    for (let k = 0; k < spawn && this.particles.length < MAX_PARTICLES; k++) {
      const band = Math.floor(Math.random() * 16);
      this.particles.push({
        x: (band / 16) * w + (Math.random() * w) / 16,
        y: h,
        v: 0.6 + s[band]! * 4,
        c: Math.random() < 0.6 ? colors.a : colors.b,
        life: 1,
      });
    }
    for (const p of this.particles) {
      p.y -= p.v;
      p.x += Math.sin(p.y * 0.04) * 0.7;
      p.life -= 0.008;
      g.globalAlpha = Math.max(0, p.life);
      g.fillStyle = p.c;
      g.fillRect(p.x, p.y, 2, 2);
    }
    g.globalAlpha = 1;
    this.particles = this.particles.filter((p) => p.y > 0 && p.life > 0);
  }

  /** True while something is still moving with no new audio (peaks falling, embers rising). */
  get settling(): boolean {
    return this.particles.length > 0 || (this.peaks?.some((p) => p > 0.5) ?? false);
  }
}
