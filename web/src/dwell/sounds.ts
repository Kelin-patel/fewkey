/**
 * Selection feedback tones synthesised with WebAudio (no audio assets).
 *
 * Majaranta et al. (UAIS 2006) recommend a short non-speech click to confirm a dwell selection
 * (docs/research/keyboard-design.md §2.4); the error tone marks a rejected action (an Accept on an
 * invalid key code, ARCHITECTURE §7).
 *
 * The AudioContext is created lazily on the first tone. Browsers keep a context suspended until the
 * page has had a user gesture, so call `unlock()` from a click/keydown handler (e.g. a Start button)
 * when possible; afterwards dwell-triggered tones play without any gesture. Tones requested while the
 * context is not running are dropped rather than scheduled: a suspended context's clock stands still,
 * so scheduled tones would all sound at once, summed, when it resumes. Without WebAudio (Node, old
 * browsers, blocked context) every method is a silent no-op.
 */

type ContextFactory = () => AudioContext | null;

export interface SoundsOptions {
  /** Master volume 0..1 (default 0.5). */
  volume?: number;
  /** Override the AudioContext constructor (tests). Returning null means "unavailable". */
  createContext?: ContextFactory;
}

function defaultContext(): AudioContext | null {
  return typeof AudioContext === 'undefined' ? null : new AudioContext();
}

/** Peak gain of the envelopes at volume 1; kept below 1 so two overlapping tones do not clip. */
const PEAK = 0.4;
/** Exponential ramps cannot reach 0; this is inaudible (-80 dB). */
const SILENT = 1e-4;

export class Sounds {
  private ctx: AudioContext | null | undefined; // undefined: not created yet; null: unavailable
  private vol: number;
  private readonly factory: ContextFactory;

  constructor(opts: SoundsOptions = {}) {
    this.vol = clamp01(opts.volume ?? 0.5);
    this.factory = opts.createContext ?? defaultContext;
  }

  get volume(): number {
    return this.vol;
  }

  setVolume(volume: number): void {
    this.vol = clamp01(volume);
  }

  /** Create (or resume) the AudioContext. Call from a user-gesture handler. */
  unlock(): void {
    this.context();
  }

  /** Short high click confirming a selection (≈45 ms). */
  click(): void {
    this.tone(1800, 0, 0.045, 'sine', 1);
  }

  /** Low descending two-note buzz for a rejected action (≈200 ms). */
  error(): void {
    this.tone(330, 0, 0.09, 'triangle', 0.9);
    this.tone(220, 0.1, 0.11, 'triangle', 0.9);
  }

  /** Close the AudioContext; a later tone creates a new one. */
  dispose(): void {
    if (this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = undefined;
  }

  private context(): AudioContext | null {
    if (this.ctx === undefined) {
      try {
        this.ctx = this.factory();
      } catch {
        this.ctx = null;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    return this.ctx;
  }

  private tone(freqHz: number, delayS: number, durationS: number, type: OscillatorType, level: number): void {
    if (this.vol <= 0) return;
    const ctx = this.context();
    if (!ctx || ctx.state !== 'running') return; // see the class comment: never queue on a stopped clock
    try {
      const t0 = ctx.currentTime + delayS;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqHz, t0);
      gain.gain.setValueAtTime(SILENT, t0);
      gain.gain.exponentialRampToValueAtTime(PEAK * level * this.vol, t0 + 0.004);
      gain.gain.exponentialRampToValueAtTime(SILENT, t0 + durationS);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + durationS + 0.02);
    } catch {
      // Feedback is best-effort: a failing audio graph must never break text entry.
    }
  }
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/** App-wide instance shared by the keyboard and study screens. */
export const sounds = new Sounds();
