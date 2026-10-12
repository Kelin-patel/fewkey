/**
 * Mouse (or touchpad / pen) pointer: the control channel (ARCHITECTURE §5).
 *
 * Positions come from `pointermove` on window. A heartbeat re-emits the last position every
 * `heartbeatMs` so that a stationary mouse keeps dwell progress fresh (DwellEngine treats samples
 * older than 300 ms as invalid). No smoothing (raw = smoothed), always valid, drift offsets ignored.
 *
 * The position is unknown until the pointer first moves, so no samples are emitted before that:
 * inventing one (e.g. the screen centre) could start a dwell on the centred Start target.
 */
import type { PointerSample } from '../core/types.ts';
import { BaseSource } from './sourceBase.ts';

export interface MouseSourceOptions {
  /** Re-emit interval for a stationary pointer (ms). Default 50. */
  heartbeatMs?: number;
}

export class MouseSource extends BaseSource {
  readonly kind = 'mouse' as const;

  private readonly heartbeatMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pos: { x: number; y: number } | null = null;
  private lastEmit = -Infinity;
  private lastT = -Infinity;
  private moves = 0;
  private beats = 0;

  constructor(opts: MouseSourceOptions = {}) {
    super();
    this.heartbeatMs = opts.heartbeatMs ?? 50;
  }

  private readonly onMove = (e: PointerEvent) => {
    this.pos = { x: e.clientX, y: e.clientY };
    this.moves++;
    // Current browsers stamp events on performance.now()'s clock; older engines (and jsdom)
    // use epoch ms, so only trust the event time when it is plausible.
    const now = performance.now();
    const t = e.timeStamp > now - 1000 && e.timeStamp <= now ? e.timeStamp : now;
    this.emit(t);
  };

  private readonly onBeat = () => {
    // Skip the beat when a pointermove has just produced a sample.
    if (this.pos && performance.now() - this.lastEmit >= this.heartbeatMs * 0.8) {
      this.beats++;
      this.emit(performance.now());
    }
  };

  private emit(tCandidate: number): void {
    if (!this.pos) return;
    this.lastEmit = performance.now();
    // A move event created just before a heartbeat but dispatched after it carries an older
    // timeStamp. Keep t monotonic: DwellEngine.feed() ignores a sample older than its current one.
    const t = Math.max(tCandidate, this.lastT);
    this.lastT = t;
    const s: PointerSample = { x: this.pos.x, y: this.pos.y, t, valid: true, rawX: this.pos.x, rawY: this.pos.y };
    this.emitSample(s);
  }

  async start(): Promise<void> {
    if (this.timer !== null) return;
    window.addEventListener('pointermove', this.onMove, { passive: true });
    this.timer = setInterval(this.onBeat, this.heartbeatMs);
    this.setStatus('ready');
  }

  stop(): void {
    if (this.timer === null) return;
    window.removeEventListener('pointermove', this.onMove);
    clearInterval(this.timer);
    this.timer = null;
    this.setStatus('idle');
  }

  /** Mouse is not drift-corrected (ARCHITECTURE §5). */
  applyOffset(): void {}

  info(): Record<string, unknown> {
    return {
      kind: this.kind,
      tracker: 'pointer-events',
      status: this.status(),
      heartbeatMs: this.heartbeatMs,
      smoothing: 'none',
      moves: this.moves,
      heartbeats: this.beats,
    };
  }
}
